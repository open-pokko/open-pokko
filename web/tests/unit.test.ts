import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { t, translateApproval } from "@/lib/i18n";
import { joinShared } from "@/lib/share";
import { DEFAULT_PINS, FIRST_SEEN, withNewPages } from "@/lib/pins";
import { inLang } from "@/lib/server/lang";
import { sanitizeConfig } from "@/lib/agents";
import { insertAgent } from "@/lib/server/agents";
import { citedSources, linkSources } from "@/lib/documents";
import { activate, insertProvider, listProviders } from "@/lib/server/ai";
import { addFile, documentsOf, documentsPrompt, editDocument, keepFile, listDocuments, pageText, readableDocument, removeDocument, saveDocument, searchPassages, split } from "@/lib/server/documents";
import { readPages, saveFiles, transcriptText } from "@/lib/server/files";
import { PDF_TOOLS, pdfName, readAmount, readPdfArgs } from "@/lib/server/pdf-tools";
import { inkOf, totals } from "@/lib/server/pdf";
import { HANDY_TOOLS, pickPlace } from "@/lib/server/handy-tools";
import { contextSize, requestBudget } from "@/lib/server/ai";
import { listen, removeStt, removeVoice, saveStt, saveVoice } from "@/lib/server/voice";
import { compact, summaryFor, forgetSummary } from "@/lib/server/summary";
import { parseWindow } from "@/lib/format";
import { destination, isBareLink, knownSite, linkTitle, rehypeLinkCards, shortLink } from "@/lib/links";
import { modelBrand } from "@/lib/model-brand";
import { filterRows, numberOf, numericColumns, sortRows, toCsv } from "@/lib/table";
import { exportPok, importPok } from "@/lib/server/pok-file";
import { backups, noteTrouble, moveBackup, recovered, relay, setBackup, troubleKind } from "@/lib/server/relay";
import { isCutOff } from "@/lib/server/ai";
import { budgetFor, estimateTokens, fit, lighten, unburden } from "@/lib/server/budget";
import { dates, evaluate } from "@/lib/server/calc";
import { db, logActivity } from "@/lib/server/db";
import { firstMessages, forgetFrom, olderMessages, recentMessages, replaceable, searchMessages, startTopic, topicStart, transcript, undoTopic } from "@/lib/server/history";
import { createServer } from "node:http";
import { createHash as sha1 } from "node:crypto";
import { buildChannel, sendMessage, toMrkdwn } from "@/lib/server/bots";
import { generateKeyPairSync, randomUUID, sign as rsaSign } from "node:crypto";
import { createDevice, poll, receive as nestAnswers } from "@/lib/server/devices";
import { listRecipes, recipeTools } from "@/lib/server/recipes";
import { finishTeaching, startTeaching, stopTeaching } from "@/lib/server/teach";
import { approvalCard, checkCall, receive } from "@/lib/server/teams";
import { decodePage, htmlToText } from "@/lib/server/web";
import { clean } from "@/lib/server/discord";
import { approvalBlocks, plainText, startSlack, stopSlack } from "@/lib/server/slack";
import { due } from "@/lib/server/initiative";
import { hollow, nothingToSay, quiet } from "@/lib/server/nothing";
import { toolDefinitions } from "@/lib/server/tools";
import { addMission, describe, editMission, listMissions, parseSchedule } from "@/lib/server/missions";
import { addDevice, hasDevice, removeDevice } from "@/lib/server/push";
import { decrypt, encrypt } from "@/lib/server/secret";
import { backup, listBackups } from "@/lib/server/backup";
import { addReminder, editReminder, POK_TOOLS } from "@/lib/server/pok-tools";
import { catalog, forgetCatalog, inspect } from "@/lib/server/shop";
import snapshot from "@/lib/server/shop-snapshot.json";
import { callFilter } from "@/lib/server/text-calls";

const account = (name: string) => Number(db().prepare("INSERT INTO users (email, name, salt, hash, created_at, role) VALUES (?, ?, '', '', 0, 'user')").run(`${name}@example.com`, name).lastInsertRowid);
const say = (user: number, agent: string, kind: string, data: any) => Number(db().prepare("INSERT INTO activity (user_id, agent_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?)").run(user, agent, kind, JSON.stringify(data), Date.now()).lastInsertRowid);

test("calcul : priorités, puissances, fonctions", () => {
  assert.equal(evaluate("2 + 3 * 4"), 14);
  assert.equal(evaluate("-2 ^ 2"), -4);
  assert.equal(evaluate("2 ^ 3 ^ 2"), 512);
  assert.equal(evaluate("round(sqrt(2), 3)"), 1.414);
  assert.equal(evaluate("6 × 7 ÷ 2"), 21);
});

test("calcul : rien d'autre qu'un calcul", () => {
  for (const bad of ["", "2 +", "process.exit()", "constructor", "1; 2", "(".repeat(200)]) assert.throws(() => evaluate(bad), undefined, bad);
});

test("dates : fins de mois et dates impossibles", () => {
  assert.equal(dates({ from: "2027-01-31", add_months: 1 }).result.date, "2027-02-28");
  assert.equal(dates({ from: "2028-02-28", to: "2028-03-01" }).days_between, 2);
  assert.throws(() => dates({ from: "2027-02-31" }));
});

test("horaires des missions", () => {
  assert.deepEqual(parseSchedule({ time: "8h", days: "lundi et jeudi" }), { time: "08:00", days: [1, 4] });
  assert.deepEqual(parseSchedule({ every_hours: 6 }), { every: 6 });
  for (const bad of [{ time: "25:00" }, { every_hours: 0 }, {}]) assert.throws(() => parseSchedule(bad));
});

test("budget : la demande tient, la question reste entière", () => {
  const messages = [{ role: "system", content: "Tu es Pip." }, ...Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "blabla ".repeat(60) })), { role: "user", content: "Et demain ?" }];
  const small = fit(messages, undefined, 1200);
  assert.ok(estimateTokens(small.messages, small.tools) <= 1200);
  assert.equal(small.messages.at(-1).content, "Et demain ?");
  assert.equal(messages.length, 22);
});

test("budget : le dernier échange passe avant les outils secondaires", () => {
  const tool = (name: string) => ({ type: "function", function: { name, description: "d".repeat(400), parameters: { type: "object", properties: {} } } });
  const tools = ["web_search", "weather", "show_chart", "todo", "calculate", "read_page"].map(tool);
  const messages = [
    { role: "system", content: "Tu es Pip." },
    ...Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `ancien ${i} ` + "x".repeat(300) })),
    { role: "user", content: "Regarde mes serveurs" },
    { role: "assistant", content: "Voici l'état de tes machines : work va bien." },
    { role: "user", content: "show_chart stp" },
  ];
  // Les outils pris tels quels ne tiennent pas : ce sont eux qui partent, pas la réponse d'avant.
  const big = estimateTokens(messages, tools);
  const limit = Math.floor(big * 0.2);
  const small = fit(messages, tools, limit);
  assert.ok(small.messages.some((m) => String(m.content).includes("Voici l'état de tes machines")));
  assert.ok(small.tools.length < tools.length);
  assert.ok(estimateTokens(small.messages, small.tools) <= limit);
  // L'ancien historique, lui, a été réduit : le Pok en est prévenu.
  assert.match(small.messages[0].content, /faute de place/);
  assert.equal(small.messages.at(-1).content, "show_chart stp");
  // Rien n'est retiré quand tout tient.
  assert.equal(fit(messages, tools, big * 2).messages[0].content, "Tu es Pip.");
  // Ce qui a été retiré se compte : de quoi prévenir l'utilisateur.
  assert.ok(small.cut > 0);
  assert.equal(fit(messages, tools, big * 2).cut, 0);
});

test("coupure du fournisseur : reconnue, et l'allègement se défait", () => {
  assert.ok(isCutOff(new Error("Stream ended before producing a non-ping SSE event")));
  assert.ok(!isCutOff(new Error("Clé API invalide")));
  lighten({ id: "p" }, "m", 8000);
  assert.equal(budgetFor({ id: "p" }, "m"), 5600);
  unburden({ id: "p" }, "m");
  assert.equal(budgetFor({ id: "p" }, "m"), undefined);
});

test("appels d'outils écrits dans le texte : cachés, et lus", () => {
  const filter = callFilter();
  const seen = ["Je regarde. <tool_", 'call>{"name": "weather", "arguments": {"city": "Lyon"}}', "</tool_call>"].map((x) => filter.push(x)).join("");
  const { calls } = filter.end();
  assert.equal(seen.trim(), "Je regarde.");
  assert.deepEqual([calls[0].name, JSON.parse(calls[0].arguments)], ["weather", { city: "Lyon" }]);
});

test("secrets : chiffrés, et relus", () => {
  const sealed = encrypt("sk-secret");
  assert.ok(!sealed.includes("sk-secret"));
  assert.equal(decrypt(sealed), "sk-secret");
});

test("conversations : pages, recherche, export, et chacun chez soi", () => {
  const [ana, leo] = [account("ana"), account("leo")];
  const pip = insertAgent(ana, sanitizeConfig({ name: "Pip" }));
  for (let i = 0; i < 130; i++) {
    say(ana, pip, "message", { text: `question ${i}` });
    say(ana, pip, "reply", { text: i === 3 ? "Le **café** est prêt" : `réponse ${i}` });
  }
  const recent = recentMessages(ana);
  assert.equal(recent.length, 200);
  const older = olderMessages(ana, pip, recent[0].id);
  assert.equal(older.length, 50);
  assert.ok(older.at(-1).id < recent[0].id);
  assert.equal(searchMessages(ana, "cafe pret")[0].text, "Le **café** est prêt");
  assert.deepEqual(searchMessages(leo, "cafe"), []);
  assert.match(transcript(ana, pip).text, /^# Pip\n[\s\S]*\*\*ana\*\*[\s\S]*question 0[\s\S]*réponse 129/);
  assert.equal(transcript(leo, pip), null);

  const last = recent.findLast((m) => m.text === "question 129").id;
  assert.ok(replaceable(ana, pip, last));
  assert.equal(replaceable(ana, pip, recent[0].id), null);
  assert.equal(replaceable(leo, pip, last), null);
  forgetFrom(ana, pip, last);
  assert.equal(recentMessages(ana).at(-1).text, "réponse 128");
  assert.ok(firstMessages(ana)[pip] < older[0].id);
});

test("nouveau sujet : une coupure, qu'on peut défaire tant que rien n'est dit", () => {
  const zoe = account("zoe");
  const pip = insertAgent(zoe, sanitizeConfig({ name: "Pip" }));
  startTopic(zoe, pip);
  assert.equal(topicStart(zoe, pip), 0); // rien à oublier
  const asked = say(zoe, pip, "message", { text: "avant" });
  startTopic(zoe, pip);
  const start = topicStart(zoe, pip);
  assert.ok(start > asked);
  startTopic(zoe, pip);
  assert.equal(topicStart(zoe, pip), start);
  assert.equal(replaceable(zoe, pip, asked), null);
  assert.ok(undoTopic(zoe, pip) && replaceable(zoe, pip, asked));
  startTopic(zoe, pip);
  say(zoe, pip, "message", { text: "après" });
  assert.equal(undoTopic(zoe, pip), false);
  assert.equal(recentMessages(zoe).length, 2); // la coupure n'est pas un message
});

test("missions et rappels : modifiés par leur propriétaire seulement", () => {
  const [noa, eva] = [account("noa"), account("eva")];
  const pip = insertAgent(noa, sanitizeConfig({ name: "Pip" }));
  addMission(noa, pip, { title: "Veille", task: "Cherche", schedule: parseSchedule({ time: "08:00", days: [1, 3] }) });
  const [mission] = listMissions(noa);
  const next = { agentId: pip, title: "Veille du soir", task: "Cherche", schedule: parseSchedule({ time: "20:00", days: [5, 2] }) };
  assert.equal(editMission(eva, mission.id, next), false);
  assert.ok(editMission(noa, mission.id, next));
  assert.equal(describe(listMissions(noa)[0].schedule), "Chaque mardi, vendredi à 20:00");
  assert.throws(() => parseSchedule({ time: "08:00", days: [] }));

  const soon = Date.now() + 3_600_000;
  const { id } = addReminder(noa, pip, "Appeler Léa", soon);
  assert.equal(editReminder(eva, id, pip, "x", soon), false);
  assert.ok(editReminder(noa, id, pip, "Appeler Léo", soon));
  for (const at of [Date.now() - 1, NaN, Date.now() + 365 * 864e5]) assert.throws(() => addReminder(noa, pip, "x", at));
});

test("sauvegarde : une copie lisible, une seule par jour", () => {
  const file = backup();
  backup();
  assert.equal(listBackups().length, 1);
  const copy = new DatabaseSync(file, { readOnly: true });
  assert.ok((copy.prepare("SELECT COUNT(*) AS n FROM users").get() as any).n > 0);
  copy.close();
});

test("base : des écritures rapides, et un seul fichier une fois l'app arrêtée", () => {
  const dir = fs.mkdtempSync(path.join(process.env.POKKO_DATA_DIR!, "base-"));
  // Un vrai processus qui écrit puis s'arrête, sans le ménage que font les tests à la fin.
  const code = `
    fs.rmdirSync(process.env.POKKO_DATA_DIR);
    process.removeAllListeners("exit");
    process.env.POKKO_DATA_DIR = ${JSON.stringify(dir)};
    const { db, setSetting } = await import("@/lib/server/db");
    setSetting("essai", 1);
    console.log(db().prepare("PRAGMA journal_mode").get().journal_mode, fs.readdirSync(process.env.POKKO_DATA_DIR).length);
    process.exit(0);`;
  const said = execFileSync(process.execPath, ["--no-warnings", "--import", "./tests/setup.mjs", "--input-type=module", "-e", `import fs from "node:fs";${code}`], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8" });
  assert.equal(said.trim(), "wal 3");
  assert.deepEqual(fs.readdirSync(dir), ["pokko.db"]);
});

test("premiers messages : le plus ancien de chaque conversation, celles des autres à part", () => {
  const [yann, iris] = [account("yann"), account("iris")];
  const [a, b] = [insertAgent(yann, sanitizeConfig({ name: "Aki", type: "leader" })), insertAgent(yann, sanitizeConfig({ name: "Bo", type: "leader" }))];
  assert.deepEqual(firstMessages(yann), {});
  const add = (user: number, id: string, kind: string) => Number(logActivity(user, id, kind, { text: "x" }));
  add(yann, a, "tokens");
  const [reply, message] = [add(yann, a, "reply"), add(yann, b, "message")];
  for (const id of [a, b]) for (const kind of ["message", "reply"]) add(yann, id, kind);
  const other = add(iris, a, "message");
  assert.deepEqual(firstMessages(yann), { [a]: reply, [b]: message });
  assert.deepEqual(firstMessages(iris), { [a]: other });
});

test("notifications : seulement vers les services des navigateurs", () => {
  const [mia, tom] = [account("mia"), account("tom")];
  const keys = { p256dh: "x", auth: "y" };
  for (const endpoint of ["http://fcm.googleapis.com/a", "https://127.0.0.1/a", "https://fcm.googleapis.com:8443/a", "https://evil-googleapis.com/a", "https://fcm.googleapis.com.evil.tld/a", "nope"]) assert.throws(() => addDevice(mia, { endpoint, keys }), undefined, endpoint);
  const endpoint = "https://fcm.googleapis.com/fcm/send/abc";
  assert.throws(() => addDevice(mia, { endpoint }));
  addDevice(mia, { endpoint, keys });
  removeDevice(tom, endpoint);
  assert.ok(hasDevice(mia, endpoint));
  // Le même navigateur, avec un autre compte : il change de mains.
  addDevice(tom, { endpoint, keys });
  assert.ok(!hasDevice(mia, endpoint) && hasDevice(tom, endpoint));
  for (let i = 0; i < 15; i++) addDevice(tom, { endpoint: `${endpoint}${i}`, keys });
  assert.equal((db().prepare("SELECT COUNT(*) AS n FROM push_devices WHERE user_id = ?").get(tom) as any).n, 10);
});

test("partage : un lien donné deux fois n'est gardé qu'une fois", () => {
  assert.equal(joinShared(["Un titre", "À lire https://a.fr/x", "https://a.fr/x"]), "Un titre\nÀ lire https://a.fr/x");
  assert.equal(joinShared(["pareil", "pareil", ""]), "pareil");
  assert.equal(joinShared(["", "", ""]), "");
});

test("Shop : l'exemplaire livré est intact et sert de secours", async (context) => {
  for (const e of (snapshot.index as any).poks) assert.equal(createHash("sha256").update(Buffer.from((snapshot.files as any)[e.file], "base64")).digest("hex"), e.sha256, e.id);
  context.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
  forgetCatalog();
  const poks = await catalog();
  assert.ok(poks.length >= 6 && poks.every((p) => p.look?.name));
  assert.ok(await inspect(poks[0].id));
});

test("traductions : mêmes trous dans les deux langues, espaces insécables en français", async () => {
  const en = { ...(await import("@/lib/i18n/en")).default, ...(await import("@/lib/i18n/en-server")).default };
  const holes = (s: string) => [...new Set(s.match(/\{\d+\}/g))].sort().join();
  for (const [fr, text] of Object.entries(en)) assert.ok([...holes(text as string)].every((c) => holes(fr).includes(c)), fr);
  assert.equal(t("Ça va ?"), "Ça va ?");
});

test("traductions : les phrases du serveur se traduisent avec leurs noms, sans toucher à ce qu'un Pok a écrit", async () => {
  const en = (text: string) => inLang("en", text);
  assert.equal(en("Impossible de lire « bail du 3.pdf » : ce PDF est abîmé."), "Couldn't read “bail du 3.pdf”: this PDF is damaged.");
  assert.equal(en("Chaque lundi, jeudi à 08:00"), "Every Monday, Thursday at 08:00");
  assert.equal(en("Créer Rouge"), "Create Rouge");
  assert.equal(en("Une phrase inconnue."), "Une phrase inconnue.");
  assert.equal(inLang("fr", "Introuvable."), "Introuvable.");
  const card = translateApproval({ title: "Envoyer un message", action: "Envoyer le message", details: [["Message", "Paul est parti."], ["Attention", "La clé sera envoyée à cette adresse."]], input: { message: "Paul est parti." } }, en);
  assert.deepEqual(card.details, [["Message", "Paul est parti."], ["Careful", "The key will be sent to this address."]]);
  assert.equal(translateApproval({ tool: "gmail_ab12__send_mail", title: "Gmail : Envoyer un mail" }, en).title, "Gmail: Send an email");
});

test("traductions : chaque erreur du serveur existe en anglais", async () => {
  const known = { ...(await import("@/lib/i18n/en")).default, ...(await import("@/lib/i18n/en-server")).default };
  const root = path.resolve(import.meta.dirname, "..");
  const missing = new Set<string>();
  for (const dir of ["lib/server", "app/api"]) {
    for (const name of fs.readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })) {
      if (!name.endsWith(".ts")) continue;
      const code = fs.readFileSync(path.join(root, dir, name), "utf8");
      // Les phrases écrites d'un bloc : fail("…") et new Error("…").
      for (const [, quoted] of code.matchAll(/(?:\bfail|Error)\(("(?:[^"\\\n]|\\.)*")/g)) {
        const text = JSON.parse(quoted);
        if (/\s/.test(text) && !(text in known)) missing.add(text);
      }
    }
  }
  assert.deepEqual([...missing], []);
});

// Un vrai petit PDF, une phrase par page.
function pdf(pages: string[]) {
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}]>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  pages.forEach((text, i) => {
    const stream = text ? `BT /F1 12 Tf 40 700 Td (${text}) Tj ET` : "";
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`, `<</Length ${stream.length}>>stream\n${stream}\nendstream`);
  });
  let body = "%PDF-1.4\n";
  const at = objects.map((o, i) => {
    const start = body.length;
    body += `${i + 1} 0 obj${o}endobj\n`;
    return start;
  });
  const xref = body.length;
  return Buffer.from(`${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
}

test("documents : pages gardées, cherchées sans accents ni terminaisons, citées", async () => {
  const lou = account("lou");
  const pip = insertAgent(lou, sanitizeConfig({ name: "Pip" }));
  const row = { id: pip, user_id: lou };
  const doc = await addFile(lou, "Bail [final].pdf", pdf(["Le loyer est de 640 euros.", "", "Resiliation : le preavis est de trois mois."]), { agents: [pip] });
  assert.deepEqual([doc.name, doc.pages, doc.paged], ["Bail final.pdf", 3, true]);
  await addFile(lou, "Notes.md", Buffer.from("Le chat mange à 8 h.\nLes factures sont dans le tiroir."), { everyone: true });

  const mine = documentsOf(row, false);
  assert.equal(mine.length, 2);
  const [best] = searchPassages(mine, "Quel préavis pour résilier ?");
  assert.deepEqual([best.document.id, best.page], [doc.id, 3]);
  assert.equal(searchPassages(mine, "facturation")[0].document.name, "Notes.md");
  // Rien qui ressemble à une requête FTS ne passe.
  for (const odd of ['" OR *', "NEAR(a b)", "le la les", "", "c'est -quoi AND"]) assert.ok(Array.isArray(searchPassages(mine, odd)));
  assert.match(documentsPrompt(mine, "quel est le préavis de résiliation ?", true), /\[Bail final\.pdf, p\. 3\] Resiliation/);
  assert.equal(documentsPrompt([], "x", true), "");

  const said = "Trois mois (bail final.pdf, page 3), 640 € [Bail final.pdf, p. 1 ; Notes.md]. Pas [Notes, p. 1] ni [Bail final.pdf, p. 9].";
  const sources = citedSources(said, mine);
  assert.deepEqual(sources.map((s) => [s.name, s.page]), [["Bail final.pdf", 3], ["Bail final.pdf", 1], ["Notes.md", 1]]);
  assert.equal(linkSources(said, sources), "Trois mois [1](#source-0), 640 € [2](#source-1) [3](#source-2). Pas [Notes, p. 1] ni [Bail final.pdf, p. 9].");
  assert.equal(linkSources("`[Notes.md]` [Notes.md](https://x.fr)", sources), "`[Notes.md]` [Notes.md](https://x.fr)");
});

test("documents : chacun les siens, les invités seulement ce qui leur est ouvert", async () => {
  const [ada, max] = [account("ada"), account("max")];
  const [pip, zed] = [insertAgent(ada, sanitizeConfig({ name: "Pip" })), insertAgent(max, sanitizeConfig({ name: "Zed" }))];
  const row = { id: pip, user_id: ada };
  // Le Pok d'un autre ne s'ajoute pas.
  const doc = saveDocument(ada, { name: "Secret", kind: "note", pages: ["Le code est 4521."] }, { agents: [pip, zed] });
  assert.deepEqual(listDocuments(ada)[0].agents, [pip]);
  assert.equal(documentsOf({ id: zed, user_id: max }, false).length, 0);
  assert.equal(documentsOf(row, true).length, 0);
  db().prepare("INSERT INTO team_members VALUES (?, ?, 0)").run(ada, max);
  assert.ok(!readableDocument(max, doc.id));
  await editDocument(ada, doc.id, { guests: true });
  assert.equal(documentsOf(row, true).length, 1);
  assert.ok(readableDocument(max, doc.id));
  await editDocument(ada, doc.id, { agents: [] });
  assert.equal(documentsOf(row, false).length, 0);
  assert.equal(removeDocument(max, doc.id), false);
  assert.ok(removeDocument(ada, doc.id));
  assert.equal((db().prepare("SELECT COUNT(*) AS n FROM passages WHERE document_id = ?").get(doc.id) as any).n, 0);
});

test("documents : mis à jour, gardés depuis le chat, emportés dans un .pok", async () => {
  const [ines, hugo] = [account("ines"), account("hugo")];
  const pip = insertAgent(ines, sanitizeConfig({ name: "Pip" }));
  const first = await addFile(ines, "plan.txt", Buffer.from("Version une"), { agents: [pip] });
  const second = await addFile(ines, "Plan.txt", Buffer.from([0x56, 0x65, 0x72, 0x73, 0x69, 0x6f, 0x6e, 0x20, 0xe9, 0x74, 0xe9]), {});
  assert.ok(second.updated && second.id === first.id);
  assert.equal(pageText(first.id, 1), "Version été");
  assert.deepEqual(listDocuments(ines)[0].agents, [pip]);
  // Une note du même nom ne remplace pas un fichier.
  assert.equal(saveDocument(ines, { name: "plan.txt", kind: "note", pages: ["autre"] }).name, "plan.txt (2)");

  const original = pdf(["Les volcans", "Les seismes"]);
  const [file] = await saveFiles(ines, pip, [{ name: "cours.pdf", type: "application/pdf", data: original.toString("base64") }]);
  // Le PDF d'origine est gardé octet pour octet : c'est lui qui se télécharge, pas son texte.
  const stored = db().prepare("SELECT mime, data FROM files WHERE id = ?").get(file.id) as any;
  assert.deepEqual([stored.mime, Buffer.from(stored.data).equals(original)], ["application/pdf", true]);
  // Une pièce jointe sans texte lisible (un scan) se garde quand même, pour être téléchargée.
  const scan = Buffer.from("%PDF-1.4 scan");
  await assert.rejects(saveFiles(ines, pip, [{ name: "scan.pdf", data: scan.toString("base64") } as any]));
  const [kept1] = await saveFiles(ines, pip, [{ name: "scan.pdf", data: scan.toString("base64") } as any], { keep: true });
  assert.ok(Buffer.from((db().prepare("SELECT data FROM files WHERE id = ?").get(kept1.id) as any).data).equals(scan));
  const kept = keepFile(ines, file.id, { agents: [pip] });
  assert.deepEqual([kept.pages, pageText(kept.id, 2)], [2, "Les seismes"]);
  assert.throws(() => keepFile(hugo, file.id, {}));

  saveDocument(hugo, { name: "cours.pdf", kind: "file", pages: ["Le cours de Hugo"] });
  const { id } = importPok(hugo, exportPok(ines, pip, true).bytes);
  const moved = db().prepare("SELECT mime, data FROM files WHERE agent_id = ? AND name = 'cours.pdf'").get(id) as any;
  assert.deepEqual([moved.mime, Buffer.from(moved.data).equals(original)], ["application/pdf", true]);
  assert.deepEqual(documentsOf({ id, user_id: hugo }, false).map((d) => d.name).sort(), ["cours.pdf (2)", "plan.txt"]);
  assert.equal(listDocuments(hugo).length, 3);
});

test("documents : PowerPoint diapo par diapo, et des refus clairs", async () => {
  const ben = account("ben");
  const slide = (text: string) => strToU8(`<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`);
  const deck = Buffer.from(zipSync({ "ppt/slides/slide10.xml": slide("Fin"), "ppt/slides/slide2.xml": slide("Milieu &amp; suite"), "ppt/slides/slide1.xml": slide("Début") }));
  const doc = await addFile(ben, "Expose.pptx", deck, {});
  assert.deepEqual([1, 2, 3].map((n) => pageText(doc.id, n)), ["Début", "Milieu & suite", "Fin"]);
  await assert.rejects(addFile(ben, "scan.pdf", pdf(["", ""]), {}), /que des images/);
  await assert.rejects(addFile(ben, "casse.docx", Buffer.from("PK"), {}), /abîmé/);
  await assert.rejects(addFile(ben, "a.exe", Buffer.from([77, 90, 0, 1]), {}), /ne se lit pas/);
  await assert.rejects(addFile(ben, "vide.txt", Buffer.from("  \n "), {}), /aucun texte/);

  const long = Array.from({ length: 400 }, (_, i) => `Phrase ${i} qui compte.`).join(" ");
  assert.equal(split(long, 900).join(""), long);
  assert.ok(split(long, 900).every((p) => p.length <= 900));
  assert.equal(split("x".repeat(2000), 900).length, 3);
});

test("relais : l'ordre des secours, les pannes mises au repos, l'attente en dernier", () => {
  const add = (name: string, backup = false) => insertProvider({ name, baseUrl: "http://x", models: ["m"], defaultModel: "m", backup });
  const [main, second, third, idle] = [add("Un"), add("Deux", true), add("Trois", true), add("Quatre", true)];
  setBackup(idle, false);
  const names = () => {
    const line = relay();
    const out = [line.provider.name];
    while (line.fail(Object.assign(new Error("non"), { status: 400 }))) out.push(line.provider.name);
    return out;
  };
  assert.deepEqual(names(), ["Un", "Deux", "Trois"]);
  moveBackup(third, -1);
  moveBackup(third, -1);
  assert.deepEqual(names(), ["Un", "Trois", "Deux"]);

  // Saturé : on ne le dérange plus, sauf s'il ne reste que lui.
  noteTrouble(main, Object.assign(new Error("429"), { status: 429, retryAfter: 60_000 }));
  const line = relay();
  assert.deepEqual([line.provider.name, line.handover.from, line.handover.why, line.spare], ["Trois", "Un", "limit", true]);
  assert.ok(line.patience);
  for (const status of [401, 500]) assert.ok(line.fail(Object.assign(new Error("non"), { status })));
  assert.equal(line.provider.name, "Un");
  assert.equal(line.patience, undefined);
  for (const id of [main, second, third]) recovered(id);

  // Un secours promu cède sa place à l'ancien principal.
  activate(third);
  assert.deepEqual(backups(), [main, second]);
  assert.equal(listProviders().filter((p: any) => p.active).length, 1);
  assert.deepEqual([{ status: 413 }, { status: 403 }, { status: 402 }, { status: 503 }, { network: true }, { message: "Stream ended" }, { status: 400 }].map(troubleKind), ["size", "key", "credit", "down", "down", "down", "other"]);
  db().exec("DELETE FROM providers");
  assert.equal(relay().provider, undefined);
});

test("abonnement ChatGPT : la conversation traduite vers l'API responses, et la réponse traduite en retour", async (context) => {
  const { toResponses } = await import("@/lib/server/responses");
  const { openStream, readStream, testProvider } = await import("@/lib/server/ai");
  const body = toResponses({
    model: "gpt-x",
    messages: [
      { role: "system", content: "Tu es Pok." },
      { role: "user", content: [{ type: "text", text: "Regarde" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "heure", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "midi" },
    ],
    tools: [{ type: "function", function: { name: "heure", description: "L'heure", parameters: { type: "object", properties: {} } } }],
    stream_options: { include_usage: true },
  });
  assert.equal(body.instructions, "Tu es Pok.");
  assert.deepEqual(body.input, [
    { role: "user", content: [{ type: "input_text", text: "Regarde" }, { type: "input_image", image_url: "data:image/png;base64,AA" }] },
    { type: "function_call", call_id: "c1", name: "heure", arguments: "{}" },
    { type: "function_call_output", call_id: "c1", output: "midi" },
  ]);
  assert.deepEqual(body.tools, [{ type: "function", name: "heure", description: "L'heure", parameters: { type: "object", properties: {} }, strict: false }]);
  assert.equal(body.store, false);
  assert.ok(!("stream_options" in body));

  // Un jeton expiré : il est renouvelé une fois, et le nouveau jeton de renouvellement est gardé.
  const id = insertProvider({ name: "ChatGPT", baseUrl: "https://api.openai.com/v1", kind: "chatgpt", backup: true, models: ["gpt-x"], defaultModel: "gpt-x", apiKey: JSON.stringify({ client: "oaiapp_1", access: "vieux", refresh: "r1", expires: 0 }) });
  const sent: any[] = [];
  const sse = (events: any[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  context.mock.method(globalThis, "fetch", async (url: string, options: any) => {
    sent.push({ url, auth: options.headers?.Authorization, body: options.body });
    if (url.endsWith("/oauth/token")) return Response.json({ access_token: "neuf", refresh_token: "r2", expires_in: 3600 });
    return sse([
      { type: "response.created", response: {} }, // ignoré : le flux ne doit pas s'arrêter là
      { type: "response.reasoning_summary_text.delta", delta: "Je " },
      { type: "response.output_text.delta", delta: "Il est " },
      { type: "response.output_text.delta", delta: "midi." },
      { type: "response.output_item.added", output_index: 2, item: { type: "function_call", id: "fc1", call_id: "c2", name: "heure", arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: "fc1", delta: '{"zone":' },
      { type: "response.function_call_arguments.delta", item_id: "fc1", delta: '"Paris"}' },
      { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } } },
    ]);
  });
  const provider = getProviderRow(id);
  const { response } = await openStream(provider, { model: "gpt-x", messages: [{ role: "user", content: "Quelle heure ?" }], tools: [] });
  const out: any = {};
  const parts: any[] = [];
  for await (const part of readStream(response, out)) parts.push(part);
  assert.equal(parts.filter((p) => p.type === "text").map((p) => p.text).join(""), "Il est midi.");
  assert.equal(parts.find((p) => p.type === "reasoning").text, "Je ");
  assert.deepEqual(out.toolCalls.map((c: any) => [c.id, c.name, c.arguments]), [["c2", "heure", '{"zone":"Paris"}']]);
  assert.deepEqual(out.usage, { input: 10, output: 4, total: 14 });
  assert.equal(sent.filter((s) => s.url.endsWith("/oauth/token")).length, 1);
  assert.match(sent.find((s) => s.url.endsWith("/oauth/token")).body.toString(), /refresh_token=r1/);
  assert.equal(sent.at(-1).url, "https://api.openai.com/v1/responses");
  assert.equal(sent.at(-1).auth, "Bearer neuf");
  assert.equal(JSON.parse(decrypt(getProviderRow(id).api_key)).refresh, "r2");

  // Le test du fournisseur demande une réponse entière : elle est rassemblée.
  assert.ok((await testProvider(getProviderRow(id))) >= 0);
  assert.equal(sent.filter((s) => s.url.endsWith("/oauth/token")).length, 1);

  db().prepare("DELETE FROM providers WHERE id = ?").run(id);
  setBackup(id, false);
});

const getProviderRow = (id: string): any => db().prepare("SELECT * FROM providers WHERE id = ?").get(id);

test("Claude : la conversation traduite vers l'API Messages, la réflexion signée rendue au tour suivant", async (context) => {
  const { toMessages } = await import("@/lib/server/anthropic");
  const { openStream, readStream, testProvider } = await import("@/lib/server/ai");
  const thought = { type: "thinking", thinking: "Je regarde l'heure.", signature: "sig" };
  const body = toMessages({
    model: "claude-opus-5-5",
    messages: [
      { role: "system", content: "Tu es Pok." },
      { role: "user", content: [{ type: "text", text: "Regarde" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] },
      { role: "assistant", content: "Je vérifie.", tool_calls: [{ id: "c1", type: "function", function: { name: "heure", arguments: '{"zone":"Paris"}' }, extra_content: { anthropic: [thought] } }] },
      { role: "tool", tool_call_id: "c1", content: "midi" },
      { role: "user", content: "Et alors ?" },
    ],
    tools: [{ type: "function", function: { name: "heure", description: "L'heure", parameters: { type: "object", properties: {} } } }],
  });
  assert.equal(body.system, "Tu es Pok.");
  assert.deepEqual(body.messages, [
    { role: "user", content: [{ type: "text", text: "Regarde" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } }] },
    { role: "assistant", content: [thought, { type: "text", text: "Je vérifie." }, { type: "tool_use", id: "c1", name: "heure", input: { zone: "Paris" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "midi" }, { type: "text", text: "Et alors ?" }] },
  ]);
  assert.equal(body.tools[0].input_schema.type, "object");
  assert.deepEqual(body.tools.at(-1).cache_control, { type: "ephemeral" });

  const id = insertProvider({ name: "Claude", baseUrl: "https://api.anthropic.com/v1", kind: "anthropic", backup: true, models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5", apiKey: "sk-ant-test" });
  const sent: any[] = [];
  const sse = (events: any[]) => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  context.mock.method(globalThis, "fetch", async (url: any, options: any) => {
    sent.push({ url: String(url), body: JSON.parse(options.body) });
    return sse([
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], usage: { input_tokens: 8, cache_read_input_tokens: 2, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hmm." } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "s1" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Il est midi." } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t1", name: "heure", input: {} } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"zone":' } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"Paris"}' } },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ]);
  });
  const { response } = await openStream(getProviderRow(id), { model: "claude-opus-5-5", messages: [{ role: "user", content: "Quelle heure ?" }], tools: [] });
  const out: any = {};
  const parts: any[] = [];
  for await (const part of readStream(response, out)) parts.push(part);
  assert.equal(parts.filter((p) => p.type === "text").map((p) => p.text).join(""), "Il est midi.");
  assert.equal(parts.find((p) => p.type === "reasoning").text, "Hmm.");
  assert.deepEqual(out.toolCalls.map((c: any) => [c.id, c.name, c.arguments]), [["t1", "heure", '{"zone":"Paris"}']]);
  assert.deepEqual(out.toolCalls[0].extra, { anthropic: [{ type: "thinking", thinking: "Hmm.", signature: "s1" }] });
  assert.deepEqual(out.usage, { input: 10, output: 5, total: 15 });
  assert.match(sent[0].url, /api\.anthropic\.com\/v1\/messages/);
  assert.equal(sent[0].body.stream, true);
  assert.equal(sent[0].body.fallbacks, "default");

  assert.ok((await testProvider(getProviderRow(id))) >= 0);
  db().prepare("DELETE FROM providers WHERE id = ?").run(id);
  setBackup(id, false);
});

test("rien à dire : reconnu sous toutes ses formes, jamais à la place d'un vrai message", () => {
  for (const text of ["", " . ", "RIEN", "**RIEN**", "Rien à signaler.", "**Rien** à signaler", "RIEN. C'est une newsletter.", "Je regarde tes mails.\n\nRIEN", "(action)", "(réponse vide)", "(Réponse vide)", "(Le modèle n'a rien répondu.)", "(The model didn't answer.)", "Nothing to report.", "NOTHING"])
    assert.ok(nothingToSay(text), text);
  for (const text of ["Rien que ce soir, ton train est à 18 h : je m'en occupe ?", "RIEN de neuf, sauf un mail de ta banque.", "Non.", "482913", "Все в порядке", "Il ne reste rien", "Action requise : signe le contrat.", "Fait."]) assert.ok(!nothingToSay(text), text);
  assert.ok(hollow("(action)") && !hollow("RIEN"));
  assert.ok(quiet({ text: "RIEN", tools: [{ name: "mail_search" }], approvals: [] }));
  for (const more of [{ error: "panne" }, { approvals: ["a"] }, { tools: [{ file: {} }] }]) assert.ok(!quiet({ text: "", ...more }));
});

test("initiative : seulement le jour, toutes les 8 h, et rien qui modifie", () => {
  const at = (h: number, d = 15) => new Date(2026, 11, d, h, 0, 0);
  assert.equal(due(undefined, at(10)), false);
  assert.equal(due(at(1).getTime(), at(3)), false);
  assert.equal(due(at(9).getTime(), at(12)), false);
  assert.equal(due(at(9).getTime(), at(17)), true);
  assert.equal(due(at(9, 14).getTime(), at(23)), false);
  const names = toolDefinitions("initiative").map((x) => x.function.name);
  assert.ok(names.length > 3 && !names.includes("create_mission") && !names.includes("computer_tool_save"));
  assert.ok(toolDefinitions("web").map((x) => x.function.name).includes("create_mission"));
});

test("mémoire : un Pok propose de s'améliorer, rien n'est retenu sans accord", async () => {
  const lea = account("lea");
  const pip = insertAgent(lea, sanitizeConfig({ name: "Pip" }));
  const row = db().prepare("SELECT * FROM agents WHERE id = ?").get(pip);
  const tool = POK_TOOLS.suggest_improvement;
  const card = tool.prepare({ habit: "  Préfère des réponses en trois lignes ", why: "Tu me l'as dit deux fois" }, { row });
  assert.equal(card.action, "Mettre à jour");
  assert.deepEqual(card.details[0], ["Désormais", "Préfère des réponses en trois lignes"]);
  // Proposée seulement : la mémoire est encore vide.
  assert.equal((db().prepare("SELECT COUNT(*) AS n FROM memories WHERE agent_id = ?").get(pip) as any).n, 0);
  await tool.execute(card.args, { user: { id: lea }, row });
  assert.equal((db().prepare("SELECT text FROM memories WHERE agent_id = ?").get(pip) as any).text, "Préfère des réponses en trois lignes");
  assert.throws(() => tool.prepare({ habit: "préfère des réponses en trois lignes" }, { row }), /déjà noté/);
  assert.throws(() => tool.prepare({ habit: " " }, { row }));
});

test("slack : mrkdwn, boutons d'accord", () => {
  assert.equal(toMrkdwn("# Titre\n**gras** et *italique* ~~barré~~ [lien](https://a.fr/x?y=1&z=2)\n- un\n- deux & `a<b`"), "*Titre*\n*gras* et _italique_ ~barré~ <https://a.fr/x?y=1&z=2|lien>\n• un\n• deux &amp; `a&lt;b`");
  const card = approvalBlocks((x) => x, { id: "11111111-2222", title: "Envoyer un mail", action: "Envoyer", status: "pending", details: [["À", "a@b.fr"]] });
  assert.equal(card.blocks[1].elements.map((e: any) => e.action_id).join(), "a:y:11111111-2222,a:n:11111111-2222");
  // Une fois décidée : plus de boutons.
  assert.equal(approvalBlocks((x) => x, { id: "11111111-2222", title: "Envoyer un mail", status: "approved", details: [] }).blocks.length, 1);
});

test("pages web : vieux encodages et accents écrits en toutes lettres", () => {
  const old = Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"><p>Été à Nîmes</p>', "latin1");
  assert.match(decodePage(old, "text/html"), /Été à Nîmes/);
  assert.match(decodePage(Buffer.from("Été", "latin1"), "text/plain; charset=ISO-8859-1"), /Été/);
  assert.equal(decodePage(Buffer.from("Été"), "text/html; charset=utf-8"), "Été");
  // Un encodage inconnu : on lit comme avant.
  assert.equal(decodePage(Buffer.from("Été"), "text/html; charset=nawak"), "Été");
  assert.equal(htmlToText("<p>L&rsquo;&Eacute;t&eacute; &agrave; N&icirc;mes&hellip; 12&nbsp;&euro; &laquo;&nbsp;&ccedil;a&nbsp;&raquo; &amp;eacute; &inconnu;</p>").text, "L’Été à Nîmes… 12 € « ça » &eacute; &inconnu;");
});

test("discord : les retours à la ligne et le code arrivent tels quels", () => {
  const message = { content: "<@42> corrige :\n```py\nif x:\n    print(x)\n```\n- un\n- deux, vu avec <@7>", mentions: [{ id: "42", username: "pip" }, { id: "7", username: "sam" }] };
  assert.equal(clean(message, "42"), "corrige :\n```py\nif x:\n    print(x)\n```\n- un\n- deux, vu avec @sam");
});

test("slack : le texte reçu se lit comme il a été tapé", () => {
  assert.equal(plainText("R&amp;D : 3 &lt; 5 &gt; 2 &amp;lt;"), "R&D : 3 < 5 > 2 &lt;");
  assert.equal(plainText("Lis <https://a.fr/x?y=1&amp;z=2> et <https://b.fr|b.fr>, <https://c.fr/p|ce lien>"), "Lis https://a.fr/x?y=1&z=2 et https://b.fr, ce lien (https://c.fr/p)");
  assert.equal(plainText("<mailto:a@b.fr|a@b.fr> dans <#C012AB|general>, <!here>, <@U012AB>"), "a@b.fr dans #general, @here, <@U012AB>");
});

// Un faux Slack : l'API web et le Socket Mode (une poignée de main WebSocket à la main).
async function fakeSlack() {
  const posted: any[] = [];
  const updated: any[] = [];
  const acks: any[] = [];
  const sockets: any[] = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (c) => (raw += c));
    request.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      const method = request.url!.slice(1);
      const reply = (json: any) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(json));
      if (method === "chat.update") updated.push(body);
      if (method === "auth.test") return reply(request.headers.authorization === "Bearer xoxb-good-token-0123456789abcdef" ? { ok: true, user: "pokko" } : { ok: false, error: "invalid_auth" });
      if (method === "apps.connections.open") return reply(request.headers.authorization?.includes("xapp-good") ? { ok: true, url: `ws://127.0.0.1:${(server.address() as any).port}/ws` } : { ok: false, error: "invalid_auth" });
      if (method === "chat.postMessage") posted.push(body);
      reply({ ok: true });
    });
  });
  server.on("upgrade", (request, socket) => {
    const accept = sha1("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.push(socket);
    socket.on("data", (buffer: Buffer) => {
      // Plusieurs trames peuvent arriver d'un coup.
      for (let at = 0; at < buffer.length; ) {
        const length = buffer[at + 1] & 127;
        const mask = buffer.subarray(at + 2, at + 6);
        if ((buffer[at] & 15) === 1) acks.push(JSON.parse(Buffer.from(buffer.subarray(at + 6, at + 6 + length).map((b, i) => b ^ mask[i % 4])).toString()));
        at += 6 + length;
      }
    });
    send(socket, { type: "hello" });
  });
  const send = (socket: any, json: any) => {
    const data = Buffer.from(JSON.stringify(json));
    socket.write(Buffer.concat([Buffer.from([0x81, data.length < 126 ? data.length : 126, ...(data.length < 126 ? [] : [data.length >> 8, data.length & 255])]), data]));
  };
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.POKKO_SLACK_API = `http://127.0.0.1:${(server.address() as any).port}`;
  return { posted, updated, acks, sockets, send, close: () => { for (const s of sockets) s.destroy(); server.close(); delete process.env.POKKO_SLACK_API; } };
}
const until = async (check: () => any, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail("trop long");
};

test("slack : connexion par Socket Mode, messages du propriétaire seulement", async () => {
  const fake = await fakeSlack();
  try {
    await assert.rejects(() => buildChannel("slack", { token: "xoxb-bad-token-0123456789abcdef", appToken: "xapp-good-0123456789abcdef", target: "U01ABCDEF23" }), /refusé/);
    await assert.rejects(() => buildChannel("slack", { token: "xoxb-good-token-0123456789abcdef", appToken: "xapp-bad-0123456789abcdefgh", target: "U01ABCDEF23" }), /Socket Mode/);
    await assert.rejects(() => buildChannel("slack", { token: "xoxb-good-token-0123456789abcdef", appToken: "xapp-good-0123456789abcdef", target: "pas un id" }), /invalide/);
    const channel: any = await buildChannel("slack", { token: "xoxb-good-token-0123456789abcdef", appToken: "xapp-good-0123456789abcdef", target: "U01ABCDEF23" });
    assert.equal(channel.botName, "@pokko");
    assert.ok(channel.token.startsWith("enc1:") && channel.appToken.startsWith("enc1:"));

    const owner = account("slackowner");
    const pip = insertAgent(owner, sanitizeConfig({ name: "Pip" }), { slack: channel });
    startSlack();
    await until(() => (globalThis as any).__pokkoSlack.bots.get(pip)?.status === "online");

    // Un message d'un inconnu est accusé mais ignoré ; celui du propriétaire reçoit une réponse (ici : pas de modèle configuré).
    const message = (user: string, extra: any = {}) => ({ type: "events_api", envelope_id: `e-${user}`, payload: { event: { type: "message", channel_type: "im", channel: "D1", user, text: "salut", ts: String(Date.now() / 1000), ...extra } } });
    fake.send(fake.sockets[0], message("U99STRANGER1"));
    fake.send(fake.sockets[0], message("U01ABCDEF23", { bot_id: "B1" }));
    fake.send(fake.sockets[0], message("U01ABCDEF23"));
    await until(() => fake.posted.length > 0 && fake.acks.length === 3);
    assert.equal(fake.posted.length, 1);
    assert.equal(fake.posted[0].channel, "D1");
    assert.match(fake.posted[0].text, /^⚠️/);

    // Un clic sur « Valider » : seul le propriétaire est écouté, et l'action est faite.
    const row: any = db().prepare("SELECT * FROM agents WHERE id = ?").get(pip);
    const ask = async (habit: string) => {
      const tool = POK_TOOLS.suggest_improvement;
      const prepared = { ...tool.prepare({ habit }, { row }), input: { habit } };
      const id = randomUUID();
      db().prepare("INSERT INTO approvals VALUES (?, ?, ?, 'suggest_improvement', ?, 'pending', NULL, ?)").run(id, owner, pip, JSON.stringify(prepared), Date.now());
      return id;
    };
    const click = (id: string, user: string, answer = "y") => ({ type: "interactive", envelope_id: `c-${user}-${answer}-${id}`, payload: { type: "block_actions", actions: [{ action_id: `a:${answer}:${id}` }], user: { id: user }, channel: { id: "D1" }, message: { ts: "1.1" } } });
    const status = (id: string) => (db().prepare("SELECT status FROM approvals WHERE id = ?").get(id) as any).status;
    const first = await ask("Réponds en trois lignes");
    fake.send(fake.sockets[0], click(first, "U99STRANGER1"));
    await until(() => fake.acks.length >= 4);
    assert.equal(status(first), "pending");
    assert.equal(fake.updated.length, 0);
    fake.send(fake.sockets[0], click(first, "U01ABCDEF23"));
    await until(() => fake.updated.length === 1);
    assert.equal(status(first), "approved");
    assert.equal((db().prepare("SELECT text FROM memories WHERE agent_id = ?").get(pip) as any).text, "Réponds en trois lignes");
    assert.equal(fake.updated[0].ts, "1.1");
    assert.equal(fake.updated[0].blocks.length, 1);
    const second = await ask("Tutoie-moi toujours");
    fake.send(fake.sockets[0], click(second, "U01ABCDEF23", "n"));
    await until(() => fake.updated.length === 2);
    assert.equal(status(second), "rejected");

    // Un message envoyé par un Pok part vers le propriétaire.
    await sendMessage("slack", channel, "Coucou **toi**");
    assert.deepEqual(fake.posted.at(-1), { channel: "U01ABCDEF23", text: "Coucou *toi*", unfurl_links: false });
  } finally {
    stopSlack();
    fake.close();
  }
});

test("teams : appels signés par Microsoft, propriétaire seulement", async () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "k1" };
  const appId = "11111111-2222-3333-4444-555555555555";
  const owner = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const posts: any[] = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (c) => (raw += c));
    request.on("end", () => {
      const reply = (json: any) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(json));
      if (request.url === "/keys") return reply({ keys: [jwk] });
      if (request.url!.endsWith("/oauth2/v2.0/token")) return reply(raw.includes("client_secret=good-secret-123") ? { access_token: "T", expires_in: 3600 } : { error: "invalid_client" });
      posts.push({ url: request.url, auth: request.headers.authorization, body: JSON.parse(raw || "{}") });
      reply({ id: "a1" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const serviceUrl = `${base}/emea/`;
  process.env.POKKO_TEAMS_KEYS = `${base}/keys`;
  process.env.POKKO_TEAMS_LOGIN = base;
  const token = (claims: any, key = pair.privateKey) => {
    const part = (x: any) => Buffer.from(JSON.stringify(x)).toString("base64url");
    const data = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: "https://api.botframework.com", aud: appId, exp: Date.now() / 1000 + 600, serviceurl: serviceUrl, ...claims })}`;
    return `Bearer ${data}.${rsaSign("RSA-SHA256", Buffer.from(data), key).toString("base64url")}`;
  };
  try {
    // La signature, l'application, l'adresse de réponse et la date sont vérifiées.
    assert.equal((await checkCall(token({}), appId, serviceUrl)).aud, appId);
    await assert.rejects(() => checkCall(token({ aud: "autre" }), appId, serviceUrl), /autre application/);
    await assert.rejects(() => checkCall(token({}), appId, "https://pirate.example.test/"), /Adresse/);
    await assert.rejects(() => checkCall(token({ exp: 1 }), appId, serviceUrl), /expiré/);
    await assert.rejects(() => checkCall(token({}, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey), appId, serviceUrl), /Signature/);
    await assert.rejects(() => checkCall(null, appId, serviceUrl), /absent/);

    await assert.rejects(() => buildChannel("teams", { token: "bad-secret-12345", appId, tenant: appId, target: owner }), /refusé/);
    const channel: any = await buildChannel("teams", { token: "good-secret-123", appId, tenant: appId, target: owner });
    assert.ok(channel.token.startsWith("enc1:") && channel.appId === appId);
    const user = account("teamsowner");
    const pip = insertAgent(user, sanitizeConfig({ name: "Pip" }), { teams: channel });
    const activity = (from: string, extra: any = {}) => ({ type: "message", text: "salut", serviceUrl, from: { aadObjectId: from }, conversation: { id: "conv-1", conversationType: "personal" }, ...extra });

    assert.equal((await receive(pip, null, activity(owner))).status, 401);
    // Sans ref, pas encore de réponse possible : on l'apprend au premier message du propriétaire.
    await assert.rejects(() => sendMessage("teams", channel, "bonjour"), /écris d'abord/);
    assert.equal((await receive(pip, token({}), activity("zzzzzzzz-bbbb-cccc-dddd-eeeeeeeeeeee"))).status, 200);
    await until(() => posts.length === 1);
    assert.match(posts[0].body.text, /Je ne parle qu’à mon propriétaire.*zzzzzzzz/);
    assert.equal(posts[0].auth, "Bearer T");
    assert.equal(posts[0].url, "/emea/v3/conversations/conv-1/activities");

    // Dans un canal, il ignore même son propriétaire : la prochaine réponse part dans la conversation privée.
    assert.equal((await receive(pip, token({}), activity(owner, { conversation: { id: "canal", conversationType: "channel" } }))).status, 200);
    // Le propriétaire : réponse (ici : pas de modèle configuré), et l'endroit où répondre est retenu.
    assert.equal((await receive(pip, token({}), activity(owner.toUpperCase()))).status, 200);
    await until(() => posts.length > 1);
    assert.equal(posts[1].url, posts[0].url);
    assert.match(posts[1].body.text, /^⚠️/);
    const kept = JSON.parse((db().prepare("SELECT teams FROM agents WHERE id = ?").get(pip) as any).teams);
    assert.deepEqual(kept.ref, { serviceUrl, conversation: "conv-1" });
    await sendMessage("teams", kept, "Coucou **toi**");
    assert.equal(posts.at(-1).body.text, "Coucou **toi**");
    const card = approvalCard((x) => x, { id: "11111111-2222", title: "Envoyer", action: "Envoyer", status: "pending", details: [["À", "a@b.fr"]] });
    assert.equal(card.content.actions.length, 2);
  } finally {
    server.close();
    delete process.env.POKKO_TEAMS_KEYS;
    delete process.env.POKKO_TEAMS_LOGIN;
  }
});

test("enseigner une tâche : l'utilisateur fait, l'outil est créé et rejouable", async () => {
  const user = account("teacher");
  const nest = createDevice(user, "Mon PC", "linux");
  // Pokko Nest se déclare : en ligne, avec le navigateur.
  void poll(nest.id, { mode: "ask", web: true, hello: true }, new AbortController().signal);
  const jobs: any[] = [];
  const answer = (job: any, result: any) => {
    jobs.push(job);
    nestAnswers(nest.id, job.id, result);
  };
  const waitJob = async () => {
    const job: any = await poll(nest.id, { mode: "ask", web: true }, AbortSignal.timeout(2000));
    return job;
  };
  const starting = startTeaching(user, "wikipedia.org/wiki/Pizza");
  let job = await waitJob();
  assert.deepEqual([job.kind, job.args.url, job.approved], ["web_record_start", "https://wikipedia.org/wiki/Pizza", true]);
  answer(job, { output: "Enregistrement en cours." });
  await starting;

  const stopping = stopTeaching(user);
  job = await waitJob();
  assert.equal(job.kind, "web_record_stop");
  // L'ouverture arrive en dernier, les saisies sont doublées : tout est remis d'équerre.
  answer(job, {
    steps: [
      { action: "type", kind: "champ", name: "Rechercher", nth: 0, text: "pizz", submit: false },
      { action: "type", kind: "champ", name: "Rechercher", nth: 0, text: "pizza", submit: true },
      { action: "note", text: "Un mot de passe n'est jamais enregistré." },
      { action: "click", kind: "lien", name: "Histoire", nth: 0 },
      { action: "open", url: "https://wikipedia.org/wiki/Pizza" },
    ],
  });
  const draft: any = await stopping;
  assert.deepEqual(draft.steps.map((s: any) => s.action), ["open", "type", "click"]);
  assert.equal(draft.steps[1].text, "pizza");
  assert.equal(draft.steps[1].submit, true);
  assert.deepEqual(draft.values, [{ step: 1, name: "Rechercher", value: "pizza" }]);
  assert.equal(draft.notes.length, 1);
  await assert.rejects(() => stopTeaching(user), /Aucun enregistrement/);

  // Une valeur qui n'est dans aucune étape ne peut pas être un paramètre ; une adresse piégée est refusée.
  assert.throws(() => finishTeaching(user, { name: "Chercher", parameters: [{ name: "sujet", value: "pâtes" }], steps: draft.steps }), /n'apparaît dans aucune étape/);
  assert.throws(() => finishTeaching(user, { name: "x", steps: [{ action: "open", url: "javascript:alert(1)" }] }), /http/);
  assert.throws(() => finishTeaching(user, { name: "x", steps: [{ action: "open", url: "https://a.fr" }] }), /Rien/);

  finishTeaching(user, { name: "Chercher sur Wikipédia", description: "Cherche un sujet", parameters: [{ name: "sujet", description: "Ce qu'on cherche", value: "pizza" }], steps: draft.steps });
  const [recipe] = listRecipes(user);
  assert.deepEqual([recipe.name, recipe.params], ["Chercher sur Wikipédia", ["sujet"]]);
  assert.match(recipe.steps[1], /\{\{sujet\}\}/);
  // Les Poks de cet utilisateur qui ont un navigateur le retrouvent comme outil.
  const tools = recipeTools(user, { computerId: "" });
  assert.ok("outil_chercher_sur_wikipedia" in tools);
  assert.equal(jobs.length, 2);
});

test("une transcription VTT ou SRT devient un dialogue lisible", () => {
  const vtt = "WEBVTT\n\nNOTE un commentaire\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Alice>Bonjour à tous.</v>\n\n2\n00:00:03.500 --> 00:00:05.000\n<v Alice>On commence.</v>\n\n3\n00:01:05.000 --> 00:01:07.000\n<v Bob>D'accord, je m'en charge.</v>\n";
  assert.equal(transcriptText(vtt), "[00:00:01] Alice : Bonjour à tous. On commence.\n[00:01:05] Bob : D'accord, je m'en charge.");
  const srt = "1\r\n00:00:01,000 --> 00:00:02,000\r\nClaire: Salut\r\n\r\n2\r\n01:02:03,000 --> 01:02:04,000\r\nSans nom ici\r\n";
  assert.equal(transcriptText(srt), "[00:00:01] Claire : Salut\n[01:02:03] Sans nom ici");
  assert.equal(transcriptText("pas une transcription"), "");
});

test("tableaux : nombres à la française, tri, recherche, export", () => {
  assert.equal(numberOf("1 234,5 €"), 1234.5);
  assert.equal(numberOf("+2,1 %"), 2.1);
  assert.equal(numberOf("−3"), -3);
  assert.equal(numberOf("12 mai"), null);
  const columns = ["Ville", "Habitants", "Évolution"];
  const rows: any[][] = [["Lyon", "522 250", "+1,2 %"], ["Marseille", "873 076", "−0,6 %"], ["Nîmes", null, "+0,1 %"], ["Paris", "2 133 111", "−1 %"]];
  assert.deepEqual(numericColumns(columns, rows), [false, true, true]);
  // Par valeur, pas par texte : 873 076 avant 2 133 111 ; la case vide reste en bas dans les deux sens.
  assert.deepEqual(sortRows(rows, 1, true, false).map((r) => r[0]), ["Lyon", "Marseille", "Paris", "Nîmes"]);
  assert.deepEqual(sortRows(rows, 1, true, true).map((r) => r[0]), ["Paris", "Marseille", "Lyon", "Nîmes"]);
  assert.deepEqual(filterRows(rows, "nimes").map((r) => r[0]), ["Nîmes"]);
  assert.deepEqual(filterRows(rows, "lyon 522").map((r) => r[0]), ["Lyon"]);
  assert.equal(filterRows(rows, "  ").length, 4);
  assert.equal(toCsv(["A", "B"], [["x;y", 'dit "oui"'], [1, null]], ";"), 'A;B\r\n"x;y";"dit ""oui"""\r\n1;');
});

test("graphiques, chiffres clés et tableaux : ce que le Pok envoie est vérifié", async () => {
  const run = (tool: string, args: any) => HANDY_TOOLS[tool].run(args, {});
  const chart = (type: string, values: number[], labels = ["a", "b", "c"]) => run("show_chart", { title: "T", type, labels, series: [{ name: "S", values }] });
  assert.equal((await chart("pie", [1, 2, 3])).view.chart.type, "pie");
  assert.equal((await chart("area", [1, 2, 3])).view.chart.type, "area");
  assert.equal((await chart("autre", [1, 2, 3])).view.chart.type, "bars");
  await assert.rejects(chart("pie", [1, -2, 3]), /positives/);
  await assert.rejects(chart("area", [1, -2, 3]), /positives/);
  await assert.rejects(chart("pie", [1, 2, 3, 4, 5, 6, 7], "abcdefg".split("")), /6 parts/);
  await assert.rejects(run("show_chart", { title: "T", type: "pie", labels: ["a", "b"], series: [{ name: "1", values: [1, 2] }, { name: "2", values: [1, 2] }] }), /une seule série/);

  const kpi = (await run("show_kpi", { items: [{ label: "Dépenses", value: "1 240 €", delta: "-4.5", good: "down", trend: [3, 2, "x", 1] }, { label: "", value: "x" }, { label: "Sans delta", value: "7" }] })).view.kpis;
  assert.deepEqual(kpi, [{ label: "Dépenses", value: "1 240 €", delta: -4.5, good: "down", trend: [3, 2, 1] }, { label: "Sans delta", value: "7" }]);
  await assert.rejects(run("show_kpi", { items: [] }), /au moins un chiffre/);

  const table = (await run("show_table", { title: "Villes", columns: ["Ville", "Habitants"], rows: [["Lyon", 522250], ["Nîmes"], "pas une ligne", ["Paris", Infinity, "en trop"]] })).view.table;
  assert.deepEqual(table.rows, [["Lyon", 522250], ["Nîmes", null], [null, null], ["Paris", null]]);
  assert.equal((await run("show_table", { title: "Gros", columns: ["n"], rows: Array.from({ length: 900 }, (_, i) => [i]) })).view.table.rows.length, 500);
  await assert.rejects(run("show_table", { title: "Vide", columns: [], rows: [[1]] }), /une colonne/);
  await assert.rejects(run("show_table", { title: "Vide", columns: ["a"], rows: [] }), /une ligne/);
});

test("fenêtre de contexte : les noms de chaque fournisseur, et ce qu'on tape", () => {
  assert.equal(contextSize({ id: "a", context_length: 131072 }), 131072);
  assert.equal(contextSize({ id: "a", context_window: 8192 }), 8192);
  assert.equal(contextSize({ id: "a", max_model_len: "32768" }), 32768);
  assert.equal(contextSize({ id: "a", top_provider: { context_length: 200000 } }), 200000);
  assert.equal(contextSize({ id: "a" }), null);
  assert.equal(contextSize({ id: "a", context_length: 12 }), null);
  assert.equal(parseWindow("128k"), 128000);
  assert.equal(parseWindow("1,5 M"), 1500000);
  assert.equal(parseWindow("131072"), 131072);
  assert.equal(parseWindow("beaucoup"), null);
  // Une requête ne doit pas remplir toute la fenêtre : il faut de quoi répondre.
  const small = { id: "q", contexts: JSON.stringify({ m: 8192 }) };
  assert.equal(requestBudget(small, "m"), Math.floor(8192 * 0.85) - 1500);
  assert.equal(requestBudget({ id: "q2", contexts: "{}" }, "m"), undefined);
});

test("résumé : les échanges trop anciens sont résumés, le reste reste tel quel", async () => {
  const user = account("resume");
  const pok = insertAgent(user, sanitizeConfig({ name: "Rémi", type: "assistant" }));
  const asked: string[] = [];
  const ask = async (_: string, text: string) => (asked.push(text), `Résumé n°${asked.length}`);
  const talk = (n: number) => { for (let i = 0; i < n; i++) { say(user, pok, "message", { from: "user", text: `question ${asked.length}-${i}` }); say(user, pok, "reply", { from: "agent", text: `réponse ${asked.length}-${i}` }); } };
  // Douze messages ou moins : rien à résumer.
  talk(6);
  assert.equal(await compact(user, pok, ask), false);
  assert.equal(summaryFor(user, pok), "");
  // Au-delà : tout sauf les huit derniers part dans le résumé.
  talk(1);
  assert.equal(await compact(user, pok, ask), true);
  assert.equal(summaryFor(user, pok), "Résumé n°1");
  assert.match(asked[0], /\(aucun\)/);
  assert.match(asked[0], /Utilisateur : question 0-0/);
  assert.doesNotMatch(asked[0], /question 0-6/);
  // Plus tard, le résumé précédent est repris et complété.
  assert.equal(await compact(user, pok, ask), false);
  talk(3);
  assert.equal(await compact(user, pok, ask), true);
  assert.match(asked[1], /Résumé actuel :\nRésumé n°1/);
  assert.equal(summaryFor(user, pok), "Résumé n°2");
  // Une panne du modèle ne casse rien : l'ancien résumé reste.
  talk(5);
  assert.equal(await compact(user, pok, async () => { throw new Error("saturé"); }), false);
  assert.equal(summaryFor(user, pok), "Résumé n°2");
  // Un nouveau sujet, ou un effacement : le résumé ne suit plus.
  startTopic(user, pok);
  assert.equal(summaryFor(user, pok), "");
  forgetSummary(user, pok);
});

test("voix : la dictée part au service cloud, le mot de réveil reste chez soi", async () => {
  const http = await import("node:http");
  const seen: { where: string; model?: string; quick?: boolean; auth?: string }[] = [];
  const serve = (where: string, models: string[]) =>
    http.createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const c of request) chunks.push(c);
      const body = Buffer.concat(chunks).toString("latin1");
      if (request.url === "/voices") return response.setHeader("content-type", "application/json").end(JSON.stringify({ voices: [] }));
      if (request.url === "/models") return request.headers.authorization === "Bearer mauvaise" ? response.writeHead(401).end() : response.setHeader("content-type", "application/json").end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      seen.push({ where, model: body.match(/name="model"\r\n\r\n([^\r]+)/)?.[1], quick: /name="quick"/.test(body), auth: request.headers.authorization });
      response.setHeader("content-type", "application/json").end(JSON.stringify({ text: ` dit par ${where} ` }));
    });
  const local = serve("chirp", []);
  const cloud = serve("groq", ["whisper-large-v3-turbo"]);
  await Promise.all([local, cloud].map((s) => new Promise<void>((done) => s.listen(0, "127.0.0.1", done))));
  const url = (s: any) => `http://127.0.0.1:${s.address().port}`;
  try {
    // Seul le cloud : on dicte, mais le mot de réveil n'a nulle part où aller.
    await assert.rejects(saveStt({ url: url(cloud), model: "whisper-large-v3-turbo", token: "mauvaise" }), /refuse la clé/);
    await assert.rejects(saveStt({ url: url(cloud), model: "inconnu", token: "bonne" }), /n'existe pas chez/);
    await assert.rejects(saveStt({ url: url(cloud), model: "", token: "bonne" }), /modèle de transcription/);
    await saveStt({ url: url(cloud), model: "whisper-large-v3-turbo", token: "bonne" });
    assert.equal(await listen(new ArrayBuffer(8), "audio/webm"), "dit par groq");
    assert.deepEqual(seen.at(-1), { where: "groq", model: "whisper-large-v3-turbo", quick: false, auth: "Bearer bonne" });
    await assert.rejects(listen(new ArrayBuffer(8), "audio/webm", { quick: true }), /Aucun serveur de voix/);
    // Les deux : la dictée va au cloud, le mot de réveil au serveur local.
    await saveVoice({ url: url(local) });
    assert.equal(await listen(new ArrayBuffer(8), "audio/webm"), "dit par groq");
    assert.equal(await listen(new ArrayBuffer(8), "audio/webm", { quick: true }), "dit par chirp");
    assert.deepEqual(seen.at(-1), { where: "chirp", model: "whisper-1", quick: true, auth: undefined });
    // Le cloud retiré : tout revient au serveur local.
    removeStt();
    assert.equal(await listen(new ArrayBuffer(8), "audio/webm"), "dit par chirp");
  } finally {
    removeStt();
    removeVoice();
    local.close();
    cloud.close();
  }
});

test("connexion guidée : le code à valider sur le téléphone, et quand on est connecté", async () => {
  const { shownCode, signedIn } = await import("@/lib/server/signin");
  assert.equal(shownCode("Approuver la demande de connexion\nOuvrez Authenticator et entrez le nombre affiché pour vous connecter.\n42\nJe ne peux pas utiliser mon application"), "42");
  assert.equal(shownCode("Check your phone\nTap 87 on your phone to verify it's you"), "87");
  assert.equal(shownCode("Boîte de réception\n12\nMessages non lus"), "");
  // Une vraie boîte : un compteur de non-lus, un mail qui parle de « code », et beaucoup de texte.
  assert.equal(shownCode(`Courrier\nBoîte de réception\n12\n${"Newsletter de la semaine, rien à signaler. ".repeat(40)}\nT3 Code : votre code de connexion`), "");
  const login = { url: "https://login.microsoftonline.com/common/oauth2/authorize", text: "Se connecter", elements: ["[1] champ « Entrez votre e-mail »"], login: true };
  assert.equal(signedIn(login, "https://outlook.office.com/mail/"), false);
  const stay = { url: "https://login.microsoftonline.com/kmsi", text: "Rester connecté ?", elements: ["[1] bouton « Oui »"] };
  assert.equal(signedIn(stay, "https://outlook.office.com/mail/"), false);
  const inbox = { url: "https://outlook.office.com/mail/", text: "Boîte de réception", elements: ["[1] bouton « Nouveau courrier »"] };
  assert.equal(signedIn(inbox, "https://outlook.office.com/mail/"), true);
});

test("mail : le code ou le lien de connexion reçu par mail", async () => {
  const { extractCode } = await import("@/lib/server/mailbox");
  assert.equal(extractCode("Votre code de vérification", "Bonjour,\nVotre code est 482 913.\nIl expire dans 10 minutes.").code, "482913");
  assert.equal(extractCode("Your Microsoft account security code", "Security code: 7731").code, "7731");
  assert.equal(extractCode("Sign in to Example", "Use this code to sign in:\n\nAB3-9KQ\n\nThanks").code, "AB3-9KQ");
  assert.equal(extractCode("Facture n° 2026", "Montant : 12345 euros").code, "");
  const mail = extractCode("Connexion", "Cliquez ici : https://example.com/auth/magic?token=abc pour vous connecter. https://example.com/aide");
  assert.equal(mail.link, "https://example.com/auth/magic?token=abc");
});

test("connexion : un mot de passe donné n'est tapé que chez le fournisseur ou le domaine de l'adresse", async () => {
  const { trustedLogin } = await import("@/lib/server/signin");
  assert.equal(trustedLogin("login.microsoftonline.com", "jo@school.eu"), true);
  assert.equal(trustedLogin("accounts.google.com", "jo@gmail.com"), true);
  assert.equal(trustedLogin("adfs.school.eu", "jo@school.eu"), true);
  assert.equal(trustedLogin("login.evil.com", "jo@school.eu"), false);
  assert.equal(trustedLogin("school.eu.evil.com", "jo@school.eu"), false);
});

test("Pokko Nest : les outils du terrier seulement s'il les annonce, et c'est lui qui décide s'il faut demander", async () => {
  const { extraTools } = await import("@/lib/server/extra-tools");
  const { computerPrompt } = await import("@/lib/server/computer");
  const user = account("nester");
  const nest = createDevice(user, "Mon PC", "linux");
  const agent = insertAgent(user, sanitizeConfig({ name: "Pip", computer: true }));
  const config = { ...JSON.parse(db().prepare("SELECT config FROM agents WHERE id = ?").get(agent).config), computer: true, computerId: nest.id };
  const row = { id: agent, config: JSON.stringify(config) };
  const context = { user: { id: user }, row, config };
  const FEATURES = ["file_get", "file_put", "web_fill", "web_upload", "screen_read", "click_text", "app"];
  const hello = (state: any) => poll(nest.id, { mode: "ask", hello: true, ...state }, new AbortController().signal);
  const names = () => Object.keys(extraTools(user, row));

  // Un vieux Nest n'annonce rien : pas ces outils, et le Pok sait pourquoi.
  await hello({ web: true, control: true });
  assert.ok(!names().includes("computer_screen_read") && !names().includes("computer_app") && !names().includes("computer_web_fill"));
  assert.ok(names().includes("computer_web_find"));
  assert.match(computerPrompt(user, config), /ancienne version/);
  const { SCREEN_TOOLS, WEB_PLUS_TOOLS } = await import("@/lib/server/desk-tools");
  await assert.rejects(() => SCREEN_TOOLS.computer_app.run({ action: "list", computer: "Mon PC" }, context), /trop ancien/);

  // Un Nest à jour, souris et clavier éteints : ses fichiers et ses applications, pas son écran.
  await hello({ web: true, control: false, features: FEATURES });
  assert.ok(names().includes("computer_app") && names().includes("computer_file_get") && names().includes("computer_web_fill") && names().includes("computer_web_upload"));
  assert.ok(!names().includes("computer_screen_read") && !names().includes("computer_click_text"));
  await assert.rejects(() => SCREEN_TOOLS.computer_screen_read.run({ computer: "Mon PC" }, context), /Souris et clavier/);
  assert.doesNotMatch(computerPrompt(user, config), /ancienne version/);
  assert.match(computerPrompt(user, config), /computer_app/);

  // Souris et clavier allumés : l'écran en texte aussi.
  await hello({ web: true, control: true, features: FEATURES });
  assert.ok(names().includes("computer_screen_read") && names().includes("computer_click_text"));
  assert.match(computerPrompt(user, config), /computer_screen_read/);

  // Le PC répond à chaque travail ; on note ce qu'il a reçu.
  const jobs: any[] = [];
  const serve = async (answer: (job: any) => any) => {
    const job: any = await poll(nest.id, { mode: "ask", web: true, control: true, features: FEATURES }, AbortSignal.timeout(3000));
    jobs.push(job);
    nestAnswers(nest.id, job.id, answer(job));
  };

  // En mode Demander, le PC dit « ask » : la validation est demandée, et le travail part ensuite validé.
  let served = serve(() => ({ verdict: "ask" }));
  assert.equal(await SCREEN_TOOLS.computer_app.approval({ action: "open", name: "firefox" }, context), true);
  await served;
  assert.deepEqual([jobs[0].kind, jobs[0].check, jobs[0].args], ["app", true, { action: "open", name: "firefox" }]);
  const card = await SCREEN_TOOLS.computer_app.prepare({ action: "open", name: "firefox" }, context);
  assert.equal(card.args.computer, nest.id);
  served = serve(() => ({ output: "Firefox est ouvert.", windows: [] }));
  const done = await SCREEN_TOOLS.computer_app.execute(card.args, context);
  await served;
  assert.equal(done.text, "Firefox est ouvert.");
  assert.equal(jobs[1].approved, true);

  // Sans validation, rien n'est forcé : c'est le PC qui juge (un terrier, lui, agit toujours).
  served = serve(() => ({ lines: ["« Suivant » (10, 20)"], windows: [] }));
  const read = await SCREEN_TOOLS.computer_screen_read.run({}, context);
  await served;
  assert.equal(jobs[2].approved, false);
  assert.deepEqual(read.data.lines, ["« Suivant » (10, 20)"]);

  // Un formulaire : un seul travail pour le PC, avec la page et les champs acceptés.
  served = serve(() => ({ verdict: "ask", page: "https://example.org/form", element: "Ville" }));
  const fill = { fields: { Ville: "Lyon" } } as any;
  assert.equal(await WEB_PLUS_TOOLS.computer_web_fill.approval(fill, context), true);
  await served;
  assert.deepEqual([fill.page, fill.element], ["https://example.org/form", "Ville"]);
  served = serve(() => ({ url: "https://example.org/form", title: "Form", text: "", elements: [], filled: ["Ville → « Ville »"], missing: [] }));
  const filled = await WEB_PLUS_TOOLS.computer_web_fill.execute((await WEB_PLUS_TOOLS.computer_web_fill.prepare(fill, context)).args, context);
  await served;
  assert.deepEqual([jobs[4].kind, jobs[4].approved, jobs[4].args.page, jobs[4].args.fields], ["web_fill", true, "https://example.org/form", { Ville: "Lyon" }]);
  assert.deepEqual(filled.data.filled, ["Ville → « Ville »"]);

  // Un fichier à joindre : le chemin du PC tel quel, pas celui d'un terrier.
  served = serve(() => ({ verdict: "allow" }));
  assert.equal(await WEB_PLUS_TOOLS.computer_web_upload.approval({ ref: 3, path: "~/Documents/cv.pdf" }, context), false);
  await served;
  assert.equal(jobs[5].args.path, "~/Documents/cv.pdf");
});

test("PDF des Poks : montants lus comme on les écrit, totaux calculés par l'outil", () => {
  assert.deepEqual(["12,50", "1 200,00 €", "1.200", "12.5", 7, "abc", ""].map(readAmount), [12.5, 1200, 1200, 12.5, 7, null, null]);
  assert.deepEqual(totals([{ label: "a", price: 0.1, quantity: 3 }, { label: "b", price: 0.2 }], 20), { lines: [0.3, 0.2], subtotal: 0.5, tax: 0.1, total: 0.6 });
  assert.equal(pdfName("", "Facture EDF — novembre 2026"), "Facture-EDF-novembre-2026.pdf");
  assert.equal(pdfName("../../dupont.PDF", "x"), "dupont.pdf");
  // Le jaune du Pok est assombri pour se lire sur du blanc ; un bleu foncé reste tel quel.
  assert.notDeepEqual(inkOf("#EAB308"), [0xea / 255, 0xb3 / 255, 0x08 / 255]);
  assert.deepEqual(inkOf("#1E3A8A"), [0x1e / 255, 0x3a / 255, 0x8a / 255]);

  assert.equal(readPdfArgs({ kind: "Récapitulatif", title: "EDF", summary: "ok" }).kind, "recapitulatif");
  assert.throws(() => readPdfArgs({ kind: "lettre", title: "x", summary: "y" }), /kind doit être/);
  assert.throws(() => readPdfArgs({ kind: "facture", title: "x" }), /Rien à mettre/);
  assert.throws(() => readPdfArgs({ kind: "facture", title: "x", items: [{ label: "Site", price: "beaucoup" }] }), /Ligne 1 \(« Site »\) : price/);
  assert.throws(() => readPdfArgs({ kind: "facture", title: "x", items: [{ label: "Site", price: 1 }], tax_rate: 120 }), /tax_rate/);
  assert.throws(() => readPdfArgs({ kind: "facture", title: "x", items: [{ label: "Site", price: 1 }], currency: "francs" }), /currency/);
  assert.equal(readPdfArgs({ kind: "devis", title: "x", summary: "y", currency: "euros" }).currency, "EUR");
});

test("PDF des Poks : un vrai PDF à ses couleurs, signé de son nom, relisible et téléchargeable", async () => {
  const lena = account("lena");
  const pip = insertAgent(lena, sanitizeConfig({ name: "Pip", color: "#8B5CF6" }));
  const row = db().prepare("SELECT * FROM agents WHERE id = ?").get(pip);
  const user = db().prepare("SELECT * FROM users WHERE id = ?").get(lena);
  const many = Array.from({ length: 60 }, (_, i) => ({ label: `Ligne ${i + 1} — prestation détaillée`, price: "10,50", quantity: 2 }));
  const result = await PDF_TOOLS.create_pdf.run({ kind: "facture", title: "Site vitrine", number: "F-1", items: many, tax_rate: 20, to: "Boulangerie Dupont\n69002 Lyon", notes: "IBAN FR76 3000 6000 0112 3456 7890 189" }, { user, row });
  assert.equal(result.data.status, "created");
  assert.equal(result.data.file, "Site-vitrine.pdf");
  assert.equal(result.data.total, "1 512,00 €");
  assert.ok(result.data.pages > 1, "60 lignes tiennent sur plusieurs pages");

  const file = db().prepare("SELECT * FROM files WHERE id = ?").get(result.view.file.id) as any;
  assert.equal(file.mime, "application/pdf");
  const bytes = Buffer.from(file.data);
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  // Le PDF se relit : le nom du Pok, le client, le total et le numéro de page y sont.
  const { pages } = await readPages(file.name, bytes);
  assert.equal(pages.length, result.data.pages);
  assert.match(pages[0], /Pip/);
  assert.match(pages[0], /Boulangerie Dupont/);
  assert.match(pages.at(-1), /Préparé par Pip pour lena/);
  assert.match(pages.at(-1), new RegExp(`Page ${pages.length} / ${pages.length}`));
  assert.match(file.text, /Sous-total : 1 260,00 €\nTVA 20 % : 252,00 €\nTotal : 1 512,00 €/);
});

test("les mails se rangent sans IA : code, facture, newsletter, à traiter", async () => {
  const { sortMail, sender, mailView } = await import("@/lib/server/result-views");
  assert.deepEqual(sortMail({ from: "GitHub <noreply@github.com>", subject: "Your verification code", preview: "Verification code: 482 913" }), { group: "codes", code: "482913" });
  assert.deepEqual(sortMail({ from: "Free <factures@free.fr>", subject: "Votre facture de décembre", preview: "Montant : 9,99 € prélevé le 22/12" }), { group: "bills", amount: "9,99 €" });
  assert.equal(sortMail({ from: "Shop <news@shop.fr>", subject: "Soldes", preview: "-50 % sur tout" }).group, "news");
  assert.equal(sortMail({ from: "Shop <a@shop.fr>", subject: "Soldes", bulk: true }).group, "news");
  assert.equal(sortMail({ from: "Marie <marie@ecole.fr>", subject: "Soutenance déplacée", preview: "Jeudi 14 h, ça te va ?" }).group, "todo");
  assert.deepEqual(sender("\"Marie Lefèvre\" <marie@ecole.fr>"), { name: "Marie Lefèvre", address: "marie@ecole.fr" });
  assert.equal(sender("bob@x.fr").name, "bob");
  const view = mailView([{ id: "1", from: "Marie <m@x.fr>", subject: "Salut", date: 1_766_000_000, preview: "Coucou", unread: true, attachments: 2 }], { total: 5 });
  assert.equal(view.mails.items[0].date, 1_766_000_000_000);
  assert.equal(view.mails.items[0].unread, true);
  assert.equal(view.mails.total, 5);
});

test("un résultat d'agenda devient une frise, d'où qu'il vienne", async () => {
  const { agendaView } = await import("@/lib/server/result-views");
  const ical = JSON.stringify([{ title: "Cours", start: "jeu. 18 déc., 09:00", end: "jeu. 18 déc., 12:00", startsAt: "2026-12-18T08:00:00.000Z", endsAt: "2026-12-18T11:00:00.000Z", location: "B204" }, { title: "Férié", start: "2026-12-25", end: "2026-12-26", allDay: true }]);
  const view = agendaView("list_events", ical);
  assert.equal(view.agenda.events.length, 2);
  assert.equal(view.agenda.events[0].start, "2026-12-18T08:00:00.000Z");
  assert.equal(view.agenda.events[1].allDay, true);
  const google = JSON.stringify([{ id: "a", title: "Resto", start: "2026-12-18T19:30:00+01:00", end: "2026-12-18T21:00:00+01:00" }]);
  assert.equal(agendaView("list_events", google).agenda.events[0].start, "2026-12-18T18:30:00.000Z");
  assert.equal(agendaView("send_mail", google), null);
  assert.equal(agendaView("list_events", "Aucun événement sur cette période."), null);
});

test("l'aperçu d'un mail perd le bandeau d'Outlook et les adresses de liens", async () => {
  const { cleanPreview } = await import("@/lib/server/result-views");
  assert.equal(cleanPreview("You don't often get email from dsi@juniortaker.com. [https://aka.ms/LearnAboutSenderIdentification] Learn why this is important Finalisez votre compte"), "Finalisez votre compte");
  assert.equal(cleanPreview("You don't often get email from matis@x.com. Learn why this is important<https://aka.ms/LearnAboutSenderIdentification> Vous êtes accepté(e)"), "Vous êtes accepté(e)");
  assert.equal(cleanPreview("Bonjour,\n  voici le lien https://exemple.fr/a?b=1 merci"), "Bonjour, voici le lien merci");
});

test("la carte suffit comme réponse seulement si on voulait juste voir", async () => {
  const { justLooking } = await import("../lib/server/conversation");
  assert.equal(justLooking("check mes mails"), true);
  assert.equal(justLooking("c'est quoi mon agenda demain ?"), true);
  assert.equal(justLooking("check mes mails et réponds à Bob"), false);
  assert.equal(justLooking("crée un rdv demain si je suis libre"), false);
  assert.equal(justLooking("résume mes mails"), false);
});

test("un long emploi du temps coupé donne quand même une frise", async () => {
  const { agendaView } = await import("@/lib/server/result-views");
  const events = Array.from({ length: 60 }, (_, i) => ({ title: `Cours ${i}`, startsAt: new Date(Date.UTC(2026, 11, 18, 8 + (i % 10))).toISOString(), description: "x".repeat(300) }));
  const view = agendaView("list_events", JSON.stringify(events).slice(0, 12_000));
  assert.ok(view && view.agenda.events.length > 20);
});

test("une demande d'agenda ou de mails réclame l'outil à carte", async () => {
  const { cardTools } = await import("../lib/server/conversation");
  const tools = ["mail_search", "epitech_2030_465e__list_events", "show_table"].map((name) => ({ function: { name } }));
  assert.deepEqual(cardTools(tools, "c'est quoi mes prochains cours ?"), ["epitech_2030_465e__list_events"]);
  assert.deepEqual(cardTools(tools, "check mes mails"), ["mail_search"]);
  assert.deepEqual(cardTools(tools, "raconte une blague"), []);
});

test("juste après une frise, « rajoute le lundi aussi » réclame encore l'agenda", async () => {
  const { cardTools } = await import("../lib/server/conversation");
  const tools = ["mail_search", "epitech_2030_465e__list_events"].map((name) => ({ function: { name } }));
  assert.deepEqual(cardTools(tools, "Rajoute le lundi 4 janvier aussi ?", "agenda"), ["epitech_2030_465e__list_events"]);
  assert.deepEqual(cardTools(tools, "Rajoute le lundi 4 janvier aussi ?"), []);
});

test("un mail a un id court et stable, retraduit pour le terrier", async () => {
  const { shortId, realId } = await import("@/lib/server/mailbox");
  const long = "<CAF8xYz123+abc@mail.gmail.com>";
  const short = shortId(long);
  assert.match(short, /^m[0-9a-f]{8}$/);
  assert.equal(shortId(long), short);
  assert.equal(realId(` ${short.toUpperCase()} `), long);
  assert.equal(realId("<autre@x>"), "<autre@x>");
});

test("météo : une ville homonyme est celle de son pays, sauf capitale ou pays précisé", () => {
  const place = (country_code: string, country: string, timezone: string, population: number, feature_code = "PPL", name = "Brest") => ({ name, country_code, country, timezone, population, feature_code });
  const brest = [place("BY", "Biélorussie", "Europe/Minsk", 347138), place("FR", "France", "Europe/Paris", 144899)];
  assert.equal(pickPlace(brest, "", "Europe/Paris").country_code, "FR");
  assert.equal(pickPlace(brest, "", "Asia/Tokyo").country_code, "BY");
  for (const hint of ["Biélorussie", "bielorussie", "Belarus", "BY"]) assert.equal(pickPlace(brest, hint, "Europe/Paris").country_code, "BY");
  const vienne = [place("AT", "Autriche", "Europe/Vienna", 1691468, "PPLC", "Vienne"), place("FR", "France", "Europe/Paris", 30000, "PPL", "Vienne")];
  assert.equal(pickPlace(vienne, "", "Europe/Paris").country_code, "AT");
  assert.equal(pickPlace([place("ES", "Espagne", "Europe/Madrid", 500000), place("FR", "France", "Europe/Paris", 300)], "", "Europe/Paris").country_code, "ES");
  assert.equal(pickPlace([], "", "Europe/Paris"), undefined);
});

test("une adresse nue s'affiche court, et un lien emballé montre où il mène", () => {
  const safe = "https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fgo.microsoft.com%2Ffwlink%2F%3FLinkId%3D521839&data=05%7C02%7Cabc&reserved=0";
  assert.equal(destination(safe), "https://go.microsoft.com/fwlink/?LinkId=521839");
  assert.deepEqual(shortLink(safe), { host: "go.microsoft.com", rest: "/fwlink" });
  assert.equal(destination("https://www.google.com/url?q=https://example.org/a&sa=D"), "https://example.org/a");
  // Un site quelconque ne peut pas se faire passer pour un autre avec un paramètre « url ».
  assert.equal(shortLink("https://evil.example/?url=https://bank.com").host, "evil.example");
  assert.equal(shortLink("https://safelinks.protection.outlook.com.evil.example/?url=https://bank.com").host, "…nks.protection.outlook.com.evil.example");
  assert.equal(shortLink("https://bank.com@evil.example/").host, "evil.example");
  assert.equal(destination("https://eur01.safelinks.protection.outlook.com/?url=javascript:alert(1)"), "https://eur01.safelinks.protection.outlook.com/?url=javascript:alert(1)");
  assert.deepEqual(shortLink("https://www.example.com/"), { host: "example.com", rest: "" });
  assert.equal(shortLink("https://example.com/%E2%80%AEabc").rest, "/%E2%80%AEabc");
  assert.ok(isBareLink("https://example.com/a?b=c"));
  assert.ok(!isBareLink("Accepter la demande"));
});

test("un lien seul sur sa ligne devient une carte, titrée par la ligne qui l'annonce", () => {
  const text = (value: string) => ({ type: "text", value });
  const link = (label: string) => ({ type: "element", tagName: "a", properties: { href: "https://example.com/a" } as any, children: [text(label)] });
  const run = (...children: any[]) => (rehypeLinkCards()({ children: [{ type: "element", tagName: "p", children }] }), children);
  const url = "https://example.com/a";
  const [before, a] = run(text("Bonjour.\nLien pour accepter ou refuser :\n"), link(url));
  assert.equal(before.value, "Bonjour.");
  assert.equal(a.properties.dataCard, "Accepter ou refuser");
  assert.equal(run(link("Accepter"))[0].properties.dataCard, "Accepter");
  assert.equal(run(link(url))[0].properties.dataCard, "auto");
  assert.equal(run(text("Vois "), link(url), text(" demain"))[1].properties.dataCard, undefined);
  assert.equal(run(text("Vois : "), link("la doc"))[1].properties.dataCard, undefined);
  // La ligne commence par du gras : elle reste entière.
  const bold = run({ type: "element", tagName: "strong", children: [text("Site")] }, text(" officiel : "), link(url));
  assert.equal(bold[1].value, " officiel : ");
  assert.equal(bold[2].properties.dataCard, "auto");
  assert.equal(linkTitle("Le lien de la réunion :"), "Le lien de la réunion");
  assert.equal(knownSite("https://go.microsoft.com/x"), "microsoft.com");
  assert.equal(knownSite("https://microsoft.com.evil.example/"), null);
  assert.equal(knownSite("https://notmicrosoft.com/"), null);
});

test("la marque d'un modèle se lit dans son nom, quel que soit le relais", () => {
  const brands: Record<string, string | null> = {
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": "nvidia",
    "nvidia/llama-3.1-nemotron-70b-instruct": "nvidia",
    "fscli/claude-fs/gpt-6-astra": "openai",
    "fscli/claude-fs/ministral-14b-latest": "mistral",
    "no-think/fscli/claude-haiku-5-5": "claude",
    "featherless/Gryphe/Gemma-4-31B-StyleTune": "gemma",
    "featherless/OBLITERATUS/Qwen3.8-27B-OBLITERATED": "qwen",
    "featherless-ai/Amazon-FMR/Ergo": null,
    "groq/openai/gpt-oss-120b": "openai",
    "groq/allam-2-7b": null,
    "groq/meta-llama/llama-prompt-guard-2-22m": "meta",
    "deepseek-r1-distill-llama-70b": "deepseek",
    "openrouter/~z-ai/glm-latest:free-high": "zai",
    "openrouter/meta/muse-ember-1.1:free": "meta",
    "openrouter/deepgram/nova-3": null,
    "openrouter/google/chirp-3": "google",
    "openrouter/x-ai/grok-imagine-video-1.5": "xai",
    "o3-mini": "openai",
    "llama3.2:3b": "meta",
    "auto/kimi": "moonshot",
    "auto/best-coding": null,
    "": null,
  };
  for (const [model, brand] of Object.entries(brands)) assert.equal(modelBrand(model), brand, model);
});

test("une nouvelle page entre une fois dans une barre personnalisée, et n'y revient pas", () => {
  assert.deepEqual(withNewPages(null, FIRST_SEEN), DEFAULT_PINS);
  assert.deepEqual(withNewPages(["agenda", "team"], FIRST_SEEN), ["agenda", "team", "house", "arena"]);
  // Déjà épinglée à la main : pas deux fois.
  assert.deepEqual(withNewPages(["house", "arena"], FIRST_SEEN), ["house", "arena"]);
  // Retirée depuis.
  assert.deepEqual(withNewPages(["agenda"], DEFAULT_PINS), ["agenda"]);
});

test("relais : le fournisseur choisi pour un Pok passe devant, le principal prend le relais", () => {
  const add = (name: string, backup = false) => insertProvider({ name, baseUrl: "http://x", models: ["m"], defaultModel: "m", backup });
  const [main, , local] = [add("Principal"), add("Secours", true), add("Local")];
  activate(main);
  const names = (first?: string) => {
    const line = relay(first);
    const out = [line.provider.name];
    while (line.fail(Object.assign(new Error("non"), { status: 400 }))) out.push(line.provider.name);
    return out;
  };
  assert.deepEqual(names(), ["Principal", "Secours"]);
  assert.deepEqual(names(local), ["Local", "Principal", "Secours"]);
  // Déjà dans la file : pas deux fois.
  assert.deepEqual(names(main), ["Principal", "Secours"]);
  // Supprimé depuis : comme s'il n'y en avait pas.
  assert.deepEqual(names("00000000-0000-0000-0000-000000000000"), ["Principal", "Secours"]);
  assert.equal(sanitizeConfig({ name: "Pip", provider: local }).provider, local);
  assert.equal(sanitizeConfig({ name: "Pip", provider: "../etc" }).provider, "");
  db().exec("DELETE FROM providers");
});

test("l'arène : Elo à somme nulle, l'outsider gagne plus que le favori", async () => {
  const { eloAfter } = await import("@/lib/server/arena");
  assert.deepEqual(eloAfter(1000, 1000, "a"), [1016, 984]);
  assert.deepEqual(eloAfter(1000, 1000, "tie"), [1000, 1000]);
  const [underdog] = eloAfter(900, 1100, "a");
  const [favourite] = eloAfter(1100, 900, "a");
  assert.ok(underdog - 900 > favourite - 1100);
  for (const winner of ["a", "b", "tie"] as const) {
    const [a, b] = eloAfter(1234, 987, winner);
    assert.equal(a + b, 1234 + 987);
  }
});
