import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeConfig } from "@/lib/agents";
import { insertAgent } from "@/lib/server/agents";
import { decideApproval } from "@/lib/server/approvals";
import { db } from "@/lib/server/db";
import { deedsPrompt, listDeeds, undoDeed } from "@/lib/server/deeds";
import { createDevice, poll, receive } from "@/lib/server/devices";
import { inLang } from "@/lib/server/lang";
import { publicApproval, runTool } from "@/lib/server/tools";
import { didText, readTrial, safeName, shortMove, trialLines, undoWords } from "@/lib/trial";

const TRIAL = { tried: true, undoable: true, finished: true, deleted: { count: 2, names: ["~/Docs/secret-de-sam.txt"] }, moved: { count: 1, names: [["~/a", "~/b"]] }, changed: { count: 0 }, created: {}, outside: [], more: "inconnu" };
const KEPT = { id: 42, whole: true, did: { deleted: 2, moved: 1, changed: 0, created: 0 } };

let n = 0;
// Un compte, son Pok, et un faux Pokko Nest qui répond ce qu'on lui dit, dans l'ordre.
async function pc(state: any = { mode: "ask", features: ["file_get", "file_put"] }) {
  const id = Number(db().prepare("INSERT INTO users (email, name, salt, hash, created_at, role) VALUES (?, 'Sam', '', '', 0, 'user')").run(`trial${++n}@example.com`).lastInsertRowid);
  const nest = createDevice(id, "Mon PC", "linux");
  const agent = insertAgent(id, sanitizeConfig({ name: "Pip", computer: true }));
  db().prepare("UPDATE agents SET config = json_set(config, '$.computerId', ?) WHERE id = ?").run(nest.id, agent);
  const row: any = db().prepare("SELECT * FROM agents WHERE id = ?").get(agent);
  const user = { id, name: "Sam", role: "user" };
  await poll(nest.id, { ...state, hello: true }, new AbortController().signal);
  const jobs: any[] = [];
  const serve = async (...answers: any[]) => {
    for (const answer of answers) {
      const job: any = await poll(nest.id, state, AbortSignal.timeout(3000));
      jobs.push(job);
      receive(nest.id, job.id, answer);
    }
  };
  const use = async (name: string, args: any, answers: any[], more: any = {}): Promise<any> => {
    const served = serve(...answers);
    const done = await runTool({ name, arguments: JSON.stringify(args) }, { user, row, config: JSON.parse(row.config), via: "web", ...more });
    await served;
    return done;
  };
  const accept = async (approval: any, ...answers: any[]) => {
    const served = serve(...answers);
    await decideApproval(user, approval.id, true);
    await served;
    return publicApproval(db().prepare("SELECT * FROM approvals WHERE id = ?").get(approval.id));
  };
  return { id, user, row, nest, agent, jobs, serve, use, accept };
}

test("essai : montré à l'utilisateur, jamais au modèle, et il ne peut pas l'inventer", async () => {
  const h = await pc();
  const asked = await h.use("computer_run", { command: "rm -r Docs", trial: { finished: true } }, [{ verdict: "ask", trial: TRIAL }]);
  assert.equal(asked.approval.trial.deleted.count, 2);
  assert.equal(asked.approval.trial.more, undefined);
  assert.doesNotMatch(asked.result, /secret-de-sam/);
  const lines = asked.approval.details.filter(([name]) => name === "Essai").map(([, v]) => v);
  assert.deepEqual(lines.slice(0, 2), ["Supprime 2 fichiers : ~/Docs/secret-de-sam.txt", "Déplace 1 élément : ~/a → b"]);
  // La carte ne promet jamais que ce sera pareil pour de vrai.
  assert.match(lines[2], /pour de vrai le résultat peut être différent/);
  assert.match(lines[3], /défaire.*7 jours/);
  for (const line of lines) assert.notEqual(inLang("en", line), line, `à traduire : ${line}`);
  assert.equal(inLang("en", lines[0]), "Deletes 2 files: ~/Docs/secret-de-sam.txt");
  // Un Nest plus ancien, un autre système, un essai trop long : la carte d'avant.
  const plain = await h.use("computer_run", { command: "make" }, [{ verdict: "ask" }]);
  assert.equal(plain.approval.trial, undefined);
  assert.deepEqual(plain.approval.details, [["Ordinateur", "Mon PC"], ["Commande", "make"]]);
});

test("essai : une commande modifiée avant l'accord perd l'essai de l'ancienne", async () => {
  const h = await pc();
  const asked = await h.use("computer_run", { command: "ls" }, [{ verdict: "ask", trial: { ...TRIAL, deleted: { count: 0 }, moved: { count: 0 } } }]);
  const served = h.serve({ output: "", code: 0 });
  await decideApproval(h.user, asked.approval.id, true, { command: "rm -r Docs" });
  await served;
  const row: any = db().prepare("SELECT * FROM approvals WHERE id = ?").get(asked.approval.id);
  assert.equal(publicApproval(row).trial, undefined);
  assert.doesNotMatch(row.args, /Essai/);
});

test("fichiers du PC : un seul « Défaire », avec le même journal que le reste", async () => {
  const h = await pc();
  const asked = await h.use("computer_run", { command: "rm -r Docs" }, [{ verdict: "ask", trial: TRIAL }]);
  await h.accept(asked.approval, { output: "", code: 0, undo: KEPT });
  const [deed] = listDeeds(h.id);
  assert.deepEqual([deed.text, deed.undoable, deed.files, deed.note, deed.approvalId], ["Fichiers : 2 supprimés, 1 déplacé", true, true, null, asked.approval.id]);
  assert.equal(inLang("en", deed.text), "Files: 2 deleted, 1 moved");
  // Le bouton : c'est l'accord de l'utilisateur, jamais un ordre tapé à distance.
  let served = h.serve({ output: "Défait.", undone: true, left: [] });
  assert.equal((await undoDeed(h.id, deed.id)).note, null);
  await served;
  const job = h.jobs.at(-1);
  assert.deepEqual([job.kind, job.args, job.approved, job.from], ["undo", { id: 42 }, true, undefined]);
  assert.deepEqual([listDeeds(h.id)[0].undone, listDeeds(h.id)[0].undoable], [true, false]);
  await assert.rejects(undoDeed(h.id, deed.id), /déjà défait/);
  // Sans rien de gardé (un ancien Nest, trop gros) : au journal, mais définitif.
  const other = await h.use("computer_run", { command: "du -sh Docs" }, [{ verdict: "ask" }]);
  await h.accept(other.approval, { output: "4K", code: 0 });
  assert.deepEqual([listDeeds(h.id)[0].text, listDeeds(h.id)[0].undoable], ["du -sh Docs", false]);
});

test("fichiers du PC : ce qui ne revient qu'en partie est dit, et une panne laisse réessayer", async () => {
  const h = await pc();
  // Fait sans demander (Sans limite), et arrêtée en route : au journal quand même.
  const ran = await h.use("computer_run", { command: "rm -r Docs; sleep 999" }, [{ verdict: "allow" }, { error: "Arrêtée après 120 s.", undo: { ...KEPT, whole: false } }]);
  assert.equal(ran.view.ok, false);
  let [deed] = listDeeds(h.id);
  assert.deepEqual([ran.view.deed, deed.undoable], [deed.id, true]);
  assert.match(deed.note, /Ne défait que les fichiers vus/);
  let served = h.serve({ error: "L'ordinateur est en pause." });
  await assert.rejects(undoDeed(h.id, deed.id), /pause/);
  await served;
  [deed] = listDeeds(h.id);
  assert.ok(deed.undoable && !deed.undone && deed.note);
  served = h.serve({ output: "Défait en partie.", undone: true, left: ["~/Docs/a\u202egpj.sh"] });
  const { note } = await undoDeed(h.id, deed.id);
  await served;
  assert.equal(note, "Modifié depuis, donc laissé tel quel : ~/Docs/a\ufffdgpj.sh");
  assert.deepEqual([listDeeds(h.id)[0].undone, listDeeds(h.id)[0].note], [true, note]);
  assert.match(inLang("en", note), /^Changed since then/);
});

test("« annule ça » : le même outil, et c'est Pokko Nest qui dit s'il faut demander", async () => {
  const h = await pc();
  const change = async () => {
    const asked = await h.use("computer_run", { command: "rm -r Docs" }, [{ verdict: "ask", trial: TRIAL }]);
    await h.accept(asked.approval, { output: "", code: 0, undo: KEPT });
    return listDeeds(h.id)[0].id;
  };
  let deed = await change();
  assert.match(deedsPrompt(h.id, h.agent), /Fichiers : 2 supprimés.*undo_last/);
  // Le modèle l'appelle de lui-même : une carte, et il ne choisit pas quoi défaire.
  const asked = await h.use("undo_last", { deed: 999999 }, [{ verdict: "ask" }]);
  assert.deepEqual([h.jobs.at(-1).check, asked.approval.input.deed, asked.approval.action], [true, deed, "Défaire"]);
  const before = listDeeds(h.id).length;
  const done = await h.accept(asked.approval, { output: "Défait en partie.", undone: true, left: ["~/Docs/secret-de-sam.txt"] });
  assert.deepEqual([done.status, listDeeds(h.id).length, listDeeds(h.id)[0].undone], ["approved", before, true]);
  // L'utilisateur vient de l'écrire lui-même : c'est déjà oui. Les noms restent pour lui.
  deed = await change();
  const typed = await h.use("undo_last", {}, [{ output: "Défait en partie.", undone: true, left: ["~/Docs/secret-de-sam.txt"] }], { asked: true });
  assert.equal(JSON.parse(typed.result).status, "partly_undone");
  assert.doesNotMatch(typed.result, /secret-de-sam/);
  assert.match(typed.view.lines[1], /secret-de-sam/);
  // Refusé par l'ordinateur : rien ne part.
  await change();
  const refused = await h.use("undo_last", {}, [{ verdict: "deny", error: "L'ordinateur est en mode Plan." }]);
  assert.match(refused.result, /mode Plan/);
  assert.ok(listDeeds(h.id)[0].undoable);
});

test("défaire : seulement ses propres actions, sur son propre ordinateur", async () => {
  const [a, b] = [await pc(), await pc()];
  const asked = await a.use("computer_run", { command: "rm -r Docs" }, [{ verdict: "ask", trial: TRIAL }]);
  await a.accept(asked.approval, { output: "", code: 0, undo: KEPT });
  const deed = listDeeds(a.id)[0].id;
  await assert.rejects(undoDeed(b.id, deed), /plus dans le journal/);
  // Un autre Pok du même compte ne défait pas ce que celui-ci a fait.
  const other = insertAgent(a.id, sanitizeConfig({ name: "Zoé", computer: true }));
  const row: any = db().prepare("SELECT * FROM agents WHERE id = ?").get(other);
  const said = await runTool({ name: "undo_last", arguments: "{}" }, { user: a.user, row, config: JSON.parse(row.config), via: "web" });
  assert.match(String(said.result), /rien à défaire/);
  // Retiré du compte : on le dit, sans rien envoyer.
  db().prepare("DELETE FROM devices WHERE id = ?").run(a.nest.id);
  await assert.rejects(undoDeed(a.id, deed), /plus relié/);
  // Passé en mode Plan : même un clic ne change rien sur le PC.
  const plan = await pc({ mode: "plan", features: [] });
  const id = Number(db().prepare("INSERT INTO deeds (user_id, agent_id, tool, label, text, undo, created_at) VALUES (?, ?, 'computer_run', 'Commande', 'x', ?, ?)").run(plan.id, plan.agent, JSON.stringify([{ do: "files", computer: plan.nest.id, id: 1, whole: true }]), Date.now()).lastInsertRowid);
  await assert.rejects(undoDeed(plan.id, id), /mode Plan/);
});

test("essai : un nom de fichier ne peut pas mentir sur la carte", () => {
  assert.equal(safeName("photo\u202egpj.exe"), "photo\ufffdgpj.exe");
  assert.equal(safeName("a\nSupprime 0 fichier"), "a\ufffdSupprime 0 fichier");
  assert.equal(safeName("vide\u200b\u2066\u2028x"), "vide\ufffdx");
  const long = safeName(`~/${"x".repeat(300)}/cles.txt`);
  assert.ok(long.length < 150 && long.startsWith("~/x") && long.endsWith("/cles.txt"));
  assert.equal(safeName(`facture.pdf${" ".repeat(80)}.exe`), "facture.pdf \ufffd .exe");
  assert.equal(safeName("Été à la plage 🏖.jpg"), "Été à la plage 🏖.jpg");
  const trial = readTrial({ ...TRIAL, deleted: { count: "1e99", names: ["[clic](https://mal.example)", "קובץ.txt", 3, null, {}, "six"] }, outside: "x", finished: "true" });
  assert.deepEqual([trial.deleted.count, trial.deleted.names.length, trial.finished, trial.outside], [100_000, 5, false, []]);
  const [line, , unseen] = trialLines(trial);
  assert.match(line, /^Supprime plus de 100 000 fichiers : \[clic\] \(https/);
  assert.ok(line.includes("\u2068קובץ.txt\u2069"));
  assert.match(unseen, /pas pu tout voir/);
  assert.equal(inLang("en", line).startsWith("Deletes more than 100,000 files: "), true);
  for (const odd of [null, "x", 3]) assert.equal(readTrial(odd), null);
  assert.deepEqual(readTrial({}).deleted, { count: 0, names: [] });
});

test("essai : en court, et ce qu'on pourra défaire", () => {
  assert.deepEqual(shortMove(["~/Images/plage.jpg", "~/Images/Mer/plage.jpg"]), ["~/Images/plage.jpg", "Mer/"]);
  assert.deepEqual(shortMove(["~/Images/plage.jpg", "~/Docs/mer.jpg"]), ["~/Images/plage.jpg", "~/Docs/mer.jpg"]);
  assert.match(undoWords(readTrial(TRIAL)), /^Tu pourras défaire ces changements/);
  assert.match(undoWords(readTrial({ ...TRIAL, outside: ["/mnt/usb"] })), /pas le reste/);
  assert.match(undoWords(readTrial({ ...TRIAL, undoable: false })), /ne pourras pas/);
  assert.equal(undoWords(readTrial({ tried: true, finished: true, undoable: true })), null);
  assert.deepEqual([didText({ deleted: 1, created: 3 }), didText({}), didText(null)], ["Fichiers : 1 supprimé, 3 créés", "", ""]);
  assert.equal(inLang("en", "Fichiers : 1 supprimé, 3 créés"), "Files: 1 deleted, 3 created");
});

test("un terrier est au Pok : rien n'y est gardé, même s'il le prétend", async () => {
  const h = await pc();
  db().prepare("UPDATE devices SET platform = 'burrow' WHERE id = ?").run(h.nest.id);
  const ran = await h.use("computer_write", { path: "~/a", content: "x" }, [{ verdict: "allow" }, { output: "écrit", undo: KEPT }]);
  assert.equal(ran.view.deed, undefined);
});
