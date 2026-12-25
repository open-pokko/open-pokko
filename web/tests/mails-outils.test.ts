// Les mails par un seul chemin (Gmail et Thunderbird ensemble), et les outils des services rangés en tiroirs.
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import { insertAgent, findAgent } from "@/lib/server/agents";
import { sanitizeConfig } from "@/lib/agents";
import { db, setSetting } from "@/lib/server/db";
import { createDevice, poll, receive } from "@/lib/server/devices";
import { extraTools } from "@/lib/server/extra-tools";
import { insertProvider } from "@/lib/server/ai";
import { startConversation } from "@/lib/server/conversation";
import { computerPrompt } from "@/lib/server/computer";
import { doubledByMail, mailPrompt } from "@/lib/server/mailbox";
import { attachGoogle, connectorTools, listConnectors, updateConnector } from "@/lib/server/mcp";
import { decrypt } from "@/lib/server/secret";
import { OPEN_SERVICE, slimTool, toolBox } from "@/lib/server/tool-choice";

let n = 0;
const someone = (config: any = {}) => {
  const id = Number(db().prepare("INSERT INTO users (email, name, salt, hash, created_at, role) VALUES (?, 'Jo', '', '', 0, 'admin')").run(`m${++n}@example.com`).lastInsertRowid);
  const agent: any = insertAgent(id, sanitizeConfig({ name: "Pip", ...config }));
  const row: any = findAgent(id, agent.id ?? agent);
  const user = { id, role: "admin", name: "Jo" };
  return { id, row, user, context: { user, row, config: JSON.parse(row.config), via: "web" } };
};
const attach = (id: number, email: string, ids = ["gmail"]) =>
  attachGoogle(id, ids, { access_token: `acces-${email}`, refresh_token: "r", expires_in: 3600, scope: "" }, { email, project: "p", clientId: "c", clientSecret: "s" });
const b64 = (text: string) => Buffer.from(text).toString("base64url");
const at = (iso: string) => String(Date.parse(iso));

// Un faux Gmail : deux comptes, un mail chacun, plus un mail avec pièce jointe.
const BOXES: Record<string, any[]> = {
  "acces-jo@gmail.com": [{ id: "aa11", internalDate: at("2027-01-02T10:00:00Z"), labelIds: ["UNREAD"], snippet: "On mange &amp; on parle ?", payload: { headers: [{ name: "From", value: "Marie <marie@ecole.fr>" }, { name: "Subject", value: "Midi" }], mimeType: "text/plain", body: { data: b64("On mange et on parle ?") } } }],
  "acces-pro@boite.fr": [
    {
      id: "bb22",
      internalDate: at("2027-01-03T10:00:00Z"),
      snippet: "La facture",
      payload: {
        headers: [{ name: "From", value: "Compta <compta@boite.fr>" }, { name: "Subject", value: "Votre facture" }],
        mimeType: "multipart/mixed",
        parts: [
          { mimeType: "text/html", body: { data: b64('<style>p{}</style><p>Bonjour <a href="https://boite.fr/f?a=1&amp;b=2">ici</a></p>') } },
          { mimeType: "application/pdf", filename: "facture.pdf", body: { attachmentId: "piece", size: 5 } },
        ],
      },
    },
  ],
};
const seen: string[] = [];
let down = "";
const real = globalThis.fetch;
beforeEach(() => {
  seen.length = 0;
  down = "";
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = new URL(String(input?.url ?? input));
    const who = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    if (url.hostname !== "gmail.googleapis.com") return new Response("", { status: 404 });
    seen.push(`${who} ${url.pathname.replace("/gmail/v1/users/me", "")} ${url.searchParams.get("q") ?? ""}`);
    if (who === down) return Response.json({ error: { message: "panne" } }, { status: 500 });
    if (url.pathname.endsWith("/messages")) return Response.json({ messages: BOXES[who].map((m) => ({ id: m.id })) });
    if (url.pathname.endsWith("/attachments/piece")) return Response.json({ data: b64("%PDF-") });
    const mail = BOXES[who].find((m) => url.pathname.endsWith(`/${m.id}`));
    return mail ? Response.json(mail) : Response.json({ error: { message: "introuvable" } }, { status: 404 });
  }) as any;
});
afterEach(() => void (globalThis.fetch = real));

// Un faux terrier, avec Thunderbird branché sur une adresse d'école.
function burrow(jo: any, email: string) {
  const { id } = createDevice(jo.id, "Bureau de Pip", "burrow") as any;
  setSetting(`mailbox_${id}`, jo.row.id);
  return id;
}

test("mail_search lit tous les Gmail d'un coup, sans ordinateur ni Thunderbird", async () => {
  const jo = someone();
  attach(jo.id, "jo@gmail.com");
  attach(jo.id, "pro@boite.fr");
  const tools = extraTools(jo.id, jo.row);
  assert.ok(tools.mail_search && tools.mail_read && tools.mail_attachment);
  assert.equal(tools.computer_mail_setup, undefined);
  assert.match(tools.mail_search.description, /jo@gmail\.com, pro@boite\.fr/);
  const found = await tools.mail_search.run({}, jo.context);
  // Le plus récent d'abord, chacun avec sa boîte ; la carte aussi.
  assert.deepEqual(found.data.mails.map((m: any) => [m.account, m.subject]), [["pro@boite.fr", "Votre facture"], ["jo@gmail.com", "Midi"]]);
  assert.match(found.data.mails[1].preview, /mange & on parle/);
  assert.equal(found.view.mails.items[0].account, "pro@boite.fr");
  assert.equal(found.last, true);
  assert.ok(seen.some((s) => s.endsWith("/messages in:inbox")));
  // Lire et prendre la pièce jointe vont au bon compte, avec l'id seul.
  const mail = await tools.mail_read.run({ id: found.data.mails[0].id }, jo.context);
  assert.match(mail.data.text, /Bonjour ici \(https:\/\/boite\.fr\/f\?a=1&b=2\)/);
  assert.equal(mail.data.account, "pro@boite.fr");
  assert.equal(mail.data.attachments[0].name, "facture.pdf");
  const file = await tools.mail_attachment.run({ id: found.data.mails[0].id, index: 0 }, jo.context);
  assert.equal(file.data.file, "facture.pdf");
});

test("mail_search : une seule boîte, des mots, une boîte en panne qui ne se cache pas", async () => {
  const jo = someone();
  attach(jo.id, "jo@gmail.com");
  attach(jo.id, "pro@boite.fr");
  const { mail_search } = extraTools(jo.id, jo.row);
  const one = await mail_search.run({ account: "boite.fr", query: "facture", days: 3 }, jo.context);
  assert.deepEqual(one.data.boxes, ["pro@boite.fr"]);
  assert.ok(seen.every((s) => s.startsWith("acces-pro@boite.fr")));
  assert.match(seen[0], /facture after:\d+$/);
  await assert.rejects(mail_search.run({ account: "autre@x.fr" }, jo.context), /pas branchée.*jo@gmail\.com, pro@boite\.fr/);
  down = "acces-jo@gmail.com";
  const partial = await mail_search.run({}, jo.context);
  assert.equal(partial.data.mails.length, 1);
  assert.match(partial.data.unread_boxes[0], /^jo@gmail\.com : .*panne/);
  assert.equal(partial.last, undefined);
});

test("Gmail et le Thunderbird d'un terrier répondent ensemble, une adresse en double passe par Google", async () => {
  const jo = someone({ computer: true });
  attach(jo.id, "jo@gmail.com");
  const id = burrow(jo, "jo@ecole.fr");
  let address = "jo@ecole.fr";
  const kinds: string[] = [];
  await poll(id, { mode: "auto", web: true, hello: true }, new AbortController().signal);
  let on = true;
  const stop = new AbortController();
  const loop = (async () => {
    while (on) {
      const job = await poll(id, { mode: "auto", web: true }, stop.signal);
      if (job) {
        kinds.push(job.kind);
        receive(id, job.id, job.kind === "mail_status" ? { email: address } : job.kind === "mail_list" ? { mails: [{ id: "<x@ecole>", from: "Prof <prof@ecole.fr>", subject: "Cours", date: Date.parse("2027-01-04T10:00:00Z") / 1000 }], total: 1 } : { id: "<x@ecole>", from: "Prof", subject: "Cours", date: 0, text: "Salle 3" });
      }
    }
  })();
  try {
    const { mail_search, mail_read } = extraTools(jo.id, jo.row);
    const found = await mail_search.run({}, jo.context);
    assert.deepEqual(found.data.mails.map((m: any) => m.account), ["jo@ecole.fr", "jo@gmail.com"]);
    assert.equal((await mail_read.run({ id: found.data.mails[0].id }, jo.context)).data.text, "Salle 3");
    // L'adresse du terrier est maintenant connue : le Pok la voit dans ses consignes.
    assert.match(mailPrompt(jo.id, jo.row, jo.context.config), /jo@gmail\.com, jo@ecole\.fr.*mail_search/);
    address = "jo@gmail.com";
    kinds.length = 0;
    assert.deepEqual((await mail_search.run({}, jo.context)).data.boxes, ["jo@gmail.com"]);
    assert.ok(!kinds.includes("mail_list"));
  } finally {
    on = false;
    stop.abort();
    await loop;
  }
});

test("aucune consigne ne renvoie à Thunderbird ou au navigateur quand Gmail est branché", async () => {
  const jo = someone({ computer: true });
  attach(jo.id, "jo@gmail.com");
  await poll(burrow(jo, ""), { mode: "auto", web: true, hello: true }, new AbortController().signal);
  const said = computerPrompt(jo.id, jo.context.config, true);
  assert.doesNotMatch(said, /SES MAILS|mail\.google\.com|outlook\.office\.com\/mail/);
  const setup = await extraTools(jo.id, jo.row).computer_mail_setup.run({ email: "Jo@gmail.com" }, jo.context);
  assert.equal(setup.data.status, "already_connected");
});

test("un seul chemin pour lire : les outils de lecture de Gmail ne se montrent pas en double", () => {
  const jo = someone();
  attach(jo.id, "jo@gmail.com");
  const names = () => Object.values(connectorTools(jo.id, jo.row.id)).filter((t: any) => !doubledByMail(jo.id, jo.row.id, t.group)).map((t: any) => t.group.tool);
  assert.deepEqual(names().sort(), ["create_draft", "send_mail"]);
  // Lecture soumise à validation : on respecte ce réglage, et mail_search ne passe pas à côté.
  const [gmail] = listConnectors(jo.id);
  updateConnector(jo.id, gmail.id, { modes: { search_mail: "ask" } });
  assert.ok(names().includes("search_mail"));
  assert.equal(extraTools(jo.id, jo.row).mail_search, undefined);
});

// ── Les tiroirs ──
const fake = (name: string, size = 6000) => ({ type: "function", function: { name, description: "x", parameters: { type: "object", properties: { a: { type: "string", enum: ["y".repeat(size)] } } } } });
const GROUPS = Object.fromEntries([
  ["gmail_send", { id: "gmail", name: "Gmail", tool: "send_mail" }],
  ["gmail_label", { id: "gmail", name: "Gmail", tool: "create_label" }],
  ["cal_list", { id: "google-calendar", name: "Google Agenda", tool: "list_events" }],
  ["drive_find", { id: "google-drive", name: "Google Drive", tool: "search_files" }],
  ["notion_find", { id: "abc", name: "Notion", tool: "find" }],
]);
const ALL = ["remember", ...Object.keys(GROUPS)].map((name) => fake(name));
const shown = (said: string, used: string[] = []) => toolBox(ALL, GROUPS, { said, used }).list().map((t) => t.function.name);

test("seuls les services dont on parle sont ouverts, les autres restent nommés", () => {
  assert.deepEqual(shown("raconte une blague"), ["remember", OPEN_SERVICE]);
  assert.deepEqual(shown("envoie un mail à Bob"), ["remember", "gmail_send", OPEN_SERVICE]);
  assert.deepEqual(shown("mets ce mail à la corbeille"), ["remember", "gmail_send", "gmail_label", OPEN_SERVICE]);
  assert.deepEqual(shown("j'ai quoi demain ?"), ["remember", "cal_list", OPEN_SERVICE]);
  assert.deepEqual(shown("regarde sur notion"), ["remember", "notion_find", OPEN_SERVICE]);
  // Un service déjà utilisé dans la conversation reste ouvert : « et le suivant ? »
  assert.deepEqual(shown("et le suivant ?", ["drive_find"]), ["remember", "drive_find", OPEN_SERVICE]);
});

test("le Pok ouvre un service lui-même, même mal nommé", () => {
  const box = toolBox(ALL, GROUPS, { said: "bonjour" });
  const door = box.list().find((t) => t.function.name === OPEN_SERVICE)!;
  assert.deepEqual(door.function.parameters.properties.service.enum, ["Gmail", "Gmail (rangement)", "Google Agenda", "Google Drive", "Notion"]);
  assert.deepEqual(box.open("google drive").tools, ["drive_find"]);
  assert.equal(box.open("agenda").status, "opened");
  assert.ok(box.list().some((t) => t.function.name === "cal_list"));
  assert.match(box.open("Trello").error!, /Ceux que tu as : Gmail/);
  assert.match(box.open(undefined).error!, /inconnu/);
});

test("peu d'outils : rien n'est rangé. Et une fiche trop longue est raccourcie sans perdre un paramètre", () => {
  const few = ALL.map((t) => ({ ...t, function: { ...t.function, parameters: { type: "object", properties: {} } } }));
  assert.equal(toolBox(few, GROUPS).list().length, few.length);
  const slim = slimTool({ type: "function", function: { name: "x", description: `Fait la chose. ${"Détail sans fin. ".repeat(80)}\n(2 comptes : a@x.fr, b@x.fr.)`, parameters: { type: "object", title: "X", required: ["title"], properties: { title: { type: "string", title: "T", description: "d".repeat(900) } } } } });
  assert.ok(slim.function.description.length < 380);
  assert.match(slim.function.description, /2 comptes : a@x\.fr, b@x\.fr/);
  assert.equal(slim.function.parameters.title, undefined);
  assert.equal(slim.function.parameters.properties.title.type, "string");
  assert.ok(slim.function.parameters.properties.title.description.length < 170);
});

// ── Une vraie conversation, avec un faux modèle ──
type Turn = { tool?: string; args?: any; text?: string };
async function talk(jo: any, text: string, play: (tools: string[], messages: any[], round: number) => Turn, more = {}) {
  const requests: string[][] = [];
  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const { messages, tools } = JSON.parse(raw);
    const names = (tools ?? []).map((t: any) => t.function.name);
    requests.push(names);
    const turn = play(names, messages, requests.length);
    const delta = turn.tool ? { tool_calls: [{ index: 0, id: `c${requests.length}`, function: { name: turn.tool, arguments: JSON.stringify(turn.args ?? {}) } }] } : { content: turn.text };
    response.setHeader("content-type", "text/event-stream");
    response.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: turn.tool ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const google = globalThis.fetch;
  globalThis.fetch = ((input: any, init: any) => (String(input?.url ?? input).startsWith("http://127.0.0.1") ? real(input, init) : google(input, init))) as any;
  try {
    db().prepare("DELETE FROM providers").run();
    insertProvider({ name: "Faux", baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, apiKey: "x", models: ["demo"], defaultModel: "demo" } as any);
    const run = await startConversation({ user: jo.user, row: jo.row, text, signal: new AbortController().signal, ...more });
    return { reply: await run(), requests };
  } finally {
    db().prepare("DELETE FROM providers").run();
    server.close();
    server.closeAllConnections();
    globalThis.fetch = google;
  }
}

test("« récupère mes mails » : le modèle qui répond de tête est renvoyé vers mail_search, qui lit Gmail", async () => {
  const jo = someone({ computer: true });
  attach(jo.id, "jo@gmail.com");
  attach(jo.id, "pro@boite.fr");
  const { reply, requests } = await talk(jo, "Récupère mes derniers mails", (_tools, messages, round) => (round === 1 ? { text: "J'ouvre Thunderbird." } : messages.at(-1).role === "tool" ? { text: "Voilà." } : { tool: "mail_search" }));
  assert.ok(!requests[0].some((name) => /search_mail|read_mail|get_thread/.test(name)));
  const [step]: any[] = reply.tools;
  assert.equal(step.name, "mail_search");
  assert.deepEqual(step.mails.items.map((m: any) => m.account), ["pro@boite.fr", "jo@gmail.com"]);
  assert.doesNotMatch(reply.text, /Thunderbird/);
});

test("ni un inconnu sur Discord ni un membre de l'équipe n'atteint les mails et les services, même si le modèle insiste", async () => {
  const [jo, lea] = [someone(), someone()];
  attach(jo.id, "jo@gmail.com");
  // Le même Pok et la même question : seule change la personne qui parle.
  const ask = async (user: any, more = {}) => {
    seen.length = 0;
    const { reply, requests } = await talk({ user, row: jo.row }, "Lis-moi les derniers mails", (_tools, messages) => (messages.at(-1).role === "tool" ? { text: messages.at(-1).content } : { tool: "mail_search" }), more);
    return { text: reply.text, offered: requests[0].filter((name) => name.startsWith("mail_") || name.includes("__") || name === OPEN_SERVICE), read: seen.length };
  };
  const own = await ask(jo.user);
  assert.ok(own.offered.includes("mail_search") && own.read > 0);
  // Sur Discord, le Pok répond avec le compte de son propriétaire : seul le refus au moment de l'appel protège ses mails.
  const stranger = await ask(jo.user, { via: "discord", extra: { outsider: true, discordChannel: { id: "1" } } });
  assert.deepEqual([stranger.offered, stranger.read], [[], 0]);
  assert.match(stranger.text, /Réservé au propriétaire/);
  const member = await ask(lea.user);
  assert.deepEqual([member.offered, member.read], [[], 0]);
});

test("un service rangé : le modèle l'ouvre et s'en sert dans la même réponse, sans étape affichée", async () => {
  const jo = someone();
  attach(jo.id, "jo@gmail.com", ["gmail", "google-drive"]);
  // Le branchement revérifie le serveur de Google en arrière-plan et réécrit les fiches : on attend qu'il ait fini.
  const checked = () => (db().prepare("SELECT config FROM connectors WHERE user_id = ?").all(jo.id) as any[]).every((r) => JSON.parse(decrypt(r.config)).checkedAt);
  for (let i = 0; i < 200 && !checked(); i++) await new Promise((done) => setTimeout(done, 10));
  assert.ok(checked());
  // De vraies fiches sont longues : on gonfle celles-ci pour dépasser la limite.
  for (const row of db().prepare("SELECT id, tools FROM connectors WHERE user_id = ?").all(jo.id) as any[]) {
    const tools = JSON.parse(row.tools).map((t: any) => ({ ...t, schema: { ...t.schema, properties: { ...t.schema.properties, big: { type: "string", enum: ["z".repeat(9000)] } } } }));
    db().prepare("UPDATE connectors SET tools = ? WHERE id = ?").run(JSON.stringify(tools), row.id);
  }
  const { reply, requests } = await talk(jo, "Retrouve la convention de Bob", (tools, messages, round) => {
    if (round === 1) return { tool: OPEN_SERVICE, args: { service: "Google Drive" } };
    if (round === 2) return { tool: tools.find((name) => name.endsWith("__search_files"))!, args: { search: "convention" } };
    return { text: `Fini : ${messages.filter((m) => m.role === "tool").length}` };
  });
  assert.ok(requests[0].includes(OPEN_SERVICE) && !requests[0].some((name) => name.endsWith("__search_files")));
  assert.ok(requests[1].some((name) => name.endsWith("__search_files")));
  assert.equal(reply.tools.length, 1);
  assert.match((reply.tools[0] as any).name, /search_files$/);
  assert.equal(reply.text, "Fini : 2");
});

test("la bande, l'ordinateur et le navigateur s'ouvrent à la demande", () => {
  const names = ["remember", "set_reminder", "mail_search", "connector_connect", "computer_mail_setup", "ask_agent", "create_pok", "computer_run", "computer_file_get", "computer_web_open", "computer_web_signin"];
  const all = names.map((name) => fake(name, 3500));
  const extra = (said: string, options = {}) => toolBox(all, {}, { said, ...options }).list().map((t) => t.function.name).filter((name) => !["remember", "set_reminder", "mail_search", "connector_connect", "computer_mail_setup", OPEN_SERVICE].includes(name));
  const [crew, computer, browser] = [["ask_agent", "create_pok"], ["computer_run", "computer_file_get"], ["computer_web_open", "computer_web_signin"]];
  assert.deepEqual(extra("rappelle-moi le pain à 18h"), []);
  assert.deepEqual(extra("cherche le mail de Bob"), []);
  assert.deepEqual(extra("cherche un vélo d'occasion"), browser);
  assert.deepEqual(extra("va sur leboncoin.fr"), browser);
  assert.deepEqual(extra("lance les tests sur mon pc"), computer);
  assert.deepEqual(extra("demande à l'autre pok"), crew);
  // Un nom de collègue suffit, c'est la conversation qui le voit.
  assert.deepEqual(extra("et Nori, il en dit quoi ?", { opened: ["crew"] }), crew);
  // Appelé alors qu'il est rangé (ses consignes le citent) : son tiroir s'ouvre, pas les autres.
  const box = toolBox(all, {}, { said: "bonjour" });
  assert.equal(box.reveal("computer_web_open"), true);
  assert.equal(box.reveal("computer_web_open"), false);
  assert.equal(box.reveal("remember"), false);
  assert.deepEqual([...box.opened], ["browser"]);
});

test("un collègue nommé sans @ : le Pok a de quoi lui parler", async () => {
  const jo = someone({ computer: true });
  insertAgent(jo.id, sanitizeConfig({ name: "Nori" }));
  await poll(burrow(jo, ""), { mode: "auto", web: true, hello: true }, new AbortController().signal);
  const first = async (text: string) => (await talk(jo, text, () => ({ text: "Ok." }))).requests[0];
  const quiet = await first("raconte une blague");
  assert.ok(quiet.includes(OPEN_SERVICE) && !quiet.includes("ask_agent") && !quiet.includes("computer_run"));
  assert.ok((await first("et Nori, ça lui plairait ?")).includes("ask_agent"));
});
