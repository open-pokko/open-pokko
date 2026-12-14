import * as webpush from "web-push";
import { db, getSetting, setSetting } from "./db";
import { say } from "./lang";
import { decrypt, encrypt } from "./secret";

// Notifications sur les appareils de l'utilisateur, même l'app fermée (Web Push).
// Le contenu est chiffré pour l'appareil : le service du navigateur (Google, Mozilla, Apple…) ne peut pas le lire.

// L'adresse d'envoi vient du navigateur : on n'écrit qu'aux services connus, jamais ailleurs sur le réseau.
const SERVICES = [/(^|\.)googleapis\.com$/, /^jmt17\.google\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
const MAX_DEVICES = 10;

type Note = { title: string; body: string; agentId?: string; group?: string; tag?: string };

function keys() {
  const saved = getSetting("vapid", null);
  if (saved) return { publicKey: saved.publicKey, privateKey: decrypt(saved.privateKey) };
  const fresh = webpush.generateVAPIDKeys();
  setSetting("vapid", { publicKey: fresh.publicKey, privateKey: encrypt(fresh.privateKey) });
  return fresh;
}

export const publicKey = () => keys().publicKey;

const devices = (userId: number): any[] => db().prepare("SELECT endpoint, data FROM push_devices WHERE user_id = ? ORDER BY created_at DESC").all(userId);
export const hasDevice = (userId: number, endpoint: string) => devices(userId).some((d) => d.endpoint === endpoint);
export const removeDevice = (userId: number, endpoint: string) => db().prepare("DELETE FROM push_devices WHERE user_id = ? AND endpoint = ?").run(userId, endpoint);

export function addDevice(userId: number, subscription: any) {
  let url: URL;
  try {
    url = new URL(subscription?.endpoint);
  } catch {
    throw new Error("Abonnement illisible.");
  }
  if (url.protocol !== "https:" || url.port || !SERVICES.some((s) => s.test(url.hostname))) throw new Error("Le service de notifications de ce navigateur n'est pas reconnu.");
  const { p256dh, auth } = subscription.keys ?? {};
  if (![p256dh, auth].every((k) => typeof k === "string" && k.length < 200)) throw new Error("Abonnement incomplet.");
  db()
    .prepare("INSERT INTO push_devices (endpoint, user_id, data, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, data = excluded.data")
    .run(url.href, userId, JSON.stringify({ endpoint: url.href, keys: { p256dh, auth } }), Date.now());
  for (const old of devices(userId).slice(MAX_DEVICES)) removeDevice(userId, old.endpoint);
}

// Markdown → une ligne lisible dans une notification.
const flat = (text: string) => text.replace(/```[\s\S]*?```/g, "").replace(/[*#`_>|]/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim().slice(0, 180);

// Renvoie le nombre d'appareils prévenus. Ne lève jamais d'erreur : prévenir ne doit rien bloquer.
export async function notify(userId: number, note: Note) {
  const list = devices(userId);
  if (!list.length) return 0;
  const payload = JSON.stringify({ ...note, body: flat(note.body) });
  const vapidDetails = { subject: "https://github.com/open-pokko/open-pokko", ...keys() };
  const sent = await Promise.all(
    list.map(async ({ endpoint, data }) => {
      try {
        await webpush.sendNotification(JSON.parse(data), payload, { vapidDetails, TTL: 12 * 3600, timeout: 10_000 });
        return true;
      } catch (error) {
        // L'appareil s'est désabonné.
        if ([404, 410].includes(error.statusCode)) removeDevice(userId, endpoint);
        else console.warn("[pokko] notification :", error.statusCode ?? "", error.message);
        return false;
      }
    }),
  );
  return sent.filter(Boolean).length;
}

// Les trois moments où un Pok a besoin de toi, ou a fini.
export const tell = {
  reminder: (userId: number, agent: { id: string; name: string }, text: string) => notify(userId, { title: say(userId, `⏰ ${agent.name} te rappelle`), body: text, agentId: agent.id }),
  mission: (userId: number, agent: { id: string; name: string }, title: string, text: string) => notify(userId, { title: `${agent.name} · ${title}`, body: text, agentId: agent.id }),
  approval: (userId: number, agent: { id: string; name: string; group?: string }, title: string) => notify(userId, { title: say(userId, `${agent.name} attend ton accord`), body: say(userId, title), agentId: agent.id, group: agent.group, tag: `approval-${agent.id}` }),
};
