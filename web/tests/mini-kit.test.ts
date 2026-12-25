import assert from "node:assert/strict";
import test from "node:test";
import { lint, MAX_HTML } from "@/lib/pokapp";
import { applyAnswer, nameOf, pageFault } from "@/lib/server/mini-apps";
import { BUDGET, DOCS, MEMORY, WRITE } from "@/lib/server/mini-kit/guide";
import { ICONS } from "@/lib/server/mini-kit/icons";
import { WORDS } from "@/lib/server/mini-kit/kit";
import { changeApp, makeApp, wrongLanguage } from "@/lib/server/mini-kit/make";
import { assemble, codeFaults, codeIn, codeOf, strangers } from "@/lib/server/mini-kit/page";

const SMALL = `const s = remember({ notes: [] });\napp({ title: "Notes", emoji: "📝", color: "blue", show: () => [form({ fields: ["texte"], onSave: (v) => { s.notes.push(v); } }), list({ items: s.notes, remove: true, show: (n) => ({ title: n.texte }) })] });`;
const fenced = (code: string) => `Voilà ton app :\n\`\`\`js\n${code}\n\`\`\`\nBonne journée !`;
const fine = async () => ({ errors: [], faults: [], still: "<p>vu</p>" });
// Un modèle qui donne ces réponses, dans l'ordre, et retient ce qu'on lui a demandé.
const model = (...answers: string[]) => {
  const heard: string[] = [];
  return { heard, ask: async (_: string, text: string) => (heard.push(text), answers[Math.min(heard.length, answers.length) - 1]) };
};

test("kit : la page se monte, se relit, et passe le contrôle du catalogue", () => {
  for (const code of [BUDGET, MEMORY, SMALL]) {
    const html = assemble(code, { still: "<p>vu</p>" });
    assert.equal(codeOf(html), code);
    assert.equal(pageFault(html), null);
    assert.deepEqual(lint(html).filter((f) => f.level === "block"), []);
    assert.ok(html.length < MAX_HTML / 2);
  }
  assert.deepEqual(nameOf(assemble(BUDGET), "x.html"), { name: "Mon budget", icon: "💰" });
  // Un titre ne peut pas devenir une balise.
  assert.ok(!assemble('app({ title: "<img src=x>", show: () => [] })').includes("<title><img"));
  // Seulement les icônes dont l'app se sert.
  assert.ok(!assemble(SMALL).includes('"rocket":'));
  assert.equal(codeOf("<html><body>une vieille page</body></html>"), null);
});

test("kit : le mode d'emploi ne promet que ce qui existe", () => {
  const named = [...DOCS.matchAll(/(?<![\w.])([a-z][A-Za-z]+)\(/g)].map((m) => m[1]).filter((w) => !["show", "champ"].includes(w));
  assert.deepEqual(named.filter((w) => !WORDS.includes(w)), []);
  for (const code of [BUDGET, MEMORY]) {
    assert.deepEqual(codeFaults(code), []);
    assert.deepEqual(strangers(code), []);
    for (const [, icon] of code.matchAll(/icon: "([^"]+)"/g)) assert.ok(icon in ICONS, icon);
  }
  // Assez court pour un petit modèle.
  assert.ok(WRITE.length < 24_000, String(WRITE.length));
});

test("kit : le code dans la réponse, et ce qui cloche dedans", () => {
  assert.equal(codeIn(fenced(SMALL)), SMALL);
  assert.equal(codeIn(`<think>\`\`\`js\nnon\n\`\`\`</think>${SMALL}`), SMALL);
  assert.equal(codeIn(`\`\`\`js\n${SMALL}`), SMALL);
  assert.match(codeFaults("const a = {;")[0], /ligne 1/);
  assert.match(codeFaults("<!doctype html><p>x</p>")[0], /HTML/);
  assert.match(codeFaults(`${SMALL}</script><script>`)[0], /balise/);
  assert.match(codeFaults("const s = remember({});").join(), /Il manque app/);
  assert.match(codeFaults(`${SMALL}\nlocalStorage.setItem("a", 1)`).join(), /remember/);
  // Le même mot dans un texte n'est pas du code.
  assert.deepEqual(codeFaults(SMALL.replace("Notes", "fetch( et localStorage")), []);
  assert.deepEqual(strangers(`${SMALL}\nconst o = { onTap(x) { aide(x); } }; function aide(y) {} (cb => cb())(aide); inconnue(3);`), ["La fonction inconnue() n'existe pas : ni dans le kit, ni dans ton code."]);
  // Un texte piégé ne bloque pas le serveur.
  const start = Date.now();
  for (const piece of ["/*", '"', "a(", "```\n", "<think>", "\\"]) codeFaults(codeIn(piece.repeat(20_000)));
  strangers("a(".repeat(25_000));
  assert.ok(Date.now() - start < 3000);
});

test("kit : chaque faute est renvoyée au modèle, et un détail ne bloque pas tout", async () => {
  const steps: string[] = [];
  const slow = model("Bien sûr ! Quelle couleur veux-tu ?", fenced("const a = {;"), fenced(SMALL));
  const html = await makeApp("Notes", "noter mes idées", slow.ask, fine, (step) => steps.push(step));
  assert.equal(codeOf(html), SMALL);
  assert.match(html, /<main id="root"><p>vu<\/p>/);
  assert.match(slow.heard[2], /ne se lit pas/);
  assert.deepEqual(steps, ["write", "try", "fix", "try", "fix", "try"]);

  // Sans navigateur : le code est lu, et une fonction inventée est signalée.
  const blind = model(fenced(`${SMALL}\nafficherGraphique();`), fenced(SMALL));
  assert.equal(codeOf(await makeApp("Notes", "x", blind.ask, async () => null)), SMALL);
  assert.match(blind.heard[1], /afficherGraphique/);

  // Elle marche : il relit ce qu'elle affiche, et sa correction n'est prise que si elle marche aussi.
  const seen = async () => ({ ...(await fine()), seen: "Écran : Score final" });
  const again = SMALL.replace('"Notes"', '"Mes notes"');
  for (const [answer, kept] of [["OK", SMALL], [fenced(again), again], [fenced("app({"), SMALL], [fenced(SMALL).slice(0, -30), SMALL]]) {
    const { heard, ask } = model(fenced(SMALL), answer);
    assert.equal(codeOf(await makeApp("Notes", "x", ask, seen)), kept);
    assert.match(heard[1], /Score final/);
  }

  // Elle marche mais dépasse : une correction demandée, puis on la donne.
  const wide = model(fenced(SMALL));
  await makeApp("Notes", "x", wide.ask, async () => ({ errors: [], faults: ["trop large"], still: "" }));
  assert.equal(wide.heard.length, 3);
  await assert.rejects(makeApp("Notes", "x", model(fenced(SMALL)).ask, async () => ({ errors: ["boum"], faults: [], still: "" })), /boum/);
});

test("kit : une app demandée en anglais n'arrive pas en français", async () => {
  const goal = "tick my daily habits and see how many days in a row I have kept going";
  assert.ok(wrongLanguage(goal, BUDGET));
  assert.ok(!wrongLanguage("suivre mon budget et voir ce qu'il me reste ce mois-ci", BUDGET));
  assert.ok(!wrongLanguage(goal, 'app({ title: "Daily habits", note: "Add one for today, then tick it in the list" })'));
  const heard = model(fenced(BUDGET), fenced(SMALL));
  assert.equal(codeOf(await makeApp("Habits", goal, heard.ask, fine)), SMALL);
  assert.match(heard.heard[1], /not in French/);
});

test("kit : changer une app garde ses données", async () => {
  const html = assemble(SMALL);
  const data = { app: JSON.stringify({ notes: [{ texte: "secret" }] }) };
  const better = SMALL.replace('"Notes"', '"Mes notes"');
  assert.equal(codeOf(await changeApp(html, "Notes", "renomme", data, model(fenced(better)).ask, applyAnswer, fine)), better);
  // Le modèle ne voit que le code de l'app : ni le kit, ni ce que la personne y a écrit.
  const lost = model(fenced(SMALL.replaceAll("notes", "idees")), fenced(better));
  await changeApp(html, "Notes", "renomme", data, lost.ask, applyAnswer, fine);
  assert.match(lost.heard[1], /« notes » a disparu/);
  assert.ok(!lost.heard.join().includes("secret") && !lost.heard.join().includes("createElementNS"));
  // Essayée aussi avec les vraies données.
  const seen: unknown[] = [];
  await changeApp(html, "Notes", "renomme", data, model(fenced(better)).ask, applyAnswer, async (_, kept) => (seen.push(kept), fine()));
  assert.deepEqual(seen, [undefined, data]);
  await assert.rejects(changeApp(html, "Notes", "x", data, model(fenced(SMALL)).ask, applyAnswer, fine), /Rien n'a changé/);
});
