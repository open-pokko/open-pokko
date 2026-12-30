#!/usr/bin/env node
// Open-Pokko en production, avec mises à jour à chaud sans coupure : npm run serve
//
// Ce superviseur garde le port public et relaie chaque requête vers le serveur Next en cours.
// Pour une mise à jour : git pull, npm ci si besoin, next build dans une nouvelle « release »,
// démarrage de la nouvelle version à côté, passage de relais des bots,
// bascule des nouvelles requêtes, puis arrêt de l'ancienne quand ses réponses en cours sont finies.
// Aucune dépendance : Node 22.19+ uniquement.

import { fork, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

const WEB = path.resolve(import.meta.dirname, "..");
const RELEASES = path.join(WEB, ".releases");
const CURRENT = path.join(RELEASES, "current.json");
const PORT = Number(process.env.PORT || 3000);
// HOSTNAME est souvent défini par le système : on lit POKKO_HOST.
const HOST = process.env.POKKO_HOST || "127.0.0.1";
const DATA = path.resolve(process.env.POKKO_DATA_DIR || path.join(WEB, "data"));
const DRAIN_MS = 15 * 60_000; // une réponse d'IA en cours peut durer jusqu'à 15 min
const KEEP_RELEASES = 2;

const WINDOWS = process.platform === "win32";

const log = (...args) => console.log(`[pokko] ${new Date().toLocaleTimeString("fr-FR")}`, ...args);

// ── État ──

let active = null; // { proc, port, release, inflight, agent }
const workers = new Set();
let status = { state: "idle", step: null, log: [], error: null, check: null, current: null, from: null, to: null, startedAt: null, finishedAt: null };

function setStatus(patch) {
  status = { ...status, ...patch };
  for (const w of workers) w.proc.connected && w.proc.send({ pokko: "status", status });
}

function note(line) {
  const text = String(line).trimEnd();
  if (!text) return;
  status.log = [...status.log, ...text.split("\n")].slice(-200);
  setStatus({});
}

// ── Commandes ──

function run(command, args, { cwd = WEB, quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    // Sous Windows, npm et npx sont des scripts : il leur faut un shell. Pas git, dont les « %h » y passeraient pour des variables.
    const child = spawn(command, args, { cwd, env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", FORCE_COLOR: "0" }, shell: WINDOWS && command !== "git", windowsHide: true });
    let out = "";
    const take = (chunk) => {
      out += chunk;
      if (!quiet) note(chunk.toString());
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} ${args.join(" ")} a échoué (code ${code}).\n${out.slice(-1500)}`))));
  });
}

const git = (...args) => run("git", args, { quiet: true }).then((s) => s.trim());

// ── Releases : une copie autonome de chaque build, pour compiler sans toucher à la version en ligne ──

// npm ci seulement quand package-lock.json a changé depuis la dernière installation réussie.
async function ensureDeps() {
  const marker = path.join(WEB, "node_modules/.pokko-lock");
  const hash = createHash("sha1").update(fs.readFileSync(path.join(WEB, "package-lock.json"))).digest("hex");
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === hash) return note("Dépendances inchangées.");
  log("installation des dépendances…");
  // --include=dev : Tailwind est nécessaire à la compilation, même avec NODE_ENV=production.
  await run("npm", ["ci", "--include=dev", "--no-audit", "--no-fund"]);
  fs.writeFileSync(marker, hash);
}

async function buildRelease() {
  const commit = await git("rev-parse", "--short", "HEAD");
  await run("npx", ["next", "build"]);
  const id = `${commit}-${Date.now().toString(36)}`;
  const dir = path.join(RELEASES, id);
  fs.mkdirSync(RELEASES, { recursive: true });
  fs.cpSync(path.join(WEB, ".next/standalone"), dir, { recursive: true });
  // Le serveur autonome peut être rangé sous le nom du dossier si Next a remonté la racine du projet.
  const root = fs.existsSync(path.join(dir, "server.js")) ? dir : path.join(dir, path.basename(WEB));
  fs.cpSync(path.join(WEB, ".next/static"), path.join(root, ".next/static"), { recursive: true });
  fs.cpSync(path.join(WEB, "public"), path.join(root, "public"), { recursive: true });
  return { id, commit, root };
}

function saveCurrent(release) {
  fs.writeFileSync(CURRENT, JSON.stringify(release));
  // Garde la version en ligne et la précédente, pour revenir en arrière à la main si besoin.
  const keep = new Set([release.id, ...[...workers].map((w) => w.release.id)]);
  const all = fs
    .readdirSync(RELEASES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ id: d.name, t: fs.statSync(path.join(RELEASES, d.name)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const [i, d] of all.entries()) {
    if (i < KEEP_RELEASES || keep.has(d.id)) continue;
    try {
      fs.rmSync(path.join(RELEASES, d.id), { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      // Windows garde un fichier encore ouvert (antivirus, version qui finit de s'arrêter) : ce sera pour la prochaine fois.
      log(`ancienne version ${d.id} pas encore effacée :`, error.code);
    }
  }
}

// ── Serveurs Next ──

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function healthy(port, proc, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (proc.exitCode !== null) throw new Error("La nouvelle version s’est arrêtée au démarrage.");
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/setup`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("La nouvelle version ne répond pas.");
}

async function startWorker(release, { standby }) {
  const port = await freePort();
  const proc = fork(path.join(release.root, "server.js"), [], {
    cwd: release.root,
    // Sans cette limite, Node garde 50 Mo de plus en mémoire au repos, pour rien : les réponses ne sont pas plus lentes.
    execArgv: [...process.execArgv, "--max-semi-space-size=8"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      POKKO_DATA_DIR: DATA,
      POKKO_SUPERVISED: "1",
      POKKO_STANDBY: standby ? "1" : "",
    },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const worker = { proc, port, release, inflight: 0, agent: new http.Agent({ keepAlive: true }), retiring: false, standbyAck: null };
  workers.add(worker);
  proc.on("message", (m) => {
    if (m?.pokko === "hello") proc.send({ pokko: "status", status });
    else if (m?.pokko === "standby-ok") worker.standbyAck?.();
    else if (m?.pokko === "update") onRequest(m.action);
  });
  proc.on("exit", (code, signal) => {
    workers.delete(worker);
    worker.agent.destroy();
    if (worker.retiring || shuttingDown) return;
    log(`la version ${release.commit} s’est arrêtée (${signal ?? code})`);
    // Version en ligne tombée : on la relance.
    if (active === worker) {
      active = null;
      setTimeout(() => boot(release).catch((e) => log("relance impossible :", e.message)), 1000);
    }
  });
  try {
    await healthy(port, proc);
  } catch (error) {
    worker.retiring = true;
    proc.kill("SIGKILL");
    throw error;
  }
  return worker;
}

// Sous Windows, SIGTERM tue sans prévenir. Couper le canal laisse le serveur fermer sa base (voir lib/server/update.ts).
const stop = (proc) => (WINDOWS && proc.connected ? proc.disconnect() : proc.kill("SIGTERM"));

// Arrête une ancienne version quand ses réponses en cours (flux d'IA) sont terminées.
async function retire(worker) {
  worker.retiring = true;
  const end = Date.now() + DRAIN_MS;
  while (worker.inflight > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 500));
  stop(worker.proc);
  setTimeout(() => worker.proc.exitCode === null && worker.proc.kill("SIGKILL"), 10_000).unref();
  log(`ancienne version ${worker.release.commit} arrêtée`);
}

async function boot(release) {
  active = await startWorker(release, { standby: false });
  setStatus({ current: release.commit });
  log(`Open-Pokko ${release.commit} en ligne sur http://${HOST}:${PORT}`);
}

// ── Mises à jour ──

async function check() {
  await git("fetch", "--quiet");
  const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
  const upstream = await git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}").catch(() => null);
  if (!upstream) throw new Error(`La branche ${branch} ne suit aucune branche distante.`);
  const raw = await git("log", "--format=%h%x09%s%x09%an%x09%ct", "-n", "30", "HEAD..@{u}");
  const commits = raw
    ? raw.split("\n").map((line) => {
        const [hash, subject, author, time] = line.split("\t");
        return { hash, subject, author, time: Number(time) * 1000 };
      })
    : [];
  const behind = Number(await git("rev-list", "--count", "HEAD..@{u}"));
  const head = await git("rev-parse", "--short", "HEAD");
  return { at: Date.now(), branch, upstream, behind, commits, head };
}

async function apply({ retry }) {
  const from = active?.release.commit ?? null;
  setStatus({ state: "running", step: "fetch", log: [], error: null, from, to: null, startedAt: Date.now(), finishedAt: null });
  let fresh = null;
  try {
    const found = await check();
    setStatus({ check: found });
    if (found.behind > 0) {
      note(`git pull : ${found.behind} nouveauté(s) sur ${found.upstream}`);
      await run("git", ["pull", "--ff-only"]);
    }
    const after = await git("rev-parse", "HEAD");
    const head = after.slice(0, found.head.length);
    if (head === from && !retry) {
      setStatus({ state: "done", step: null, to: head, finishedAt: Date.now(), check: { ...found, behind: 0, commits: [] } });
      return note("Déjà à jour.");
    }

    setStatus({ step: "deps" });
    await ensureDeps();

    setStatus({ step: "build" });
    const release = await buildRelease();

    setStatus({ step: "start" });
    fresh = await startWorker(release, { standby: true });

    setStatus({ step: "switch" });
    const old = active;
    if (old) {
      // L'ancienne version coupe ses bots (accusé attendu 5 s au plus)…
      await new Promise((resolve) => {
        old.standbyAck = resolve;
        old.proc.connected ? old.proc.send({ pokko: "standby" }) : resolve();
        setTimeout(resolve, 5000);
      });
    }
    // … la nouvelle les reprend, et reçoit désormais toutes les nouvelles requêtes.
    fresh.proc.send({ pokko: "activate" });
    active = fresh;
    saveCurrent(release);
    setStatus({ state: "done", step: null, current: release.commit, to: release.commit, finishedAt: Date.now(), check: { ...status.check, behind: 0, commits: [], head: release.commit } });
    note(`Open-Pokko ${release.commit} est en ligne.`);
    log(`mise à jour ${from} → ${release.commit} terminée`);
    if (old) retire(old);
  } catch (error) {
    if (fresh && fresh !== active) {
      fresh.retiring = true;
      fresh.proc.kill("SIGKILL");
    }
    log("mise à jour impossible :", error.message.split("\n")[0]);
    setStatus({ state: "error", error: error.message.split("\n")[0], finishedAt: Date.now() });
    note(error.message);
  }
}

async function onRequest(action) {
  if (status.state === "running" || status.state === "checking") return;
  if (action === "check") {
    setStatus({ state: "checking", error: null });
    try {
      setStatus({ state: "idle", check: await check() });
    } catch (error) {
      setStatus({ state: "idle", check: { at: Date.now(), error: error.message.split("\n")[0] } });
    }
  } else apply({ retry: action === "retry" });
}

// POKKO_AUTO_UPDATE=1 : toutes les 6 heures, s'il y a du nouveau, on met à jour à chaud (sans coupure).
// Un échec n'est pas retenté avant le prochain passage, et ne touche pas à la version en ligne.
function autoUpdate() {
  if (process.env.POKKO_AUTO_UPDATE !== "1") return;
  const every = 6 * 3600_000;
  const pass = async () => {
    if (status.state === "running" || status.state === "checking") return;
    try {
      const found = await check();
      setStatus({ check: found });
      if (found.behind > 0) {
        log(`mise à jour automatique : ${found.behind} nouveauté(s)`);
        await apply({ retry: false });
      }
    } catch (error) {
      log("mise à jour automatique impossible :", error.message.split("\n")[0]);
    }
  };
  setTimeout(pass, 10 * 60_000).unref();
  setInterval(pass, every).unref();
}

// ── Relais HTTP ──

const server = http.createServer((req, res) => {
  const target = active;
  if (!target) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8", "retry-after": "3" });
    return res.end("Open-Pokko démarre…");
  }
  target.inflight++;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    target.inflight--;
  };
  const headers = { ...req.headers };
  headers["x-forwarded-for"] = [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ");
  headers["x-forwarded-proto"] ??= "http";
  const upstream = http.request({ host: "127.0.0.1", port: target.port, method: req.method, path: req.url, headers, agent: target.agent }, (r) => {
    res.writeHead(r.statusCode, r.statusMessage, r.headers);
    r.pipe(res);
    r.on("error", () => res.destroy());
  });
  upstream.on("error", () => {
    finish();
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end("Open-Pokko redémarre, réessaie dans un instant.");
    } else res.destroy();
  });
  // Onglet fermé ou requête annulée : on coupe aussi la réponse en cours côté serveur.
  res.on("close", () => {
    finish();
    if (!res.writableFinished) upstream.destroy();
  });
  req.pipe(upstream);
});

server.on("upgrade", (req, socket, head) => {
  const target = active;
  if (!target) return socket.destroy();
  const upstream = net.connect(target.port, "127.0.0.1", () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

// ── Démarrage et arrêt ──

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log("arrêt…");
  server.close();
  for (const w of workers) stop(w.proc);
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// Fermer la fenêtre du terminal, sous Windows. Ailleurs, ce signal doit pouvoir être ignoré (nohup).
if (WINDOWS) process.on("SIGHUP", shutdown);

server.on("error", (error) => {
  const why = { EADDRINUSE: "ce port est déjà pris", EACCES: "le système réserve ce port" }[error.code] ?? error.message;
  log(`impossible d’écouter sur http://${HOST}:${PORT} : ${why}. Choisis-en un autre avec PORT.`);
  process.exit(1);
});

server.listen(PORT, HOST, async () => {
  log(`superviseur à l’écoute sur http://${HOST}:${PORT}`);
  try {
    let release = fs.existsSync(CURRENT) ? JSON.parse(fs.readFileSync(CURRENT, "utf8")) : null;
    if (release && !fs.existsSync(path.join(release.root, "server.js"))) release = null;
    // Rien de compilé, ou code mis à jour à la main depuis : on compile avant de démarrer.
    const head = await git("rev-parse", "--short", "HEAD").catch(() => null);
    if (!release || (head && release.commit !== head)) {
      log("compilation (quelques minutes la première fois)…");
      try {
        await ensureDeps();
        release = await buildRelease();
        saveCurrent(release);
      } catch (error) {
        if (!release) throw error;
        log(`compilation impossible, on relance la version ${release.commit} :`, error.message);
      }
    }
    await boot(release);
    autoUpdate();
  } catch (error) {
    log("démarrage impossible :", error.message);
    process.exit(1);
  }
});

