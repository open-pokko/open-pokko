// Les mini-apps dans un vrai navigateur. Un fichier à part, car c'est le plus long : Node les lance par ordre alphabétique, il part en premier.
import assert from "node:assert/strict";
import test from "node:test";
import { executable } from "@/lib/server/browser";
import { BUDGET, MEMORY } from "@/lib/server/mini-kit/guide";
import { assemble } from "@/lib/server/mini-kit/page";
import { tryApp, visit, type Trial } from "@/lib/server/mini-kit/trial";

const SMALL = `const s = remember({ notes: [] });\napp({ title: "Notes", emoji: "📝", color: "blue", show: () => [form({ fields: ["texte"], onSave: (v) => { s.notes.push(v); } }), list({ items: s.notes, remove: true, show: (n) => ({ title: n.texte }) })] });`;

test("kit : les apps d'exemple marchent dans un vrai navigateur, et une app cassée est attrapée", { skip: !process.env.CI && !executable() }, async (t) => {
  const quiz = `const s = remember({ n: 0 });\napp({ title: "Quiz", emoji: "🌍", color: "blue", show: () => [quiz({ questions: ["Paris", "Rome", "Madrid", "Berlin", "Oslo"].map((x) => ({ question: "Où est " + x + " ?", answer: x })) })] });`;
  const broken = SMALL.replace("title: n.texte", "title: n.texte, value: n.prix.toFixed(2)").replace("remove: true", "remove: true, zoom: 3");
  const odd = SMALL.replace("title: n.texte", "title: n.texte, note: n.rien + 1");
  // Un panneau ouvert en dessinant se rouvrirait sans fin.
  const loop = SMALL.replace("show: () => [", 'show: () => [s.notes.length > 0 && sheet({ title: "Encore", show: () => [] }), ');
  // `tryApp` n'ouvre qu'un navigateur à la fois, pour ménager un petit serveur. Ici trois files avancent ensemble, dont la sienne.
  // Le premier démarrage de Chrome lit tout sur le disque : jusqu'à 12 s sur GitHub, et l'app renonce à 15. Le suivant prend moins d'une seconde.
  const oneByOne = async (open: typeof visit, codes: string[]) => {
    const seen = [];
    for (const code of codes) seen.push((await open(assemble(code), {})) ?? (process.env.CI ? await open(assemble(code), {}) : null));
    return seen;
  };
  const trials = (await Promise.all([oneByOne(tryApp, [BUDGET, broken]), oneByOne(visit, [MEMORY, quiz]), oneByOne(visit, [odd, loop])])).flat();
  if (!trials[0] && !process.env.CI) return t.skip("le navigateur ne démarre pas ici");
  // Sur GitHub, sans navigateur il échoue : sauté sans bruit, personne ne verrait qu'il ne tourne plus.
  assert.ok(trials.every(Boolean), "le navigateur ne démarre pas : voir POKKO_BROWSER_PATH");
  const [budget, faulty, memory, asked, strange, endless] = trials as Trial[];
  for (const trial of [budget, memory, asked]) assert.deepEqual([...trial.errors, ...trial.faults], []);
  for (const trial of [budget, memory]) assert.match(trial.still, /<h1>/);
  assert.match(asked.seen!, /Question 1 sur 5/);
  assert.match(faulty.errors.join("\n"), /« zoom »/);
  assert.match(faulty.errors.join("\n"), /toFixed.*ligne 2/s);
  assert.match(strange.faults.join(), /NaN/);
  assert.match(endless.errors.join(), /jamais dans show/);
});
