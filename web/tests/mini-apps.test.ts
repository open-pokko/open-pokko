import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import { AppData, isIcon, MAX_DATA, readChanges, still, type Changes, type Values } from "@/lib/mini-apps";
import { insertAgent } from "@/lib/server/agents";
import { backup, listBackups } from "@/lib/server/backup";
import { db } from "@/lib/server/db";
import { HANDY_TOOLS } from "@/lib/server/handy-tools";
import { anyShared, applyAnswer, editMiniApp, openShared, saveShared, shareMiniApp, unshareMiniApp, findMiniApp, hasMiniApps, keepMiniApp, listMiniApps, miniAppsPrompt, nameOf, openMiniApp, pageFault, removeMiniApp, restoreMiniApp, rewrite, saveData, updateFromFile } from "@/lib/server/mini-apps";
import { exportPok, importPok } from "@/lib/server/pok-file";
import { toolDefinitions } from "@/lib/server/tools";

const account = (name: string) => Number(db().prepare("INSERT INTO users (email, name, salt, hash, created_at, role) VALUES (?, ?, '', '', 0, 'user')").run(`${name}@example.com`, name).lastInsertRowid);
const PAGE = `<!doctype html>
<html><head><title>Séances de sport</title></head>
<body><h1>Séances</h1><ul id="list"></ul>
<script>
const seances = JSON.parse(localStorage.getItem("seances") || "[]");
document.getElementById("list").textContent = seances.length;
</script></body></html>`;
const hire = (user: number, config: any = {}) => insertAgent(user, { name: "Pip", type: "assistant", color: "#EF4444", ...config });
const write = async (user: number, agent: any, text = PAGE, name = "sport.html") =>
  (await HANDY_TOOLS.create_file.run({ name, content: text }, { user: { id: user }, row: typeof agent === "string" ? db().prepare("SELECT * FROM agents WHERE id = ?").get(agent) : agent })).view.file.id as string;
const refused = (status: number) => (error: any) => error.status === status;
async function kept(name: string) {
  const user = account(name);
  const agent = hire(user);
  const file = await write(user, agent);
  return { user, agent, file, id: keepMiniApp(user, file) };
}

test("mini-apps : garder une page, une seule fois, avec son nom, son icône et son Pok", async () => {
  const { user, agent, file, id } = await kept("garder");
  assert.equal(keepMiniApp(user, file), id);
  const [app, ...others] = listMiniApps(user);
  assert.equal(others.length, 0);
  assert.equal(app.name, "Séances de sport");
  assert.equal(app.icon, "🏋️");
  assert.equal(app.agentId, agent);
  assert.equal(app.maker.name, "Pip");
  assert.deepEqual(app.files, [file]);
  assert.deepEqual(openMiniApp(user, id)!.data, {});
  assert.equal(openMiniApp(user, id)!.html, PAGE);
  // Autre chose qu'une page ne se garde pas.
  const note = await write(user, agent, "bonjour", "note.txt");
  assert.throws(() => keepMiniApp(user, note), refused(404));
  assert.throws(() => keepMiniApp(user, "nimporte"), refused(404));
});

test("mini-apps : chacun les siennes", async () => {
  const { file, id, user } = await kept("chez-soi");
  const other = account("curieux");
  assert.throws(() => keepMiniApp(other, file), refused(404));
  assert.equal(openMiniApp(other, id), null);
  assert.equal(saveData(other, id, 0, { a: "1" }), null);
  assert.equal(editMiniApp(other, id, { name: "Pris" }), false);
  assert.equal(updateFromFile(other, id, file), null);
  assert.equal(restoreMiniApp(other, id, 1, false), null);
  assert.equal(removeMiniApp(other, id), false);
  assert.deepEqual(listMiniApps(other), []);
  assert.equal(openMiniApp(user, id)!.rev, 0);
  // Une app à soi, mais la page d'un autre.
  const mine = await kept("a-moi");
  assert.throws(() => updateFromFile(mine.user, mine.id, file), refused(404));
});

test("mini-apps : les données s'ajoutent, et un retard n'écrase rien", async () => {
  const { user, id } = await kept("donnees");
  assert.deepEqual(saveData(user, id, 0, { seances: "[1]", theme: "sombre" }), { rev: 1 });
  assert.deepEqual(saveData(user, id, 1, { theme: null, "__proto__x": "ok" }), { rev: 2 });
  assert.deepEqual(openMiniApp(user, id)!.data, { seances: "[1]", "__proto__x": "ok" });
  // Un appareil resté à la version 1 : refusé, et on lui rend les données d'aujourd'hui.
  assert.deepEqual(saveData(user, id, 1, { seances: "[]" }), { rev: 2, data: { seances: "[1]", "__proto__x": "ok" } });
  assert.equal(openMiniApp(user, id)!.data.seances, "[1]");
  // N'importe quoi.
  for (const bad of [null, "texte", [], {}, { a: 1 }, { a: { b: 1 } }, { ["k".repeat(201)]: "1" }, { a: "x".repeat(MAX_DATA + 1) }]) assert.throws(() => saveData(user, id, 2, bad), refused(400));
  // Pleine : ce qui était là reste.
  assert.throws(() => saveData(user, id, 2, { gros: "x".repeat(MAX_DATA - 5) }), refused(413));
  assert.equal(openMiniApp(user, id)!.rev, 2);
});

test("mini-apps : une app qui enregistre sans arrêt est freinée, sans gêner les autres", async () => {
  const { user, id } = await kept("boucle");
  const calm = keepMiniApp(user, await write(user, listMiniApps(user)[0].agentId, PAGE, "autre.html"));
  for (let i = 0; i < 60; i++) saveData(user, id, i, { n: String(i) });
  assert.throws(() => saveData(user, id, 60, { n: "61" }), refused(429));
  assert.deepEqual(saveData(user, calm, 0, { n: "1" }), { rev: 1 });
});

test("mini-apps : un lien de partage ouvre cette app et rien d'autre, et se coupe", async () => {
  const { user, id } = await kept("lien");
  const other = account("lien-autre");
  assert.equal(shareMiniApp(other, id), null);
  const token = shareMiniApp(user, id)!;
  assert.match(token, /^[\w-]{32}$/);
  // Redonné, pas remplacé : le lien déjà envoyé marche toujours.
  assert.equal(shareMiniApp(user, id), token);
  assert.equal(listMiniApps(user)[0].shared, true);
  assert.ok(!JSON.stringify(listMiniApps(user)).includes(token));
  // Ni versions, ni Pok, ni compte : l'app et ses données.
  const seen = openShared(token)!;
  assert.deepEqual(Object.keys(seen).sort(), ["color", "data", "html", "icon", "name", "rev", "version"]);
  assert.deepEqual(openShared(token, true), { version: seen.version, rev: 0 });
  // Les deux écrivent au même endroit, avec la même règle : un retard n'écrase rien.
  assert.deepEqual(saveShared(token, 0, { liste: '["lait"]' }), { rev: 1 });
  assert.deepEqual(openMiniApp(user, id)!.data, { liste: '["lait"]' });
  assert.deepEqual(saveData(user, id, 1, { liste: '["lait","pain"]' }), { rev: 2 });
  assert.deepEqual(saveShared(token, 1, { liste: "[]" }), { rev: 2, data: { liste: '["lait","pain"]' } });
  const close = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
  for (const wrong of ["", "x", close, token.slice(1), `../${token.slice(3)}`, { token }, null]) {
    assert.equal(openShared(wrong), null);
    assert.equal(saveShared(wrong, 2, { a: "1" }), null);
  }
  assert.ok(unshareMiniApp(user, id));
  assert.equal(openShared(token), null);
  assert.equal(listMiniApps(user)[0].shared, false);
  // Un nouveau lien, jamais l'ancien.
  assert.notEqual(shareMiniApp(user, id), token);
  assert.equal(anyShared(), true);
  assert.equal(unshareMiniApp(other, id), false);
  removeMiniApp(user, id);
  assert.equal(anyShared(), false);
});

test("mini-apps : une nouvelle version garde les données, et on revient en arrière", async () => {
  const { user, agent, id } = await kept("versions");
  saveData(user, id, 0, { seances: "[1]" });
  const next = PAGE.replace("<h1>Séances</h1>", "<h1>Mes séances</h1>");
  assert.deepEqual(updateFromFile(user, id, await write(user, agent, next)), { version: 2 });
  assert.match(openMiniApp(user, id)!.html, /Mes séances/);
  assert.deepEqual(openMiniApp(user, id)!.data, { seances: "[1]" });
  // La nouvelle version abîme les données : on revient au code, puis aussi aux données d'alors.
  saveData(user, id, 1, { seances: "abîmé" });
  assert.deepEqual(restoreMiniApp(user, id, 1, false), { version: 3 });
  assert.doesNotMatch(openMiniApp(user, id)!.html, /Mes séances/);
  assert.equal(openMiniApp(user, id)!.data.seances, "abîmé");
  assert.deepEqual(restoreMiniApp(user, id, 1, true), { version: 4 });
  assert.equal(openMiniApp(user, id)!.data.seances, "[1]");
  // Les appareils ouverts le voient : le compteur a avancé.
  assert.equal(openMiniApp(user, id)!.rev, 3);
  assert.throws(() => restoreMiniApp(user, id, 4, true), refused(400));
  assert.equal(restoreMiniApp(user, id, 99, false), null);
  assert.deepEqual(openMiniApp(user, id)!.versions.map((v: any) => v.n), [4, 3, 2, 1]);
  // Dix versions au plus : les plus vieilles partent.
  for (let i = 0; i < 12; i++) restoreMiniApp(user, id, 4 + i, false);
  assert.equal(openMiniApp(user, id)!.versions.length, 10);
  assert.equal(openMiniApp(user, id)!.version, 16);
});

test("mini-apps : nom et icône", async () => {
  const { user, id } = await kept("nom");
  assert.equal(editMiniApp(user, id, { name: "  Muscu <b>\n» ", icon: "💪" }), true);
  assert.equal(listMiniApps(user)[0].name, "Muscu b");
  assert.equal(listMiniApps(user)[0].icon, "💪");
  assert.throws(() => editMiniApp(user, id, { name: "  " }), refused(400));
  assert.throws(() => editMiniApp(user, id, { icon: "💪💪" }), refused(400));
  assert.throws(() => editMiniApp(user, id, { icon: "<b>" }), refused(400));
  assert.ok(isIcon("👨‍👩‍👧") && isIcon("🇫🇷") && isIcon("✈️") && !isIcon("a") && !isIcon(""));
  assert.deepEqual(nameOf("<title>🍕 Pizza du soir – </title>", "x.html"), { name: "Pizza du soir", icon: "🍕" });
  assert.deepEqual(nameOf("<h1>Coucou</h1>", "mon-budget_2026.html"), { name: "Mon budget 2026", icon: "💰" });
  assert.deepEqual(nameOf("<title>&lt;img src=x&gt; Bidule</title>", "x.html"), { name: "img src=x Bidule", icon: "🧩" });
});

test("mini-apps : supprimer le Pok ou sa conversation n'y touche pas, supprimer l'app efface tout", async () => {
  const { user, agent, id } = await kept("sans-pok");
  saveData(user, id, 0, { a: "1" });
  db().prepare("DELETE FROM files WHERE agent_id = ?").run(agent);
  db().prepare("DELETE FROM agents WHERE id = ?").run(agent);
  const [app] = listMiniApps(user);
  assert.equal(app.maker.name, "Pip");
  assert.deepEqual(openMiniApp(user, id)!.data, { a: "1" });
  assert.equal(openMiniApp(user, id)!.html, PAGE);
  assert.equal(removeMiniApp(user, id), true);
  assert.equal((db().prepare("SELECT COUNT(*) AS n FROM mini_app_versions WHERE app_id = ?").get(id) as any).n, 0);
  assert.equal(hasMiniApps(user), false);
});

test("mini-apps : la sauvegarde les emporte, l'export d'un Pok ne les contient pas", async () => {
  const { user, agent, id } = await kept("sauvegarde");
  saveData(user, id, 0, { secret: "mes-donnees-perso" });
  const file = backup();
  assert.ok(listBackups().length);
  const copy = new DatabaseSync(file, { readOnly: true });
  assert.match((copy.prepare("SELECT data FROM mini_apps WHERE id = ?").get(id) as any).data, /mes-donnees-perso/);
  copy.close();
  fs.rmSync(file);
  // Un Pok partagé n'emporte pas les données de la personne, et s'importe toujours.
  const { bytes } = exportPok(user, agent, true);
  assert.doesNotMatch(gunzipSync(bytes).toString("utf8"), /mes-donnees-perso/);
  const friend = account("ami");
  assert.ok(importPok(friend, bytes).id);
  assert.deepEqual(listMiniApps(friend), []);
});

test("mini-apps : l'outil n'est proposé qu'au Pok de la personne, quand elle est là", () => {
  const names = (...args: any[]) => (toolDefinitions as any)(...args).map((x: any) => x.function.name);
  assert.ok(names("web").includes("update_mini_app"));
  assert.ok(!names("initiative").includes("update_mini_app"));
  assert.ok(!names("web", true).includes("update_mini_app"));
  assert.ok(!names("web", false, {}, true).includes("update_mini_app"));
});

test("mini-apps : retrouver une app par le nom qu'on dit", async () => {
  const { user, agent, id } = await kept("chercher");
  assert.equal(findMiniApp(user, "Séances de sport").id, id);
  assert.equal(findMiniApp(user, "mon app seances de sport").id, id);
  assert.equal(findMiniApp(user, "sport").id, id);
  assert.throws(() => findMiniApp(user, "budget"), /Il y a : « Séances de sport »/);
  keepMiniApp(user, await write(user, agent, PAGE.replace("<title>Séances de sport", "<title>Sport du dimanche"), "b.html"));
  assert.throws(() => findMiniApp(user, "sport"), /Plusieurs/);
  assert.match(miniAppsPrompt(user), /« Séances de sport », « Sport du dimanche »/);
  assert.throws(() => findMiniApp(account("vide"), "sport"), /create_mini_app/);
});

test("mini-apps : une page coupée ou bâclée ne passe pas", async () => {
  assert.equal(pageFault(PAGE), null);
  assert.equal(pageFault("<h1>Juste un titre</h1>"), null);
  assert.equal(pageFault(`<script type="application/json">{pas du js</script><p>ok`), null);
  assert.match(pageFault("bonjour")!, /pas une page/);
  assert.match(pageFault(PAGE.slice(0, PAGE.indexOf("document.")))!, /coupée/);
  assert.match(pageFault(PAGE.replace("|| \"[]\");", "|| \"[]\";"))!, /ligne 5/);
  assert.match(pageFault(PAGE.replace("const seances", "// ... reste du code inchangé\nconst seances"))!, /commentaire/);
  assert.match(pageFault("<p>" + "x".repeat(200_001))!, /trop longue/);
  // Un gabarit n'est pas encore du JavaScript, et une adresse n'est pas un commentaire.
  for (const fine of ["<script>const x = {{ data|tojson }};</script>", "<script>var x = <?= $x ?>;</script>", '<a href="https://…exemple.com/a">x</a>']) assert.equal(pageFault(`<p>ok</p>${fine}`), null);
  // Un commentaire honnête passe.
  assert.equal(pageFault(PAGE.replace("const seances", "// les séances, la plus récente d'abord…\nconst seances")), null);
  // Le Pok l'apprend tout de suite, au lieu de donner une page cassée.
  await assert.rejects(write(account("cassee"), { id: "x", config: "{}" }, "<script>if (</script>"), /ne se lit pas/);
});

test("mini-apps : la réponse du modèle, par morceaux ou en entier", () => {
  const block = (before: string, after: string) => `<<<<<<< AVANT\n${before}\n=======\n${after}\n>>>>>>> APRES`;
  assert.match(applyAnswer(PAGE, `Voici :\n${block("<h1>Séances</h1>", "<h1>Sport</h1>")}`), /<h1>Sport<\/h1>/);
  // Des « $ » dans le nouveau code restent des « $ ».
  assert.match(applyAnswer(PAGE, block("<h1>Séances</h1>", "<h1>$& $1 $$</h1>")), /<h1>\$& \$1 \$\$<\/h1>/);
  // Une indentation refaite est acceptée.
  assert.match(applyAnswer(PAGE, block('  <body><h1>Séances</h1><ul   id="list"></ul>', "<body>")), /<body>\n<script>/);
  assert.throws(() => applyAnswer(PAGE, block("<h2>Absent</h2>", "x")), /n'existent pas/);
  assert.throws(() => applyAnswer(PAGE, block("seances", "x")), /plusieurs fois/);
  assert.throws(() => applyAnswer(PAGE, "Bien sûr, c'est fait !"), /page entière/);
  assert.equal(applyAnswer(PAGE, `<think>hmm <html></think>Voilà :\n\`\`\`html\n${PAGE}\n\`\`\`\nBonne séance !`), PAGE);
  assert.equal(applyAnswer(PAGE, `${PAGE}\n\nJ'ai ajouté le graphique.`), PAGE);
  // Des « ===== » dans le code ne coupent pas le bloc.
  const styled = PAGE.replace("</head>", "<style>\n/* ===== Liste ===== */\nli { color: red }\n</style></head>");
  assert.equal(applyAnswer(styled, block("/* ===== Liste ===== */\nli { color: red }", "/* ===== Liste ===== */\nli { color: blue }")), styled.replace("red", "blue"));
  assert.match(applyAnswer(PAGE, "<<<<<<< SEARCH\n<h1>Séances</h1>\n======= REPLACE\n<h1>Sport</h1>\n>>>>>>>"), /<h1>Sport<\/h1>/);
  // Coupée au deuxième bloc : rien n'est appliqué, plutôt que la moitié.
  const half = `${block("<h1>Séances</h1>", "<h1>Sport</h1>")}\n<<<<<<< AVANT\n<ul id="list"></ul>\n=======\n<ul id=`;
  assert.throws(() => applyAnswer(PAGE, half), /coupée/);
  assert.throws(() => applyAnswer(PAGE, `${half}\n${block("a", "b")}`), /coupée/);
});

test("mini-apps : un texte piégé ne bloque pas le serveur", () => {
  const fill = (piece: string) => piece.repeat(Math.floor(199_000 / piece.length));
  const quick = (what: string, run: () => unknown) => {
    const start = performance.now();
    try {
      run();
    } catch {}
    const ms = performance.now() - start;
    assert.ok(ms < 1000, `${what} : ${Math.round(ms)} ms`);
  };
  for (const piece of ["<script>", "<script ", "//… 1", "//...", "<!--"]) quick(`page ${piece}`, () => pageFault(`<p>${fill(piece)}`));
  for (const piece of ["<title ", "<h1 ", "<h1>"]) quick(`nom ${piece}`, () => nameOf(fill(piece), "x.html"));
  // Un petit modèle qui se répète, aussi. (Plus court : l'ancienne version ne finissait jamais.)
  for (const piece of ["<", "<<<<<\n", "=====\n", "<think>", "```"]) quick(`réponse ${JSON.stringify(piece)}`, () => applyAnswer(PAGE, piece.repeat(1500)));
  for (const piece of ["<<<<<\n", "=====\n", "<think>", "```"]) quick(`longue réponse ${JSON.stringify(piece)}`, () => applyAnswer(PAGE, `<<<<<<<\n${fill(piece)}`));
});

test("mini-apps : réécrire, en renvoyant chaque faute, sans jamais abîmer l'app", async () => {
  const good = PAGE.replace("<h1>Séances</h1>", "<h1>Séances</h1><svg></svg>");
  const model = (...answers: string[]) => {
    const asked: string[] = [];
    return { asked, question: async (_: string, text: string) => (asked.push(text), answers[asked.length - 1] ?? answers.at(-1)!) };
  };
  // Coupée d'abord, puis bonne.
  const second = model(PAGE.slice(0, 200), good);
  assert.equal(await rewrite(PAGE, "ajoute un graphique", { seances: "[]" }, second.question), good);
  assert.match(second.asked[1], /Ta réponse précédente n'allait pas : La page est coupée/);
  assert.match(second.asked[0], /Changement voulu : ajoute un graphique/);
  // Perdre la clé des données, la moitié du code, ou ne rien changer : refusé à chaque fois.
  const lost = model(good.replaceAll("seances", "sessions"));
  await assert.rejects(rewrite(PAGE, "x", { seances: "[]" }, lost.question), /« seances » a disparu/);
  assert.equal(lost.asked.length, 3);
  await assert.rejects(rewrite(PAGE, "x", {}, model("<html><body><p>Coucou</p></body></html>").question), /Plus de la moitié/);
  await assert.rejects(rewrite(PAGE, "x", {}, model(PAGE).question), /Rien n'a changé/);
  // Une panne du fournisseur remonte telle quelle.
  await assert.rejects(rewrite(PAGE, "x", {}, async () => { throw new Error("panne"); }), /^Error: panne$/);
});

test("mini-apps : ce qu'une app envoie est vérifié, et la miniature ne contacte personne", () => {
  assert.deepEqual(readChanges({ a: "1", b: null }), { a: "1", b: null });
  assert.deepEqual(Object.keys(readChanges(JSON.parse('{"__proto__":"x"}'))!), ["__proto__"]);
  assert.equal(({} as any).x, undefined);
  for (const bad of [undefined, 1, () => {}, { a: undefined }, { a: ["x"] }, Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [i, ""]))]) assert.equal(readChanges(bad), null);
  // Une app pleine peut renommer toutes ses clés d'un coup.
  const renamed = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [[`a${i}`, null], [`b${i}`, "1"]]).flat());
  assert.equal(Object.keys(readChanges(renamed)!).length, 1000);
  for (const tag of ['<link rel=preconnect href="https://x">', "<IFRAME src=//x></iframe>", "<object\ndata=x>", "<embed/src=x>", "<link rel=preconnect href=//x"]) assert.doesNotMatch(still(`<p>a</p>${tag}`), /<(link|iframe|object|embed)/i);
  assert.equal(still("<script>for (i=0;i<objects.length;i++);</script>"), "<script>for (i=0;i<objects.length;i++);</script>");
});

// ── Côté navigateur : les données d'une app ouverte ──

const tick = () => new Promise((done) => setImmediate(done));
// Un faux serveur, avec la même règle que saveData.
function remote(rev = 0, data: Values = {}) {
  const server = { rev, data, down: false, sent: [] as Changes[], draft: null as any, fresh: 0, error: null as any };
  const on = {
    send: async (base: number, changes: Changes) => {
      if (server.down) throw Object.assign(new Error("Serveur injoignable."), { network: true });
      if (server.error) throw server.error;
      server.sent.push(changes);
      if (base !== server.rev) return { rev: server.rev, data: { ...server.data } };
      for (const [k, v] of Object.entries(changes)) v === null ? delete server.data[k] : (server.data[k] = v);
      return { rev: ++server.rev };
    },
    draft: (d: any) => void (server.draft = d && structuredClone(d)),
    changed: () => {},
    fresh: () => void server.fresh++,
  };
  return { server, on };
}

test("mini-apps : la première écriture part tout de suite, les suivantes par paquets", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { server, on } = remote();
  const app = new AppData(0, {}, on);
  app.write({ a: "1" });
  t.mock.timers.tick(0);
  await tick();
  assert.deepEqual(server.sent, [{ a: "1" }]);
  assert.equal(app.state, "saved");
  assert.equal(server.draft, null);
  // Une app qui écrit sans arrêt pendant une minute : bien moins que la limite du serveur, et rien de perdu.
  for (let i = 0; i < 600; i++) {
    app.write({ a: String(i) });
    t.mock.timers.tick(100);
    await tick();
  }
  assert.ok(server.sent.length < 30, `${server.sent.length} envois`);
  t.mock.timers.tick(10_000);
  await tick();
  assert.equal(server.data.a, "599");
  assert.ok(app.idle);
});

test("mini-apps : sans réseau, c'est visible, gardé sur l'appareil, et ça repart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { server, on } = remote();
  server.down = true;
  const app = new AppData(0, {}, on);
  app.write({ a: "1" });
  t.mock.timers.tick(0);
  await tick();
  assert.equal(app.state, "offline");
  assert.deepEqual(server.draft, { rev: 0, changes: { a: "1" }, before: { a: null }, sent: { a: "1" } });
  assert.deepEqual(app.values, { a: "1" });
  // L'onglet se ferme là-dessus ; à la réouverture, le brouillon part.
  const { draft } = server;
  app.stop();
  server.down = false;
  const again = new AppData(0, {}, on, draft);
  assert.deepEqual(again.values, { a: "1" });
  t.mock.timers.tick(0);
  await tick();
  assert.equal(server.data.a, "1");
  assert.equal(again.state, "saved");
  assert.equal(server.draft, null);
  // Et sans fermer, il réessaie tout seul.
  server.down = true;
  again.write({ a: "2" });
  t.mock.timers.tick(20_000);
  await tick();
  server.down = false;
  t.mock.timers.tick(30_000);
  await tick();
  assert.equal(server.data.a, "2");
});

test("mini-apps : deux appareils, des clés différentes se mélangent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { server, on } = remote(5, { a: "1", b: "1" });
  const app = new AppData(5, { a: "1", b: "1" }, on);
  Object.assign(server, { rev: 6, data: { a: "1", b: "ailleurs" } });
  app.write({ a: "ici" });
  t.mock.timers.tick(0);
  await tick();
  assert.equal(server.fresh, 1);
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(server.data, { a: "ici", b: "ailleurs" });
  assert.deepEqual(app.values, server.data);
  assert.equal(app.state, "saved");
});

test("mini-apps : la même clé changée des deux côtés, on demande", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const clash = async () => {
    const { server, on } = remote(5, { a: "1" });
    const app = new AppData(5, { a: "1" }, on);
    Object.assign(server, { rev: 6, data: { a: "ailleurs" } });
    app.write({ a: "ici" });
    t.mock.timers.tick(0);
    await tick();
    assert.equal(app.state, "clash");
    // Tant qu'on n'a pas répondu, rien ne part, et rien n'est perdu ici non plus.
    t.mock.timers.tick(60_000);
    await tick();
    assert.equal(server.data.a, "ailleurs");
    assert.equal(server.draft.changes.a, "ici");
    return { app, server };
  };
  const mine = await clash();
  mine.app.choose(true);
  t.mock.timers.tick(0);
  await tick();
  assert.equal(mine.server.data.a, "ici");
  assert.equal(mine.app.state, "saved");
  const theirs = await clash();
  theirs.app.choose(false);
  t.mock.timers.tick(0);
  await tick();
  assert.equal(theirs.server.data.a, "ailleurs");
  assert.deepEqual(theirs.app.values, { a: "ailleurs" });
  assert.equal(theirs.server.draft, null);
  // Un brouillon d'hier, alors que l'autre appareil a continué : la même question, à l'ouverture.
  const { server, on } = remote(9, { a: "ailleurs" });
  assert.equal(new AppData(9, { a: "ailleurs" }, on, { rev: 5, changes: { a: "ici" }, before: { a: "1" } }).state, "clash");
  // Le même texte des deux côtés n'est pas un conflit.
  assert.equal(new AppData(9, { a: "ici" }, on, { rev: 5, changes: { a: "ici" }, before: { a: "1" } }).state, "saved");
  assert.equal(server.sent.length, 0);
});

test("mini-apps : « ce que j'ai ici » l'emporte, même si l'autre appareil a encore écrit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { server, on } = remote(5, { a: "1" });
  const app = new AppData(5, { a: "1" }, on);
  Object.assign(server, { rev: 6, data: { a: "ailleurs" } });
  app.write({ a: "ici" });
  t.mock.timers.tick(0);
  await tick();
  assert.equal(app.state, "clash");
  Object.assign(server, { rev: 8, data: { a: "ailleurs encore", b: "neuf" } });
  app.choose(true);
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(5000);
    await tick();
  }
  assert.equal(app.state, "saved");
  assert.deepEqual(server.data, { a: "ici", b: "neuf" });
});

test("mini-apps : une réponse perdue n'est pas prise pour un autre appareil", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  // Enregistré sur le serveur, mais la réponse n'arrive jamais.
  const lost = () => {
    const { server, on } = remote();
    let once = true;
    const send = async (base: number, changes: Changes) => {
      const answer = await on.send(base, changes);
      if (once) throw ((once = false), Object.assign(new Error("Serveur injoignable."), { network: true }));
      return answer;
    };
    return { server, on: { ...on, send } };
  };
  const { server, on } = lost();
  const app = new AppData(0, {}, on);
  app.write({ a: "1" });
  t.mock.timers.tick(0);
  await tick();
  app.write({ a: "12" });
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(10_000);
    await tick();
  }
  assert.equal(app.state, "saved");
  assert.deepEqual(server.data, { a: "12" });
  assert.equal(server.fresh, 0); // on tape encore : rien à relancer
  // Pareil si l'onglet s'est fermé entre-temps : le brouillon s'en souvient.
  const closed = lost();
  const first = new AppData(0, {}, closed.on);
  first.write({ a: "1" });
  t.mock.timers.tick(0);
  await tick();
  first.write({ a: "12" });
  first.close();
  const { draft } = closed.server;
  first.stop();
  const again = new AppData(closed.server.rev, closed.server.data, remote().on, draft);
  assert.notEqual(again.state, "clash");
  assert.deepEqual(again.values, { a: "12" });
});

test("mini-apps : en partant, la suite n'attend pas", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { server, on } = remote();
  const app = new AppData(0, {}, on);
  app.write({ a: "1" });
  t.mock.timers.tick(0); // un envoi est en route
  app.write({ a: "2" });
  app.close();
  await tick();
  t.mock.timers.tick(0);
  await tick();
  assert.equal(server.data.a, "2");
  // Ce que l'app enregistre juste après qu'on l'a quittée part aussi tout de suite.
  app.close();
  app.write({ a: "3" });
  t.mock.timers.tick(0);
  await tick();
  assert.equal(server.data.a, "3");
});

test("mini-apps : un refus du serveur se voit, et n'est pas répété en boucle", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { server, on } = remote();
  server.error = Object.assign(new Error("Cette app est pleine."), { status: 413 });
  const app = new AppData(0, {}, on);
  app.write({ a: "1" });
  t.mock.timers.tick(0);
  await tick();
  assert.equal(app.state, "refused");
  assert.equal(app.error, "Cette app est pleine.");
  server.error = null;
  t.mock.timers.tick(60_000);
  await tick();
  assert.equal(server.sent.length, 0);
  // La personne fait de la place : ça repart.
  app.write({ a: null });
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(app.state, "saved");
});

test("mini-apps : la cage garde ses murs", async () => {
  const { default: config } = await import("../next.config.mjs");
  const rules = await (config as any).headers();
  const cage = Object.fromEntries(rules.findLast((r: any) => r.source === "/mini-app.html").headers.map((h: any) => [h.key, h.value]));
  for (const wall of ["sandbox allow-scripts;", "default-src 'none'", "form-action 'none'", "webrtc 'block'", "require-trusted-types-for 'script'", "trusted-types default"]) assert.ok(cage["Content-Security-Policy"].includes(wall), wall);
  assert.doesNotMatch(cage["Content-Security-Policy"], /allow-same-origin|connect-src|https?:|media-src/);
  assert.equal(cage["Connection-Allowlist"], "(response-origin)");
  const frame = fs.readFileSync(path.resolve(import.meta.dirname, "../components/agents/cage.tsx"), "utf8");
  assert.deepEqual(frame.match(/sandbox="[^"]*"/g), ['sandbox="allow-scripts"']);
});

test("mini-apps : sans ses en-têtes, la cage ne demande pas l'app", () => {
  const [, code] = /<script>([\s\S]*)<\/script>/.exec(fs.readFileSync(path.resolve(import.meta.dirname, "../public/mini-app.html"), "utf8"))!;
  // `strings` : fabriquer du code à partir d'un texte est permis, donc les en-têtes manquent (« /%6dini-app.html »).
  const says = (strings: boolean) => {
    const said: unknown[] = [];
    const context = vm.createContext({ parent: { postMessage: (message: unknown) => said.push(message) }, location: { href: "http://x/mini-app.html" }, URL, addEventListener() {} }, { codeGeneration: { strings } });
    const classes = ["MessagePort", "Element", "HTMLElement", "ShadowRoot", "Document", "Range", "DOMImplementation", "CustomElementRegistry", "DOMParser", "HTMLFormElement"];
    vm.runInContext(`window = globalThis; ${classes.map((name) => `${name} = class {};`).join(" ")}`, context);
    vm.runInContext(code, context);
    return said;
  };
  assert.deepEqual(says(false), ["ready"]);
  assert.deepEqual(says(true), []);
});
