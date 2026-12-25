// Les connexions : OAuth, serveurs SSH, Tailscale, agendas, déclencheurs, Telegram. Tout est faux et local.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { after, test } from "node:test";
import ssh2 from "ssh2";
import { sanitizeConfig } from "@/lib/agents";
import { CATALOG } from "@/lib/connectors";
import { insertAgent } from "@/lib/server/agents";
import { db, setSetting } from "@/lib/server/db";
import { backup } from "@/lib/server/backup";
import { chooseCopy, copyDue, copyNow, copyState } from "@/lib/server/backup-copy";
import { addHook, editHook, HookError, knowsShare, listHooks, readCall, readPayload, receive, receiveShare, removeHook, tidyShare } from "@/lib/server/hooks";
import { encrypt } from "@/lib/server/secret";
import { addConnector, addHost, callTool, connectorTools, finishLogin, listConnectors, learnSystems, listHosts, removeHost } from "@/lib/server/mcp";
import { authorizeCommand, KeyNeeded, readHost, readOs, sshKey, validKey } from "@/lib/server/servers";
import { SERVICES } from "@/lib/server/services";
import { readCalendar } from "@/lib/server/services/ical";
import { guessServers } from "@/lib/server/services/mail";
import { closePublic, closeSecure, dial, joinTailnet, openPublic, openSecure, publicAddress, readStatus, secureAddress } from "@/lib/server/tailnet";
import { parts, toHtml } from "@/lib/server/telegram";

const account = (name: string) => Number(db().prepare("INSERT INTO users (email, name, salt, hash, created_at, role) VALUES (?, ?, '', '', 0, 'admin')").run(`${name}@example.com`, name).lastInsertRowid);
const opened: any[] = [];
const listen = (server: any): Promise<number> => new Promise((done) => server.listen(0, "127.0.0.1", () => (opened.push(server), done(server.address().port))));
after(() => opened.forEach((s) => (s.close(), s.closeAllConnections?.())));
// Windows n'a pas de socket dans un dossier : un « pipe » tient le même rôle.
const socketFile = (name: string) => (process.platform === "win32" ? `\\\\.\\pipe\\pokko-${process.pid}-${name}` : `${process.env.POKKO_DATA_DIR}/${name}`);
const body = async (request: any) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text;
};

// Un serveur MCP protégé par OAuth, avec son serveur d'autorisation.
function mcpServer() {
  const state = { valid: "jeton-1", refreshed: 0, refuse: false, registered: null as any };
  const server = http.createServer(async (request, response) => {
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const url = new URL(request.url, base);
    const json = (data: any, status = 200, headers = {}) => response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(data));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json({ resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname === "/.well-known/oauth-authorization-server") return json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
    if (url.pathname === "/register") {
      state.registered = JSON.parse(await body(request));
      return json({ ...state.registered, client_id: "client-1" }, 201);
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(await body(request));
      if (form.get("grant_type") === "refresh_token") {
        if (state.refuse) return json({ error: "invalid_grant" }, 400);
        state.valid = `jeton-${++state.refreshed + 1}`;
      } else if (form.get("code") !== "bon-code" || !form.get("code_verifier")) return json({ error: "invalid_grant" }, 400);
      return json({ access_token: state.valid, token_type: "Bearer", expires_in: 3600, ...(form.get("grant_type") === "refresh_token" ? {} : { refresh_token: "retour" }) });
    }
    if (request.headers.authorization !== `Bearer ${state.valid}`) return json({ error: "invalid_token" }, 401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    if (request.method !== "POST") return response.writeHead(405).end();
    const message = JSON.parse(await body(request));
    if (message.id === undefined) return response.writeHead(202).end();
    const results: Record<string, any> = {
      initialize: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "faux", version: "1" } },
      "tools/list": { tools: [{ name: "lire", description: "Lit.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }, { name: "écrire", inputSchema: { type: "object", properties: {} } }] },
      "tools/call": { content: [{ type: "text", text: "Voilà." }] },
    };
    json({ jsonrpc: "2.0", id: message.id, result: results[message.method] ?? {} });
  });
  return { server, state };
}

test("se connecter avec son compte : enregistrement, retour, renouvellement, expiration", async () => {
  const user = account("oauth");
  const other = account("oauth-autre");
  const { server, state } = mcpServer();
  const url = `http://127.0.0.1:${await listen(server)}/mcp`;
  const origin = "http://localhost:3000";
  const { redirect } = await addConnector(user, { name: "Faux", transport: "http", url }, origin);
  const going = new URL(redirect);
  assert.equal(going.pathname, "/authorize");
  assert.equal(going.searchParams.get("redirect_uri"), `${origin}/api/connectors/callback`);
  assert.equal(going.searchParams.get("code_challenge_method"), "S256");
  assert.deepEqual(state.registered.redirect_uris, [`${origin}/api/connectors/callback`]);
  assert.equal(listConnectors(user).length, 0);
  const back = going.searchParams.get("state");
  // Le retour n'est valable que pour la personne qui est partie, et une seule fois.
  await assert.rejects(() => finishLogin(other, { state: back, code: "bon-code" }), /expiré/);
  const id = await finishLogin(user, { state: back, code: "bon-code" });
  await assert.rejects(() => finishLogin(user, { state: back, code: "bon-code" }), /expiré/);
  const [connector] = listConnectors(user);
  assert.equal(connector.id, id);
  assert.deepEqual(connector.tools.map((t) => t.mode), ["auto", "ask"]);
  assert.ok(!JSON.stringify(connector).includes("jeton"));
  const row: any = () => db().prepare("SELECT * FROM connectors WHERE id = ?").get(id);
  assert.ok(!row().config.includes("jeton"));
  assert.equal(await callTool(row(), "lire", {}), "Voilà.");
  // Jeton périmé : renouvelé sans déranger personne.
  state.valid = "autre";
  assert.equal(await callTool(row(), "lire", {}), "Voilà.");
  assert.equal(state.refreshed, 1);
  // Accès retiré : on le dit, et l'écran propose de se reconnecter.
  state.valid = "encore-autre";
  state.refuse = true;
  await assert.rejects(() => callTool(row(), "lire", {}), /a expiré/);
  assert.equal(listConnectors(user)[0].expired, true);
});

test("se connecter : accès refusé, et serveur qui veut une clé", async () => {
  const user = account("oauth-refus");
  const { server } = mcpServer();
  const url = `http://127.0.0.1:${await listen(server)}/mcp`;
  const { redirect } = await addConnector(user, { name: "Faux", transport: "http", url }, "http://localhost:3000");
  await assert.rejects(() => finishLogin(user, { state: new URL(redirect).searchParams.get("state"), error: "access_denied" }), /refusé l’accès/);
  const closed = `http://127.0.0.1:${await listen(http.createServer((_, r) => void r.writeHead(401).end()))}/mcp`;
  await assert.rejects(() => addConnector(user, { name: "Clé", transport: "http", url: closed }, "http://localhost:3000"), /demande une clé/);
  // Sans écran (un Pok qui branche), on ne part pas dans le vide.
  await assert.rejects(() => addConnector(user, { catalog: "todoist" }), /Se connecter/);
});

// Un serveur SSH : `accept` dit quelle clé ou quel mot de passe passe.
const hostKey = (): string => {
  const key = ssh2.utils.generateKeyPairSync("ed25519").private;
  return validKey(key) ? key : hostKey();
};
function sshServer(hostKey: string, { password = "", keys = [] as string[] } = {}) {
  const ran: string[] = [];
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      if (ctx.method === "password" && password && ctx.password === password) return ctx.accept();
      if (ctx.method === "publickey" && keys.some((k) => k.split(" ")[1] === ctx.key.data.toString("base64"))) return ctx.accept();
      ctx.reject(["publickey", "password"]);
    });
    client.on("ready", () =>
      client.on("session", (accept) =>
        accept().on("exec", (ok, _no, { command }) => {
          ran.push(command);
          const stream = ok();
          const added = command.match(/ssh-ed25519 \S+/)?.[0];
          if (added) keys.push(added);
          stream.write(command.includes("/etc/pve") ? "ubuntu|Ubuntu 26.04 LTS\n" : command.includes("docker logs") ? "ligne 1\nligne 2\n" : "tout va bien\n");
          stream.exit(command.includes("échoue") ? 3 : 0);
          stream.end();
        }),
      ),
    );
  });
  return { server, ran, keys };
}

test("serveurs : la clé, le mot de passe une seule fois, les outils", async () => {
  const user = account("ssh");
  const identity = hostKey();
  const fake = sshServer(identity, { password: "sésame" });
  const port = await listen(fake.server);
  const input = { name: "maison", host: "127.0.0.1", user: "moi", port };
  await assert.rejects(() => addHost(user, input), KeyNeeded);
  await assert.rejects(() => addHost(user, { ...input, password: "faux" }), /Mot de passe refusé/);
  // « root » n'est jamais deviné, et son refus s'explique.
  await assert.rejects(() => addHost(user, { ...input, user: "" }), /Il manque l’utilisateur/);
  await assert.rejects(() => addHost(user, { ...input, user: "root", password: "faux" }), /« root »/);
  assert.deepEqual(listHosts(user), []);
  await addHost(user, { ...input, password: "sésame" });
  assert.equal(fake.keys.length, 1);
  const [host] = listHosts(user);
  assert.match(host.fingerprint, /^SHA256:/);
  const row: any = db().prepare("SELECT * FROM connectors WHERE user_id = ? AND catalog = 'servers'").get(user);
  assert.ok(!row.config.includes("sésame") && !JSON.stringify(listConnectors(user)).includes("PRIVATE"));
  // Les outils connaissent le nom des serveurs ; les commandes demandent l'accord, pas la lecture.
  const tools = Object.values(connectorTools(user, "pok"));
  assert.deepEqual(tools.map((t) => t.approval), [false, false, true]);
  assert.deepEqual(tools[0].parameters.properties.server.enum, ["maison"]);
  assert.equal(await callTool(row, "server_run", { server: "maison", command: "uptime" }), "tout va bien");
  assert.match(await callTool(row, "server_run", { server: "maison", command: "échoue" }), /code de sortie 3/);
  assert.match(await callTool(row, "server_logs", { server: "maison", kind: "container", name: "nginx" }), /ligne 2/);
  // Cet outil est libre : il ne doit jamais laisser passer un bout de commande.
  for (const name of ["nginx; rm -rf /", "$(id)", "-f", "a b", "`id`", ""]) await assert.rejects(() => callTool(row, "server_logs", { server: "maison", kind: "container", name }), /invalide/);
  await assert.rejects(() => callTool(row, "server_run", { server: "ailleurs", command: "ls" }), /Serveur inconnu/);
  await assert.rejects(() => addHost(user, input), /déjà un serveur/);
  // Changer d'utilisateur ou de nom, sans perdre ni doubler le serveur.
  await addHost(user, { ...input, name: "nas", user: "autre", replace: "maison" });
  assert.deepEqual(listHosts(user), [{ ...host, name: "nas", user: "autre" }]);
  await assert.rejects(() => addHost(user, { ...input, replace: "maison" }), /n’existe plus/);
  // Un serveur branché avant qu'on retienne son système.
  assert.equal(host.os.id, "ubuntu");
  const { os, ...before } = listHosts(user)[0];
  db().prepare("UPDATE connectors SET config = ? WHERE id = ?").run(encrypt(JSON.stringify({ transport: "ssh", hosts: [before] })), row.id);
  await learnSystems(user);
  assert.deepEqual(listHosts(user), [{ ...before, os }]);
  removeHost(user, "nas");
  assert.equal(listConnectors(user).length, 0);
});

test("serveurs : une machine qui change d'identité est refusée", async () => {
  const user = account("ssh-identite");
  const keys = [sshKey(user).public];
  const first = sshServer(hostKey(), { keys });
  const port = await listen(first.server);
  await addHost(user, { name: "web", host: "127.0.0.1", user: "moi", port });
  await new Promise((done) => first.server.close(done));
  const impostor = sshServer(hostKey(), { keys });
  await new Promise<void>((done) => impostor.server.listen(port, "127.0.0.1", () => (opened.push(impostor.server), done())));
  const row: any = db().prepare("SELECT * FROM connectors WHERE user_id = ?").get(user);
  await assert.rejects(() => callTool(row, "server_run", { server: "web", command: "ls" }), /a changé/);
  assert.deepEqual(impostor.ran, []);
});

test("sauvegardes : la copie attend un serveur, et réessaie une heure après", async () => {
  const user = account("copie");
  backup();
  assert.equal(copyDue(), false);
  await assert.rejects(() => chooseCopy(user, { server: "ailleurs" }), /n’existe plus/);
  // Un serveur retiré depuis : l'échec se voit, et on ne s'acharne pas.
  setSetting("backupCopy", { userId: user, server: "parti", key: false });
  assert.equal(copyDue(), true);
  await copyNow();
  assert.match(copyState(user).copy.error, /n’existe plus/);
  assert.equal(copyState(account("autre-admin")).copy.folder, null);
  assert.equal(copyDue(), false);
  assert.equal(copyDue(Date.now() + 2 * 3600_000), true);
  await chooseCopy(user, {});
  assert.equal(copyState(user).copy, null);
});

test("serveurs : le système, pour son logo", () => {
  assert.deepEqual(readOs("ubuntu|Ubuntu 26.04 LTS\n"), { id: "ubuntu", label: "Ubuntu 26.04 LTS" });
  assert.deepEqual(readOs("linux|"), { id: "linux", label: "" });
  for (const odd of ["", "tout va bien", "a b|c", "../x|y"]) assert.deepEqual(readOs(odd), { id: "", label: "" });
});

test("serveurs : une clé illisible est refaite, une bonne est gardée", () => {
  const user = account("ssh-cle");
  setSetting(`ssh-key-${user}`, { private: "abîmée", public: "ssh-ed25519 AAAA pokko" });
  const key = sshKey(user);
  assert.ok(validKey(key.private));
  assert.deepEqual(sshKey(user), key);
});

test("serveurs : adresses lues, commande à coller", () => {
  assert.deepEqual(readHost({ host: "ivy@nas:2222" }), { name: "nas", host: "nas", port: 2222, user: "ivy", fingerprint: "" });
  assert.equal(readHost({ host: "fd7a:115c:a1e0::1", user: "ivy" }).host, "fd7a:115c:a1e0::1");
  assert.equal(readHost({ host: "100.64.0.1", user: "ivy", port: "" }).port, 22);
  assert.throws(() => readHost({ host: "100.64.0.1" }), /Il manque l’utilisateur/);
  for (const host of ["", "a b", "nas; ls", "-oProxy", "nas:99999"]) assert.throws(() => (host === "-oProxy" ? readHost({ host: "nas", user: "-oProxy" }) : readHost({ host, user: "ivy" })));
  assert.match(authorizeCommand("ssh-ed25519 AAAA pokko"), /grep -qF 'ssh-ed25519 AAAA pokko'/);
});

test("Tailscale : état lu, et passage par le proxy", async () => {
  const peer = (name: string, ip: string, Online: boolean, more = {}) => ({ HostName: name, DNSName: `${name}.reseau.ts.net.`, TailscaleIPs: [ip], OS: "linux", Online, ...more });
  const status = { BackendState: "Running", AuthURL: "", CurrentTailnet: { Name: "reseau" }, Peer: { a: peer("zeta", "100.64.0.3", true, { sshHostKeys: ["x"] }), b: peer("alpha", "100.64.0.2", false), c: peer("beta", "100.64.0.4", true) } };
  const read = readStatus(status, true);
  assert.deepEqual(read.machines.map((m) => m.name), ["beta", "zeta", "alpha"]);
  assert.equal(read.machines[1].ssh, true);
  assert.equal(readStatus({ BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/x" }, true).state, "login");

  // Un faux Tailscale : son socket, son proxy, et une machine qu'on ne joint que par lui.
  const target = net.createServer((s) => void s.end("bonjour"));
  const port = await listen(target);
  let asked = "";
  const proxy = http.createServer();
  proxy.on("connect", (request, socket) => {
    asked = request.url;
    const onward = net.connect(port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      onward.pipe(socket).pipe(onward);
    });
  });
  const file = socketFile("ts.sock");
  const daemon = http.createServer((_, r) => void r.end(JSON.stringify(status)));
  await new Promise<void>((done) => daemon.listen(file, () => (opened.push(daemon), done())));
  process.env.POKKO_TAILSCALE_SOCKET = file;
  process.env.POKKO_TAILSCALE_PROXY = `http://127.0.0.1:${await listen(proxy)}`;
  try {
    const hello = async (host: string) => {
      let text = "";
      for await (const chunk of await dial(host, port)) text += chunk;
      return text;
    };
    assert.equal(await hello("zeta"), "bonjour");
    assert.equal(asked, `100.64.0.3:${port}`);
    // Une adresse ordinaire ne passe jamais par le proxy.
    asked = "";
    assert.equal(await hello("127.0.0.1"), "bonjour");
    assert.equal(asked, "");
  } finally {
    delete process.env.POKKO_TAILSCALE_SOCKET;
    delete process.env.POKKO_TAILSCALE_PROXY;
  }
});

test("Tailscale : l'adresse sécurisée ferme les autres ports avant d'ouvrir, et rien ne s'ouvre sans certificat", async () => {
  const state = { prefs: { ShieldsUp: true } as any, serve: null as any, certs: [] as string[], broken: false, calls: [] as string[] };
  const daemon = http.createServer(async (request, response) => {
    const route = `${request.method} ${request.url!.replace("/localapi/v0/", "")}`;
    const sent = JSON.parse((await body(request)) || "null");
    const json = (value: any, code = 200) => void response.writeHead(code).end(JSON.stringify(value));
    if (request.method !== "GET" || route.includes("cert/")) state.calls.push(route);
    if (route === "GET status") return json({ BackendState: "Running", Self: { DNSName: "pokko.reseau.ts.net." }, CertDomains: state.certs, Peer: {} });
    if (route === "GET serve-config") return json(state.serve);
    if (route === "POST serve-config") return json((state.serve = sent) && null);
    if (route === "GET prefs") return json(state.prefs);
    if (route === "PATCH prefs") return json(Object.assign(state.prefs, sent));
    return state.broken ? json("non", 500) : json(null);
  });
  const file = socketFile("ts2.sock");
  await new Promise<void>((done) => daemon.listen(file, () => (opened.push(daemon), done())));
  process.env.POKKO_TAILSCALE_SOCKET = file;
  try {
    // Le Tailscale de la machine : on n'y touche pas.
    await assert.rejects(openSecure, /celui de la machine/);
    assert.equal(await secureAddress(), "");
    process.env.POKKO_TAILSCALE_PROXY = "http://tailscale:1055";
    await assert.rejects(openSecure, /HTTPS est coupé/);
    state.certs = ["pokko.reseau.ts.net"];
    state.broken = true;
    await assert.rejects(openSecure);
    assert.equal(state.prefs.ShieldsUp, true);
    assert.equal(state.serve, null);

    state.broken = false;
    state.calls = [];
    assert.equal(await openSecure(), "https://pokko.reseau.ts.net");
    assert.deepEqual(state.calls, ["GET cert/pokko.reseau.ts.net?type=crt", "POST serve-config", "PATCH prefs"]);
    assert.equal(state.serve.TCP["1055"].TCPForward, "127.0.0.1:9");
    assert.equal(state.serve.AllowFunnel, undefined);
    assert.equal(await secureAddress(), "https://pokko.reseau.ts.net");

    await closeSecure();
    assert.equal(state.prefs.ShieldsUp, true);
    assert.equal(await secureAddress(), "");
    await openSecure();
    await joinTailnet();
    assert.equal(await secureAddress(), "");
  } finally {
    delete process.env.POKKO_TAILSCALE_SOCKET;
    delete process.env.POKKO_TAILSCALE_PROXY;
  }
});

test("Tailscale : l'adresse publique des liens de partage ne laisse passer que leurs chemins, à côté de l'adresse sécurisée", async () => {
  const state = { prefs: { ShieldsUp: true } as any, serve: null as any, caps: {} as any };
  const daemon = http.createServer(async (request, response) => {
    const route = `${request.method} ${request.url!.replace("/localapi/v0/", "")}`;
    const sent = JSON.parse((await body(request)) || "null");
    const json = (value: any, code = 200) => void response.writeHead(code).end(JSON.stringify(value));
    if (route === "GET status") return json({ BackendState: "Running", Self: { DNSName: "pokko.reseau.ts.net.", CapMap: state.caps }, CertDomains: ["pokko.reseau.ts.net"], Peer: {} });
    if (route === "GET serve-config") return json(state.serve);
    if (route === "POST serve-config") return json((state.serve = sent) && null);
    if (route === "GET prefs") return json(state.prefs);
    if (route === "PATCH prefs") return json(Object.assign(state.prefs, sent));
    return json(null);
  });
  const file = socketFile("ts3.sock");
  await new Promise<void>((done) => daemon.listen(file, () => (opened.push(daemon), done())));
  process.env.POKKO_TAILSCALE_SOCKET = file;
  const host = "pokko.reseau.ts.net";
  try {
    await assert.rejects(openPublic, /relie Open-Pokko à Tailscale/);
    process.env.POKKO_TAILSCALE_PROXY = "http://tailscale:1055";
    // Funnel pas permis : rien ne s'ouvre.
    await assert.rejects(openPublic, /Funnel n’est pas permis/);
    assert.equal(state.serve, null);
    state.caps = { funnel: null, "https://tailscale.com/cap/funnel-ports?ports=443,8443,10000": null };

    await openSecure();
    assert.equal(await openPublic(), `https://${host}:8443`);
    assert.equal(await publicAddress(), `https://${host}:8443`);
    assert.deepEqual(state.serve.AllowFunnel, { [`${host}:8443`]: true });
    const handlers = state.serve.Web[`${host}:8443`].Handlers;
    assert.deepEqual(Object.keys(handlers).sort(), ["/_next/static/", "/api/shared/", "/mini-app.html", "/s/"]);
    assert.equal(handlers["/s/"].Proxy, "http://pokko:3000/s");
    assert.equal(handlers["/mini-app.html"].Proxy, "http://pokko:3000/mini-app.html");
    // L'adresse sécurisée reste privée, et le port du proxy reste bouché.
    assert.equal(state.serve.Web[`${host}:443`].Handlers["/"].Proxy, "http://pokko:3000");
    assert.equal(state.serve.AllowFunnel[`${host}:443`], undefined);
    assert.equal(state.serve.TCP["1055"].TCPForward, "127.0.0.1:9");

    // Fermer l'adresse sécurisée garde les liens, et l'inverse.
    await closeSecure();
    assert.equal(await secureAddress(), "");
    assert.equal(await publicAddress(), `https://${host}:8443`);
    await openSecure();
    await closePublic();
    assert.equal(await publicAddress(), "");
    assert.equal(await secureAddress(), `https://${host}`);
    assert.equal(state.serve.AllowFunnel, undefined);
    await closeSecure();
    assert.equal(state.prefs.ShieldsUp, true);
    assert.deepEqual(state.serve, {});

    // Une instance déjà sur Internet garde son adresse, sans toucher à Tailscale.
    process.env.POKKO_SHARE_URL = "https://pokko.example.org/";
    assert.equal(await openPublic(), "https://pokko.example.org");
    assert.deepEqual(state.serve, {});
  } finally {
    delete process.env.POKKO_TAILSCALE_SOCKET;
    delete process.env.POKKO_TAILSCALE_PROXY;
    delete process.env.POKKO_SHARE_URL;
  }
});

test("agenda par lien : répétitions, exceptions, journées entières", () => {
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0",
    "BEGIN:VEVENT", "UID:cours", "DTSTART:20260302T080000Z", "DTEND:20260302T090000Z", "RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE:20260309T080000Z", "SUMMARY:Maths", "LOCATION:B12", "END:VEVENT",
    "BEGIN:VEVENT", "UID:cours", "RECURRENCE-ID:20260316T080000Z", "DTSTART:20260317T100000Z", "DTEND:20260317T110000Z", "SUMMARY:Maths (déplacé)", "END:VEVENT",
    "BEGIN:VEVENT", "UID:conge", "DTSTART;VALUE=DATE:20260320", "DTEND;VALUE=DATE:20260321", "SUMMARY:Férié", "END:VEVENT",
    "BEGIN:VEVENT", "UID:annule", "STATUS:CANCELLED", "DTSTART:20260310T080000Z", "DTEND:20260310T090000Z", "SUMMARY:Annulé", "END:VEVENT",
    "END:VCALENDAR"].join("\r\n");
  const events = readCalendar(ics, new Date("2026-03-01"), new Date("2026-03-31"));
  assert.deepEqual(events.map((e) => [e.title, e.start]), [["Maths", "2026-03-02T08:00:00.000Z"], ["Maths (déplacé)", "2026-03-17T10:00:00.000Z"], ["Férié", "2026-03-20"], ["Maths", "2026-03-23T08:00:00.000Z"]]);
  assert.equal(events[0].location, "B12");
  assert.equal(events[2].allDay, true);
});

test("boîte mail : serveurs devinés", async () => {
  assert.equal((await guessServers("moi@icloud.com")).imap, "imap.mail.me.com");
  assert.equal((await guessServers("moi@orange.fr")).smtp, "smtp.orange.fr");
  await assert.rejects(() => guessServers("moi@outlook.com"), /Microsoft/);
});

test("catalogue : chaque fiche se tient", () => {
  assert.equal(new Set(CATALOG.map((c) => c.id)).size, CATALOG.length);
  for (const c of CATALOG) {
    assert.equal(c.transport === "service", c.id in SERVICES, c.id);
    if (c.login) assert.match(c.url, /^https:\/\//, c.id);
  }
});

test("déclencheurs : fichiers d'un raccourci iPhone, et limites", async () => {
  const user = account("hooks-fichiers");
  const agent = insertAgent(user, sanitizeConfig({ name: "Lune", type: "assistant" }));
  addHook(user, { agentId: agent, name: "Partage", task: "Regarde." });
  const [{ token }] = listHooks(user);
  const call = (body: any, headers = {}) => new Request("http://pokko/api/hook/x", { method: "POST", body, headers });
  const form = new FormData();
  form.append("texte", "https://exemple.fr");
  form.append("fichier", new File(["Bonjour"], "note.txt", { type: "text/plain" }));
  form.append("vide", new File([], "rien.txt"));
  const read = await readCall(token, call(form));
  assert.equal(read.body, "texte : https://exemple.fr");
  assert.deepEqual(read.files.map((f) => [f.name, Buffer.from(f.data, "base64").toString()]), [["note.txt", "Bonjour"]]);
  // Une photo HEIC ne bloque pas le reste.
  await receive(token, read.type, read.body, [{ name: "IMG_1.HEIC", type: "image/heic", data: Buffer.from([0, 1, 2, 0, 255]).toString("base64") }, ...read.files]);
  const kept: any[] = db().prepare("SELECT name FROM files WHERE user_id = ?").all(user);
  assert.deepEqual(kept.map((f) => f.name), ["note.txt"]);

  const raw = await readCall(token, call(Buffer.from("%PDF-"), { "content-type": "application/pdf" }));
  assert.equal(raw.files[0].name, "partage.pdf");
  assert.equal((await readCall(token, call("{}", { "content-type": "application/json" }))).body, "{}");
  const refused = (status: number) => (error: any) => error instanceof HookError && error.status === status;
  await assert.rejects(readCall(token, call("x".repeat(64_001))), refused(413));
  await assert.rejects(readCall("inconnu", call(form)), refused(404));
  await assert.rejects(readCall(token, call("abîmé", { "content-type": "multipart/form-data" })), refused(400));
});

const b64 = (text: string | Buffer) => Buffer.from(text as any).toString("base64");
const JPEG = Buffer.from("ffd8ffe000104a464946", "hex");
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(20)]);
// Ce que fait le raccourci : la même entrée dans un champ texte et un champ fichier.
const shortcut = (parts: [string, string | File][]) => {
  const form = new FormData();
  for (const [key, value] of parts) form.append(key, value as any);
  return new Request("http://pokko/api/hook/share/x", { method: "POST", body: form });
};
const shareOf = (name: string) => {
  const user = account(name);
  const agent = insertAgent(user, sanitizeConfig({ name: "Lune", type: "assistant" }));
  const id = addHook(user, { agentId: agent, name: "Partage iPhone", task: "Regarde.", share: true });
  return { user, agent, id, token: listHooks(user)[0].token as string };
};

test("partage iPhone : ce qui arrive deux fois n'est gardé qu'une fois", () => {
  const file = (name: string, data: string | Buffer) => ({ name, type: "", data: b64(data) });
  // Une photo donne aussi son nom en texte ; convertie, son original HEIC ne sert plus.
  assert.deepEqual(tidyShare(["IMG_1"], [file("IMG_1.HEIC", HEIC), file("IMG_1.jpg", JPEG)]), { text: "", files: [file("IMG_1.jpg", JPEG)] });
  // Un lien se déguise aussi en fichier ; un texte aussi.
  assert.deepEqual(tidyShare(["https://a.fr/x"], [file("a.webloc", "<plist><string>https://a.fr/x</string></plist>")]), { text: "https://a.fr/x", files: [] });
  assert.deepEqual(tidyShare([], [file("lien", Buffer.from("bplist00\x5f\x10\x0ehttps://a.fr/y\x08\x0b", "latin1"))]), { text: "https://a.fr/y", files: [] });
  assert.deepEqual(tidyShare(["Salut"], [file("Texte.txt", "Salut")]), { text: "Salut", files: [] });
  // Un long texte devient un fichier, pour être lu en entier.
  const long = tidyShare(["mot ".repeat(5000)], []);
  assert.deepEqual([long.text, long.files.length, long.files[0].name], ["", 1, "partage.txt"]);
});

test("partage iPhone : une phrase pour chaque cas, dans la langue de la personne", async () => {
  const { user, token } = shareOf("partage");
  const send = async (parts: [string, string | File][]) => receiveShare(token, shortcut(parts));
  assert.deepEqual(await send([["text", "https://exemple.fr/a"]]), { status: 202, text: "Bien reçu : un lien. Lune s’en occupe." });
  assert.equal(listHooks(user)[0].last.ok, true);
  const two = [["file", new File([JPEG], "1.jpg")], ["file", new File([JPEG], "2.jpg")], ["file", new File(["Le code est 4821"], "note.txt")], ["text", "1.jpg\n2.jpg\nnote.txt"]] as [string, File][];
  assert.equal((await send(two)).text, "Bien reçu : 2 photos et un fichier. Lune s’en occupe.");
  db().prepare("UPDATE users SET lang = 'en' WHERE id = ?").run(user);
  assert.equal((await send([["text", "Bonjour"]])).text, "Got it: some text. Lune is on it.");
  const refused = await send([["text", "IMG_7"], ["file", new File([HEIC], "IMG_7.HEIC")]]);
  assert.equal(refused.status, 415);
  assert.match(refused.text, /HEIC photo.*Most Compatible/);
  assert.deepEqual([listHooks(user)[0].last.ok, listHooks(user)[0].last.text], [false, refused.text]);
  assert.equal((await send([["text", " "]])).status, 400);
  const many = Array.from({ length: 5 }, (_, i) => ["file", new File([JPEG], `${i}.jpg`)]) as [string, File][];
  assert.deepEqual(await send(many), { status: 413, text: "Too much data: 4 files of 8 MB at most." });
  // Envoyé tel quel, sans formulaire, un type inconnu reste un fichier.
  assert.equal((await receiveShare(token, new Request("http://pokko/", { method: "POST", body: Buffer.from([0, 1, 2]), headers: { "content-type": "video/quicktime" } }))).status, 415);
  const stranger = new Request("http://pokko/", { method: "POST", body: "x", headers: { "accept-language": "fr-FR" } });
  assert.match((await receiveShare("inconnu", stranger)).text, /ne marche plus/);
});

test("partage iPhone : une seule adresse, remplacée d'un coup, à soi seul", async () => {
  const { user, agent, id, token } = shareOf("partage-adresse");
  const other = account("partage-autre");
  // Redemander l'adresse rend la même : le raccourci installé continue de marcher.
  assert.equal(addHook(user, { agentId: agent, name: "Partage iPhone", task: "Autre.", share: true }), id);
  assert.deepEqual(listHooks(user).map((h) => [h.token, h.task]), [[token, "Autre."]]);
  assert.deepEqual(listHooks(other), []);
  assert.equal(editHook(other, id, { renew: true }), false);
  assert.equal(removeHook(other, id), false);
  // Deux partages : le second attend encore quand l'adresse change. Il ne part pas.
  const waiting = [receive(token, "", "un"), receive(token, "", "deux")];
  editHook(user, id, { renew: true });
  for (const call of waiting) await assert.rejects(call, /ne sert plus/);
  assert.deepEqual(listHooks(user)[0].last, { renewed: true });
  assert.equal(knowsShare(token), false);
  assert.equal((await receiveShare(token, shortcut([["text", "x"]]))).status, 404);
  assert.equal((await receiveShare(listHooks(user)[0].token, shortcut([["text", "x"]]))).status, 202);
  // Un déclencheur ordinaire ne répond pas à l'adresse du partage.
  addHook(user, { agentId: agent, name: "Alerte", task: "Résume." });
  assert.equal(knowsShare(listHooks(user).find((h) => !h.share)!.token), false);
});

test("partage iPhone : trop d'envois, même refusés, et c'est fini pour une heure", async () => {
  const { token } = shareOf("partage-limite");
  const big = () => new Request("http://pokko/", { method: "POST", body: "x", headers: { "content-length": "99000000" } });
  for (let i = 0; i < 30; i++) assert.equal((await receiveShare(token, big())).status, 413);
  assert.equal((await receiveShare(token, shortcut([["text", "x"]]))).status, 429);
  assert.equal(knowsShare(token), true);
});

test("déclencheurs : adresse secrète, pause, données lisibles", async () => {
  const user = account("hooks");
  const other = account("hooks-autre");
  const agent = insertAgent(user, sanitizeConfig({ name: "Nova", type: "assistant" }));
  const id = addHook(user, { agentId: agent, name: "Alerte", task: "Résume." });
  assert.throws(() => addHook(other, { agentId: agent, name: "Vol", task: "x" }), /Choisis un Pok/);
  const [hook] = listHooks(user);
  assert.ok(hook.token.length >= 32);
  assert.ok(!(db().prepare("SELECT token FROM hooks WHERE id = ?").get(id) as any).token.includes(hook.token));
  const status = (work: () => unknown) => {
    try {
      work();
    } catch (error) {
      return error instanceof HookError ? error.status : error;
    }
  };
  assert.equal(status(() => receive("inconnu", "", "")), 404);
  assert.equal(status(() => receive(hook.token, "", "x".repeat(64_001))), 413);
  editHook(user, id, { paused: true });
  assert.equal(status(() => receive(hook.token, "", "")), 409);
  editHook(user, id, { paused: false });
  editHook(user, id, { renew: true });
  assert.equal(status(() => receive(hook.token, "", "")), 404);
  assert.equal(editHook(other, id, { paused: true }), false);
  // Sans fournisseur d'IA, le Pok dit qu'il n'a pas pu ; l'appel est compté, et les suivants limités.
  const { token } = listHooks(user)[0];
  assert.match(await receive(token, "application/json", '{"a":1}'), /pas pu/);
  assert.equal(listHooks(user)[0].count, 1);
  for (let i = 0; i < 29; i++) await receive(token, "", "");
  assert.equal(status(() => receive(token, "", "")), 429);
  assert.equal(readPayload("application/json", '{"a":[1]}'), '{\n "a": [\n  1\n ]\n}');
  assert.equal(readPayload("application/x-www-form-urlencoded", "texte=Salut+%C3%A0+toi"), "texte : Salut à toi");
  assert.equal(readPayload("text/plain", " brut "), "brut");
});

test("Telegram : mise en forme et découpage", () => {
  assert.equal(toHtml("# Titre\n**gras** et *fin* <b>"), "<b>Titre</b>\n<b>gras</b> et <i>fin</i> &lt;b&gt;");
  assert.equal(toHtml("`a < b` [lien](https://x.fr/?a=1&b=2)"), '<code>a &lt; b</code> <a href="https://x.fr/?a=1&amp;b=2">lien</a>');
  assert.equal(toHtml("```js\nif (a && b) {}\n```"), "<pre>if (a &amp;&amp; b) {}</pre>");
  assert.equal(toHtml("- un\n- deux"), "• un\n• deux");
  assert.equal(toHtml("2 * 3 * 4"), "2 * 3 * 4");
  const long = parts(`\`\`\`\n${"ligne de code\n".repeat(60)}\`\`\``, 300);
  assert.ok(long.length > 2 && long.every((p) => (p.match(/```/g) ?? []).length % 2 === 0));
  assert.deepEqual(parts("court"), ["court"]);
});
