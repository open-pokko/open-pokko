import assert from "node:assert/strict";
import { test } from "node:test";
import { askedFor, brokenPromise, expected } from "@/lib/server/promises";

// [ce qu'on demande, ce que le Pok répond, la promesse en l'air]
const CAUGHT: [string, string, string][] = [
  ["Rappelle-moi d'appeler le garage à 18h", "C'est noté ! Je te le rappellerai à 18 h.", "reminder"],
  ["rappelle moi dans 2 heures de sortir le linge", "Rappel créé pour dans deux heures ✅", "reminder"],
  ["Tu peux me mettre un rappel pour le dentiste jeudi ?", "J'ai bien programmé ton rappel pour jeudi.", "reminder"],
  ["Fais-moi penser à racheter du café", "Noté, je te ferai signe demain matin.", "reminder"],
  ["Rappelle-moi le rendez-vous de demain", "C'est fait. Autre chose ?", "reminder"],
  ["Remind me to call mum tomorrow at 9", "Done! I'll remind you tomorrow at 9.", "reminder"],
  ["Set a reminder for the dentist", "Your reminder has been set.", "reminder"],
  ["Retiens que je suis végétarien", "C'est noté, je m'en souviendrai.", "memory"],
  ["Note que mon chat s'appelle Biscuit", "J'ai bien retenu : Biscuit.", "memory"],
  ["Remember that I hate coriander", "Got it, I'll keep that in mind.", "memory"],
  ["Ajoute du pain et du lait à ma liste", "J'ai ajouté le pain et le lait à ta liste.", "todo"],
  ["Mets « rendre le livre » sur la liste de choses à faire", "C'est fait !", "todo"],
  ["Add milk to my shopping list", "All set, I added milk to your list.", "todo"],
  ["Tous les matins à 8h, résume-moi les nouvelles", "Parfait, je t'enverrai un résumé tous les matins à 8 h.", "mission"],
  ["Every Monday, send me a plan for the week", "Sure, I'll send you a plan every Monday.", "mission"],
];

// Ce qui y ressemble, et qu'il ne faut pas relancer.
const FINE: [string, string][] = [
  ["Rappelle-moi ce qu'on a dit hier", "C'est noté : hier, on parlait du jardin."],
  ["Rappelle-moi comment on fait une béchamel", "Du beurre, de la farine, du lait. C'est fait en dix minutes."],
  ["Remind me what the capital of Peru is", "Got it: Lima."],
  ["Rappelle-moi d'appeler le garage", "C'est noté. À quelle heure ?"],
  ["Rappelle-moi d'appeler le garage", "Je peux créer un rappel si tu veux : pour quand ?"],
  ["Rappelle-moi d'appeler le garage", "Je n'ai pas pu créer le rappel : il me faut une heure."],
  ["J'ai un rappel prévu demain ?", "Oui, ton rappel est programmé pour 9 h."],
  ["Tu te souviens de mon chat ?", "Oui, Biscuit. C'est noté depuis longtemps."],
  ["Ajoute Léa à la liste des invités du texte", "C'est fait, j'ai ajouté Léa à la liste."],
  ["Je cours tous les matins", "C'est noté, bravo !"],
  ["Bonjour", "C'est fait pour toi !"],
  ["Quel temps fait-il ?", "Il pleuvra à 18 h, je te préviendrai."],
];

test("parole tenue : une promesse en l'air se voit, en français et en anglais", () => {
  for (const [asked, said, kind] of CAUGHT) assert.equal(brokenPromise(askedFor(asked), said, [])?.kind, kind, `${asked} → ${said}`);
});

test("parole tenue : un Pok honnête n'est jamais relancé", () => {
  for (const [asked, said] of FINE) assert.equal(brokenPromise(askedFor(asked), said, []), null, `${asked} → ${said}`);
});

test("parole tenue : l'outil a tenu la promesse, ou a échoué", () => {
  const wanted = askedFor("Rappelle-moi d'appeler le garage à 18h");
  const said = "C'est noté, rappel créé !";
  assert.equal(brokenPromise(wanted, said, [{ name: "set_reminder", ok: true }]), null);
  assert.equal(brokenPromise(wanted, said, [{ name: "google__create_event", ok: true }]), null);
  // Une recherche ne crée pas de rappel ; un outil qui a échoué non plus.
  assert.deepEqual(brokenPromise(wanted, said, [{ name: "web_search", ok: true }]), { kind: "reminder", tool: "set_reminder", failed: false });
  assert.equal(brokenPromise(wanted, said, [{ name: "set_reminder", ok: false }])?.failed, true);
  // Deux demandes, une seule tenue.
  const both = askedFor("Ajoute du pain à ma liste et rappelle-moi d'y aller à 18h");
  assert.equal(brokenPromise(both, "C'est fait !", [{ name: "todo", ok: true }])?.kind, "reminder");
});

test("parole tenue : la demande d'avant compte encore, sauf si elle est faite", () => {
  const asked = "Rappelle-moi d'appeler le garage";
  assert.deepEqual(expected("À 18h", { asked, steps: [] }), ["reminder"]);
  assert.deepEqual(expected("À 18h", { asked, steps: [{ name: "set_reminder", ok: true }] }), []);
  assert.deepEqual(expected("Merci !", { asked, steps: [] }), []);
  assert.deepEqual(expected("À 18h"), []);
});
