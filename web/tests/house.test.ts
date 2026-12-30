// La maison des Poks : installer la voix et les notes sans jamais ouvrir Docker à autre chose. Faux Docker, faux services, tout est local.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { db, getSetting, setSetting } from "@/lib/server/db";
import { ACTIONS, houseState, isService, machine, pauseHouse, plain, resumeHouse } from "@/lib/server/house";
import images from "@/lib/server/house-images.json" with { type: "json" };
import { addConnector, listConnectors, removeConnector } from "@/lib/server/mcp";
import { removeVoice, saveVoice, voiceConfig } from "@/lib/server/voice";

const ROOT = path.resolve(import.meta.dirname, "..");
const published = structuredClone(images);
const shipped = { ...machine };
const DIGEST = `sha256:${"a".repeat(64)}`;
const account = (name: string, role = "admin") => Number(db().prepare("INSERT INTO users (email, name, salt, hash, created_at, role) VALUES (?, ?, '', '', 0, ?)").run(`${name}@maison.test`, name, role).lastInsertRowid);
const ana = account("Ana");

const opened: http.Server[] = [];
const listen = (server: http.Server): Promise<number> => new Promise((done) => server.listen(0, "127.0.0.1", () => (opened.push(server), done((server.address() as any).port))));
after(() => opened.forEach((s) => (s.close(), s.closeAllConnections())));
const read = async (request: any) => {
  const parts: any[] = [];
  for await (const part of request) parts.push(part);
  return Buffer.concat(parts).toString("latin1");
};

// ── Le faux Docker : garde tout ce qu'on lui demande ──
type Box = { Id: string; name: string; Image: string; Labels: any; State: string; Command: string; spec?: any };
const docker = { calls: [] as string[], boxes: [] as Box[], volumes: {} as Record<string, any>, images: new Set<string>(), networks: [] as string[], self: "pokko", pull: "ok" as "ok" | "cut" | "slow" | "denied", create: "ok", seen: () => {} };
let count = 0;
const dockerPort = await listen(
  http.createServer(async (request, response) => {
    const url = new URL(request.url!, "http://docker");
    const raw = await read(request);
    docker.calls.push(`${request.method} ${request.url}`);
    const json = (data: any, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    const missing = () => json({ message: "No such thing" }, 404);
    const [, kind, rawId, verb] = url.pathname.split("/");
    const id = decodeURIComponent(rawId ?? "");
    if (kind === "_ping") return response.end("OK");
    if (kind === "volumes") return request.method === "GET" && docker.volumes[id] ? json(docker.volumes[id]) : missing();
    if (kind === "images" && rawId === "create") {
      if (docker.pull === "denied") return json({ message: "Head https://ghcr.io/v2/: denied" }, 500);
      const line = (event: any) => response.write(`${JSON.stringify(event)}\n`);
      line({ id: "c1", status: "Downloading", progressDetail: { current: 50, total: 200 } });
      // La coupure attend que le test ait vu l'avancement : sur une machine chargée, il le manquerait.
      await new Promise<void>((done) => (docker.pull === "cut" ? (docker.seen = done) : setTimeout(done, 30)));
      if (docker.pull === "cut") return response.end(JSON.stringify({ error: "read tcp: connection reset by peer" }));
      if (docker.pull === "slow") return; // ne finit jamais
      line({ id: "c1", status: "Download complete" });
      docker.images.add(`${url.searchParams.get("fromImage")}@${url.searchParams.get("tag")}`);
      return response.end(JSON.stringify({ status: "Pull complete", id: "c1" }));
    }
    if (kind === "images") {
      const name = url.pathname.slice(8, -5);
      return docker.images.has(name) ? json({ Size: 1e6 }) : missing();
    }
    if (kind !== "containers") return json({ message: "interdit" }, 403);
    if (id === os.hostname()) return json({ Name: `/${docker.self}`, Config: { Hostname: os.hostname() }, NetworkSettings: { Networks: Object.fromEntries(docker.networks.map((n) => [n, {}])) } });
    if (id === "json") return json(docker.boxes.map(({ name, spec, ...box }) => ({ ...box, Names: [`/${name}`] })));
    if (id === "create") {
      if (docker.create !== "ok") return json({ message: docker.create }, 500);
      const spec = JSON.parse(raw);
      const box: Box = { Id: `id${++count}`, name: url.searchParams.get("name")!, Image: spec.Image, Labels: spec.Labels, State: "created", Command: "x", spec };
      for (const m of spec.HostConfig.Mounts) docker.volumes[m.Source] ??= { Name: m.Source, Labels: m.VolumeOptions.Labels, kept: `né avec ${box.Id}` };
      docker.boxes.push(box);
      return json({ Id: box.Id }, 201);
    }
    const box = docker.boxes.find((b) => b.Id === id);
    if (!box) return missing();
    if (request.method === "DELETE") docker.boxes = docker.boxes.filter((b) => b !== box);
    else box.State = verb === "stop" ? "exited" : "running";
    response.writeHead(204).end();
  }),
);

// ── Les faux services : ils ne répondent que si leur conteneur tourne, et qu'avec le bon jeton ──
const heard: string[] = [];
const box = (suffix: string) => docker.boxes.find((b) => b.name === `${docker.self}-${suffix}` && b.State === "running");
const services: Record<number, number> = {};
let voiceWorks = true;
services[8000] = await listen(
  http.createServer(async (request, response) => {
    const raw = await read(request);
    const at = box("chirp");
    if (!at) return request.socket.destroy();
    if (request.url === "/health") return response.end("{}");
    if (request.headers.authorization !== `Bearer ${at.spec.Env[0].slice(12)}`) return response.writeHead(401).end();
    heard.push(request.url === "/v1/audio/transcriptions" ? (raw.includes('name="quick"') ? "quick" : "listen") : request.url!);
    if (!voiceWorks && request.method === "POST") return response.writeHead(500).end('{"error":"no internet"}');
    response.end(request.url === "/v1/audio/speech" ? "RIFF" : '{"voices":[{"id":"a"}],"default":"a","text":"Bonjour"}');
  }),
);
services[7777] = await listen(
  http.createServer(async (request, response) => {
    const raw = await read(request);
    const at = box("den");
    if (!at) return request.socket.destroy();
    if (request.url === "/health") return response.end("{}");
    if (request.headers.authorization !== `Bearer ${at.spec.Env[0].slice(10)}`) return response.writeHead(401).end();
    if (request.method !== "POST") return response.writeHead(405).end();
    const message = JSON.parse(raw);
    if (message.id === undefined) return response.writeHead(202).end();
    const results: any = { initialize: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "den", version: "1" } }, "tools/list": { tools: [{ name: "remember", inputSchema: { type: "object", properties: {} } }] } };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: results[message.method] ?? {} }));
  }),
);

beforeEach(async () => {
  process.env.POKKO_DOCKER_URL = `http://127.0.0.1:${dockerPort}`;
  Object.assign(docker, { calls: [], boxes: [], volumes: {}, images: new Set(), networks: ["open-pokko_default", "open-pokko_voice", "open-pokko_notes"], self: "pokko", pull: "ok", create: "ok" });
  Object.assign(machine, { arch: () => "x64", total: () => 16_000, free: () => 8000, disk: () => 100_000, address: (_: string, port: number) => `http://127.0.0.1:${services[port]}` });
  images.voice.digest = images.notes.digest = DIGEST as any;
  voiceWorks = true;
  heard.length = 0;
  for (const c of listConnectors(ana)) await removeConnector(ana, c.id);
  removeVoice();
  for (const s of ["voice", "notes"]) setSetting(`house_${s}`, null);
});

const state = async (service: "voice" | "notes", user = ana): Promise<any> => (await houseState(user))[service];
async function until<T>(find: () => Promise<T> | T): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const found = await find();
    if (found) return found;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("rien n'est arrivé");
}
const settled = (service: "voice" | "notes") => until(async () => ((await state(service)).job ? null : state(service)));
const writes = () => docker.calls.filter((c) => !c.startsWith("GET"));
const stranger = (more: Partial<Box> = {}): Box => ({ Id: "main", name: "den-den-1", Image: "den-den", Labels: {}, State: "running", Command: "/pokko-den", ...more });

test("maison : deux images seulement, nommées dans le code, à l'empreinte exacte", () => {
  assert.deepEqual(Object.entries(published).map(([k, v]) => [k, v.image]), [["voice", "ghcr.io/open-pokko/chirp"], ["notes", "ghcr.io/open-pokko/den"]]);
  for (const { digest, commit } of Object.values(published)) {
    assert.match(commit, /^[0-9a-f]{40}$/);
    assert.ok(digest === null || /^sha256:[0-9a-f]{64}$/.test(digest));
  }
  for (const word of ["voice ", "Voice", "constructor", "__proto__", "toString", "", null, undefined, ["voice"], { voice: 1 }]) assert.equal(isService(word), false);
  // Aucune variable d'environnement ne change l'image.
  assert.deepEqual([...readFileSync(path.join(ROOT, "lib/server/house.ts"), "utf8").matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]), ["POKKO_SEARXNG_URL"]);
  assert.equal(shipped.address("pokko-den", 7777), "http://pokko-den:7777");
});

test("maison : seuls la route de l'administrateur et le démarrage du serveur y touchent, jamais un outil", () => {
  const files = (pattern: string) => globSync(pattern, { cwd: ROOT }).map((file) => file.replaceAll(path.sep, "/"));
  const users = files("{app,lib,components,instrumentation.ts}/**/*.{ts,tsx}")
    .concat("instrumentation.ts")
    .filter((file) => /server\/house["']|\.\/house["']/.test(readFileSync(path.join(ROOT, file), "utf8")));
  assert.deepEqual(users.sort(), ["app/api/house/route.ts", "instrumentation.ts"]);
  const docked = files("{app,lib}/**/*.{ts,tsx}").filter((file) => /\/docker["']/.test(readFileSync(path.join(ROOT, file), "utf8")));
  assert.deepEqual(docked.sort(), ["lib/server/burrows.ts", "lib/server/house.ts"]);
  const route = readFileSync(path.join(ROOT, "app/api/house/route.ts"), "utf8");
  assert.deepEqual([...route.matchAll(/export const \w+ = (\w+)\(/g)].map((m) => m[1]), ["admin", "admin"]);
  // De la requête, deux mots, et c'est tout.
  assert.deepEqual([...route.matchAll(/\bbody\b.*/g)].map((m) => m[0]), ["body }) => {", "body;"]);
  assert.match(route, /const \{ service, action \} = body;/);
});

test("maison : les notes s'installent, se relient, et le conteneur n'a que ce qu'il lui faut", async () => {
  await ACTIONS.install("notes", ana);
  const now = await settled("notes");
  assert.deepEqual([now.installed, now.running, now.link, now.answer, now.error], [true, true, "ours", "ok", null]);
  const [{ spec, name }] = docker.boxes;
  assert.equal(name, "pokko-den");
  assert.deepEqual(Object.keys(spec).sort(), ["Env", "ExposedPorts", "HostConfig", "Image", "Labels", "User"]);
  assert.equal(spec.Image, `ghcr.io/open-pokko/den@${DIGEST}`);
  assert.equal(spec.User, "1000:1000");
  assert.equal(spec.Env.length, 1);
  const { Mounts, LogConfig, ...host } = spec.HostConfig;
  assert.deepEqual(host, { NetworkMode: "open-pokko_notes", PortBindings: {}, PublishAllPorts: false, Privileged: false, ReadonlyRootfs: true, Tmpfs: {}, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Memory: 64 * 1024 ** 2, MemorySwap: 64 * 1024 ** 2, NanoCpus: 1e9, PidsLimit: 32, Init: true, RestartPolicy: { Name: "unless-stopped" } });
  assert.deepEqual(Mounts.map((m: any) => [m.Type, m.Source, m.Target]), [["volume", "pokko-den-notes", "/notes"]]);
  assert.doesNotMatch(JSON.stringify(spec), /docker\.sock|"bind"/);
  assert.equal(LogConfig.Config["max-size"], "5m");
  // Tout ce qui a été demandé à Docker, et rien d'autre.
  assert.deepEqual(writes(), [`POST /images/create?fromImage=${encodeURIComponent("ghcr.io/open-pokko/den")}&tag=${encodeURIComponent(DIGEST)}`, "POST /containers/create?name=pokko-den", `POST /containers/${docker.boxes[0].Id}/start`]);
});

test("maison : la voix parle et écoute une fois avant d'être dite prête", async () => {
  await ACTIONS.install("voice", ana);
  const now = await settled("voice");
  assert.deepEqual([now.link, now.answer, now.error], ["ours", "ok", null]);
  assert.deepEqual(heard.slice(0, 3), ["/v1/audio/speech", "listen", "quick"]);
  const { HostConfig: host } = docker.boxes[0].spec;
  assert.deepEqual([host.NetworkMode, host.Privileged, host.ReadonlyRootfs, host.PortBindings, host.Memory], ["open-pokko_voice", false, true, {}, 2560 * 1024 ** 2]);
  // Pas d'Internet pour ses voix : on le dit, et réessayer reprend le même conteneur.
  await ACTIONS.remove("voice");
  voiceWorks = false;
  await ACTIONS.install("voice", ana);
  const broken = await settled("voice");
  assert.match(broken.error, /n’a pas pu télécharger/);
  assert.equal(voiceConfig(), null);
  const [{ Id }] = docker.boxes;
  voiceWorks = true;
  await ACTIONS.install("voice", ana);
  assert.equal((await settled("voice")).answer, "ok");
  assert.equal(docker.boxes[0].Id, Id);
});

test("maison : le jeton est fabriqué, chiffré, et n'apparaît nulle part", async (context) => {
  const logged: string[] = [];
  context.mock.method(console, "error", (...parts: any[]) => void logged.push(parts.join(" ")));
  await ACTIONS.install("notes", ana);
  await settled("notes");
  const token = docker.boxes[0].spec.Env[0].slice("DEN_TOKEN=".length);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.match(getSetting("house_notes", null).token, /^enc1:/);
  const everything = JSON.stringify([...["settings", "connectors"].map((table) => db().prepare(`SELECT * FROM ${table}`).all()), await houseState(ana), listConnectors(ana)]);
  assert.ok(!everything.includes(token));
  assert.ok(!plain("notes", new Error(`invalid env DEN_TOKEN=${token}`)).includes(token));
  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes(token));
});

test("maison : désinstaller garde les notes, et les réinstaller les retrouve", async () => {
  await ACTIONS.install("notes", ana);
  await settled("notes");
  const born = docker.volumes["pokko-den-notes"].kept;
  await ACTIONS.remove("notes");
  assert.equal(docker.boxes.length, 0);
  assert.equal(listConnectors(ana).length, 0);
  const now = await state("notes");
  assert.deepEqual([now.installed, now.link, now.kept, now.blocked], [false, null, true, null]);
  await ACTIONS.install("notes", ana);
  assert.equal((await settled("notes")).answer, "ok");
  assert.equal(docker.volumes["pokko-den-notes"].kept, born);
  // Aucun appel n'efface un volume, ni ici ni dans le code.
  assert.ok(!docker.calls.some((c) => /^(DELETE|POST) \/volumes|[?&]v=/.test(c)));
  assert.doesNotMatch(readFileSync(path.join(ROOT, "lib/server/house.ts"), "utf8"), /"DELETE", `\/volumes|[?&]v=1|prune/);
});

test("maison : un conteneur installé à la main est reconnu, et on n'y touche jamais", async () => {
  const refused = async (service: "voice" | "notes", code: string) => {
    assert.equal((await state(service)).blocked.code, code);
    await assert.rejects(ACTIONS.install(service, ana));
    await assert.rejects(ACTIONS.restart(service));
    await assert.rejects(ACTIONS.stop(service));
    await ACTIONS.remove(service);
    assert.equal(docker.boxes.length, 1);
    assert.deepEqual(writes(), []);
  };
  docker.boxes = [stranger()];
  await refused("notes", "found");
  assert.deepEqual((await state("notes")).found, [{ name: "den-den-1", running: true }]);
  docker.boxes = [stranger({ Image: "sha256:123", Labels: { "com.docker.compose.service": "chirp" }, Command: "python server.py", name: "voix" })];
  await refused("voice", "found");
  // Le même nom que le nôtre, et même une fausse étiquette.
  docker.boxes = [stranger({ name: "pokko-den", Command: "nginx" })];
  await refused("notes", "name");
  docker.boxes = [stranger({ name: "pokko-den", Labels: { "pokko.house": "notes", "pokko.house-id": "une-autre-instance" } })];
  await refused("notes", "name");
  // Un volume du même nom, plein d'autre chose.
  docker.boxes = [stranger({ name: "web", Command: "nginx" })];
  docker.volumes["pokko-den-notes"] = { Name: "pokko-den-notes", Labels: null };
  await refused("notes", "volume");
});

test("maison : un Den installé à la main à côté n'empêche pas de mettre à jour le nôtre", async () => {
  await ACTIONS.install("notes", ana);
  await settled("notes");
  const [{ Id }] = docker.boxes;
  docker.boxes.push(stranger());
  images.notes.digest = `sha256:${"b".repeat(64)}` as any;
  const now = await state("notes");
  assert.deepEqual([now.update, now.blocked, now.found.length], [true, null, 1]);
  await ACTIONS.install("notes", ana);
  assert.equal((await settled("notes")).update, false);
  assert.ok(!docker.boxes.some((b) => b.Id === Id));
  assert.ok(docker.boxes.some((b) => b.Id === "main"));
  assert.ok(!writes().some((c) => c.includes("/main")));
});

test("maison : Docker injoignable un moment, le nôtre reste le nôtre, même sous un autre nom", async () => {
  docker.self = "chez-moi";
  await ACTIONS.install("notes", ana);
  assert.equal((await settled("notes")).container, "chez-moi-den");
  process.env.POKKO_DOCKER_URL = "";
  const now = await state("notes");
  assert.deepEqual([now.link, now.container, now.blocked.code], ["ours", "chez-moi-den", "docker"]);
});

test("maison : ce que l'utilisateur a branché lui-même n'est ni remplacé ni retiré", async () => {
  docker.boxes = [stranger({ name: "pokko-den", spec: { Env: ["DEN_TOKEN=le-mien-a-moi-12345"] } })];
  await addConnector(ana, { catalog: "den", values: { address: `localhost:${services[7777]}`, token: "le-mien-a-moi-12345" } });
  const now = await state("notes");
  assert.deepEqual([now.link, now.answer, now.blocked.code], ["yours", "ok", "linked"]);
  await assert.rejects(ACTIONS.install("notes", ana), /toi-même/);
  await ACTIONS.remove("notes");
  assert.equal(listConnectors(ana).length, 1);
  const cloud = http.createServer((_, response) => response.writeHead(404).end());
  await saveVoice({ url: `http://127.0.0.1:${await listen(cloud)}/v1` });
  assert.deepEqual([(await state("voice")).link, (await state("voice")).answer], ["yours", "ok"]);
  await assert.rejects(ACTIONS.install("voice", ana), /toi-même/);
  await ACTIONS.remove("voice");
  assert.ok(voiceConfig());
});

test("maison : refuse clairement quand la machine ne peut pas", async () => {
  const no = async (service: "voice" | "notes") => {
    const { blocked } = await state(service);
    if (blocked) await assert.rejects(ACTIONS.install(service, ana), { message: blocked.text });
    return blocked && [blocked.code, blocked.have, blocked.need];
  };
  assert.equal(await no("voice"), null);
  machine.disk = () => 1200;
  assert.deepEqual(await no("voice"), ["disk", 1200, 2120]);
  machine.free = () => 900;
  assert.deepEqual(await no("voice"), ["memory", 900, 1500]);
  assert.equal(await no("notes"), null);
  machine.total = () => 1900;
  assert.deepEqual(await no("voice"), ["small", 1900, 3000]);
  docker.networks = ["open-pokko_default", "open-pokko_tailnet"];
  assert.equal((await no("notes"))![0], "networks");
  machine.arch = () => "arm64";
  assert.equal((await no("notes"))![0], "arch");
  images.notes.digest = null;
  assert.equal((await no("notes"))![0], "unpublished");
  images.notes.digest = "latest" as any;
  assert.equal((await no("notes"))![0], "unpublished");
  process.env.POKKO_DOCKER_URL = "";
  assert.equal((await no("notes"))![0], "docker");
  assert.deepEqual(writes(), []);
});

test("maison : la vraie mesure de la machine donne des nombres", () => {
  for (const measure of [shipped.total, shipped.free, shipped.disk]) assert.ok(measure() > 0 && Number.isFinite(measure()));
});

test("maison : on voit l'avancement, et une coupure se reprend", async () => {
  docker.pull = "cut";
  await ACTIONS.install("notes", ana);
  assert.deepEqual(await until(async () => ((await state("notes")).job?.percent === 25 ? (await state("notes")).job : null)), { step: "download", percent: 25 });
  docker.seen();
  const cut = await settled("notes");
  assert.match(cut.error, /coupé.*déjà arrivé est gardé/);
  assert.equal(docker.boxes.length, 0);
  docker.pull = "denied";
  await ACTIONS.install("notes", ana);
  assert.match((await settled("notes")).error, /pas disponible/);
  docker.pull = "ok";
  docker.create = "write /var: no space left on device";
  await ACTIONS.install("notes", ana);
  assert.match((await settled("notes")).error, /plus de place/);
  docker.create = "ok";
  await ACTIONS.install("notes", ana);
  const done = await settled("notes");
  assert.deepEqual([done.error, done.answer], [null, "ok"]);
});

test("maison : le serveur redémarre pendant l'installation, elle reprend ; pas sans fin, ni pour quelqu'un qui n'est plus admin", async () => {
  docker.pull = "slow";
  await ACTIONS.install("notes", ana);
  await until(async () => (await state("notes")).job?.percent);
  pauseHouse();
  await until(() => !(globalThis as any).__pokkoHouse.size);
  assert.deepEqual([getSetting("house_notes", null).going, (await state("notes")).job.step], [true, "queue"]);
  docker.pull = "ok";
  resumeHouse();
  resumeHouse();
  assert.equal((await settled("notes")).answer, "ok");
  assert.equal(docker.boxes.length, 1);
  // Rien en cours : redémarrer ne relance rien.
  const before = docker.calls.length;
  resumeHouse();
  assert.equal(docker.calls.length, before);
  setSetting("house_notes", { by: ana, going: true, tries: 4 });
  resumeHouse();
  assert.match((await state("notes")).error, /plusieurs fois/);
  const bob = account("Bob");
  db().prepare("UPDATE users SET role = 'user' WHERE id = ?").run(bob);
  docker.boxes = [];
  docker.calls = [];
  setSetting("house_notes", { by: bob, going: true });
  resumeHouse();
  assert.match((await settled("notes")).error, /plus administratrice/);
  assert.deepEqual(writes(), []);
});

test("maison : annuler pendant le téléchargement ne laisse rien", async () => {
  docker.pull = "slow";
  await ACTIONS.install("voice", ana);
  await until(async () => (await state("voice")).job?.percent);
  await assert.rejects(ACTIONS.restart("voice"), /en cours/);
  await ACTIONS.remove("voice");
  const now = await state("voice");
  assert.deepEqual([now.job, now.error, now.installed, now.link], [null, null, false, null]);
});

test("maison : deux installations passent l'une après l'autre", async () => {
  docker.pull = "slow";
  await ACTIONS.install("voice", ana);
  await ACTIONS.install("notes", ana);
  await ACTIONS.install("notes", ana);
  assert.equal((await state("notes")).job.step, "queue");
  assert.equal(writes().length, 1);
  docker.pull = "ok";
  await ACTIONS.remove("voice");
  assert.equal((await settled("notes")).answer, "ok");
  assert.equal(docker.boxes.length, 1);
});

test("maison : une nouvelle version garde les notes, le jeton et le branchement", async () => {
  await ACTIONS.install("notes", ana);
  await settled("notes");
  const [old] = docker.boxes;
  const [link] = listConnectors(ana);
  images.notes.digest = `sha256:${"b".repeat(64)}` as any;
  assert.equal((await state("notes")).update, true);
  await ACTIONS.install("notes", ana);
  const now = await settled("notes");
  assert.deepEqual([now.update, now.answer, docker.boxes.length], [false, "ok", 1]);
  assert.notEqual(docker.boxes[0].Id, old.Id);
  assert.deepEqual(docker.boxes[0].spec.Env, old.spec.Env);
  assert.equal(listConnectors(ana)[0].id, link.id);
  assert.equal(Object.keys(docker.volumes).length, 1);
});

test("maison : arrêter, relancer, et un branchement retiré par erreur se refait", async () => {
  await ACTIONS.install("notes", ana);
  await settled("notes");
  await ACTIONS.stop("notes");
  // Arrêté : on ne lui demande même pas s'il répond.
  assert.deepEqual([(await state("notes")).running, (await state("notes")).answer], [false, null]);
  await ACTIONS.stop("notes");
  await ACTIONS.restart("notes");
  assert.equal((await state("notes")).answer, "ok");
  await removeConnector(ana, listConnectors(ana)[0].id);
  assert.equal((await state("notes")).link, null);
  await ACTIONS.install("notes", ana);
  assert.equal((await settled("notes")).link, "ours");
  // Un autre administrateur voit que ça marche, et chez qui : les notes d'Ana ne deviennent pas les siennes.
  const zoe = account("Zoé");
  assert.deepEqual([(await state("notes", zoe)).owner, (await state("notes", zoe)).answer, listConnectors(zoe).length], ["Ana", "ok", 0]);
});
