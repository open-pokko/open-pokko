import { db, logActivity } from "./db";
import { quiet } from "./nothing";

// L'historique des conversations : ce que l'app charge, ce qu'elle retrouve, ce qu'elle remplace.

const SPOKEN = "kind IN ('message', 'reply')";
// Au-delà, « Voir les messages précédents » va chercher la suite.
const RECENT = 200;
const PER_POK = 20;
// Un saut vers un très vieux message charge tout ce qui suit, dans cette limite.
const MAX_JUMP = 2000;
const CONTEXT = 8;

const shape = (r: any) => ({ id: r.id, agentId: r.agent_id, time: r.created_at, ...JSON.parse(r.data) });

// Ce qu'un Pok a fait seul sans rien avoir à dire ne s'affiche pas, la consigne non plus. Ces lignes ne s'écrivent
// plus (voir nothing.ts) : il en reste d'avant. `rows` : de la plus ancienne à la plus récente.
const ALONE = ["hook", "mission", "workflow", "initiative"];
function worthShowing(rows: any[]) {
  const hidden = new Set<number>();
  const last = new Map<string, any>();
  for (const m of rows) {
    if (m.from === "agent" && ALONE.includes(m.via) && quiet(m)) {
      hidden.add(m.id);
      const asked = last.get(m.agentId);
      if (asked?.from === "user" && asked.via === m.via) hidden.add(asked.id);
    }
    last.set(m.agentId, m);
  }
  return hidden.size ? rows.filter((m) => !hidden.has(m.id)) : rows;
}

// Les derniers messages, et au moins les derniers de chaque Pok : une conversation calme ne paraît jamais vide.
// Les numéros d'abord, Pok par Pok, lus dans l'index seul ; le contenu ensuite, pour ceux qu'on garde.
export function recentMessages(userId: number) {
  const latest = db().prepare(`SELECT id FROM activity WHERE user_id = ? AND agent_id = ? AND ${SPOKEN} ORDER BY id DESC LIMIT ${RECENT}`);
  const poks = Object.keys(firstMessages(userId)).map((id) => latest.all(userId, id).map((r: any) => r.id as number));
  const kept = [...poks.flat().sort((a, b) => b - a).slice(0, RECENT), ...poks.flatMap((ids) => ids.slice(0, PER_POK))];
  return worthShowing(db().prepare("SELECT id, agent_id, created_at, data FROM activity WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").all(JSON.stringify(kept)).map(shape));
}

// Le tout premier message de chaque conversation : l'app sait s'il en reste à charger.
// Redemandé toutes les 5 s : on saute d'un Pok au suivant dans l'index, au lieu de relire tous les messages.
const FIRST = `
  WITH RECURSIVE poks(kind, id) AS (
    SELECT value, (SELECT MIN(agent_id) FROM activity WHERE user_id = :user AND kind = value) FROM json_each('["message", "reply"]')
    UNION ALL
    SELECT kind, (SELECT MIN(agent_id) FROM activity WHERE user_id = :user AND kind = poks.kind AND agent_id > poks.id) FROM poks WHERE id IS NOT NULL
  )
  SELECT id AS agent_id, MIN((SELECT MIN(id) FROM activity WHERE user_id = :user AND kind = poks.kind AND agent_id = poks.id)) AS id
  FROM poks WHERE id IS NOT NULL GROUP BY poks.id`;
export const firstMessages = (userId: number) => Object.fromEntries(db().prepare(FIRST).all({ user: userId }).map((r: any) => [r.agent_id, r.id]));

// Les messages d'avant `before` : une page, ou tout depuis `from` (avec un peu de contexte).
export function olderMessages(userId: number, agentId: string, before: number, from?: number) {
  const where = `user_id = ? AND agent_id = ? AND ${SPOKEN} AND id < ?`;
  if (!from) return worthShowing(db().prepare(`SELECT * FROM activity WHERE ${where} ORDER BY id DESC LIMIT 50`).all(userId, agentId, before).reverse().map(shape));
  const start: any = db().prepare(`SELECT MIN(id) AS id FROM (SELECT id FROM activity WHERE ${where} ORDER BY id DESC LIMIT ${CONTEXT})`).get(userId, agentId, from);
  return worthShowing(db().prepare(`SELECT * FROM activity WHERE ${where} AND id >= ? ORDER BY id DESC LIMIT ${MAX_JUMP}`).all(userId, agentId, before, start.id ?? from).reverse().map(shape));
}

// ── Sujets ── Une ligne « topic » dans l'activité : tout ce qui la précède n'est plus envoyé au modèle.
const lastOf = (userId: number, agentId: string, kinds: string) => (db().prepare(`SELECT MAX(id) AS id FROM activity WHERE user_id = ? AND agent_id = ? AND ${kinds}`).get(userId, agentId) as any).id ?? 0;
export const topicStart = (userId: number, agentId: string): number => lastOf(userId, agentId, "kind = 'topic'");

export const listTopics = (userId: number) =>
  db().prepare("SELECT id, agent_id AS agentId FROM activity WHERE user_id = ? AND kind = 'topic' ORDER BY id DESC LIMIT 200").all(userId).map((r) => ({ ...r }));

export function startTopic(userId: number, agentId: string) {
  const spoken = lastOf(userId, agentId, SPOKEN);
  // Rien à oublier, ou déjà fait.
  if (spoken && topicStart(userId, agentId) < spoken) logActivity(userId, agentId, "topic");
}

export function undoTopic(userId: number, agentId: string) {
  const start = topicStart(userId, agentId);
  if (!start || start < lastOf(userId, agentId, SPOKEN)) return false;
  return db().prepare("DELETE FROM activity WHERE id = ?").run(start).changes > 0;
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

// Cherche tous les mots, sans tenir compte des accents. Du plus récent au plus ancien.
export function searchMessages(userId: number, query: string, { agentId, limit = 10, keep = () => true }: { agentId?: string; limit?: number; keep?: (row: any, data: any) => boolean } = {}) {
  const words = plain(query).split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  const found = [];
  // NOT INDEXED : la table est déjà dans l'ordre, on s'arrête dès qu'on a trouvé, sans tout trier d'abord.
  const rows = db().prepare(`SELECT id, agent_id, kind, created_at, data FROM activity NOT INDEXED WHERE user_id = ? AND ${SPOKEN} ${agentId ? "AND agent_id = ?" : ""} ORDER BY id DESC`);
  for (const r of rows.iterate(userId, ...(agentId ? [agentId] : [])) as Iterable<any>) {
    const data = JSON.parse(r.data);
    const text = String(data.said ?? data.text ?? "");
    const flat = plain(text);
    if (!words.every((w) => flat.includes(w)) || !keep(r, data)) continue;
    found.push({ id: r.id, agentId: r.agent_id, time: r.created_at, kind: r.kind, by: data.agent ?? null, text, at: Math.max(0, flat.indexOf(words[0])) });
    if (found.length >= limit) break;
  }
  return found;
}

// Toute la conversation en Markdown, pour la garder ou la partager.
export function transcript(userId: number, agentId: string) {
  const rows = db().prepare(`SELECT * FROM activity WHERE user_id = ? AND agent_id = ? AND ${SPOKEN} ORDER BY id`).all(userId, agentId) as any[];
  if (!rows.length) return null;
  const agent: any = db().prepare("SELECT config FROM agents WHERE id = ?").get(agentId);
  const user: any = db().prepare("SELECT name, lang FROM users WHERE id = ?").get(userId);
  const name = agent ? JSON.parse(agent.config).name : "Pok";
  const date = new Intl.DateTimeFormat(user.lang === "en" ? "en-GB" : "fr-FR", { dateStyle: "long", timeStyle: "short" });
  const parts = rows.map((r) => {
    const m = JSON.parse(r.data);
    const who = r.kind === "reply" ? name : m.agent ?? user.name;
    const files = [...(m.files ?? []), ...(m.tools ?? []).map((tool) => tool.file).filter(Boolean)].map((f) => `📎 ${f.name}`);
    return [`**${who}** · ${date.format(r.created_at)}`, m.said ?? m.text, m.error && `> ⚠️ ${m.error}`, ...files].filter(Boolean).join("\n\n");
  });
  return { name, text: `# ${name}\n\n${parts.join("\n\n---\n\n")}\n` };
}

// La question que l'on réécrit : seulement la dernière de la conversation, et seulement la sienne.
export function replaceable(userId: number, agentId: string, id: number) {
  const last: any = db().prepare("SELECT id, data FROM activity WHERE user_id = ? AND agent_id = ? AND kind = 'message' ORDER BY id DESC LIMIT 1").get(userId, agentId);
  // Un nouveau sujet a commencé depuis : on ne touche plus à l'ancien.
  if (!last || last.id !== id || topicStart(userId, agentId) > id) return null;
  const data = JSON.parse(last.data);
  return data.agent || data.via || data.outsider !== undefined ? null : data;
}

// Efface cette question et sa réponse, avec les fichiers écrits et les demandes restées sans réponse.
export function forgetFrom(userId: number, agentId: string, id: number) {
  const where = `user_id = ? AND agent_id = ? AND ${SPOKEN} AND id >= ?`;
  for (const r of db().prepare(`SELECT data FROM activity WHERE ${where}`).all(userId, agentId, id) as any[]) {
    const data = JSON.parse(r.data);
    for (const approval of data.approvals ?? []) db().prepare("UPDATE approvals SET status = 'rejected' WHERE id = ? AND user_id = ? AND status = 'pending'").run(approval, userId);
    for (const tool of data.tools ?? []) if (tool.file) db().prepare("DELETE FROM files WHERE id = ? AND user_id = ?").run(tool.file.id, userId);
  }
  db().prepare(`DELETE FROM activity WHERE ${where}`).run(userId, agentId, id);
}

// Une ligne par action sur un an : sert à calculer les stats dans le fuseau du navigateur. Des milliers de lignes, que
// seules quelques pages regardent : elles se demandent à part (/api/activity).
export function yearLog(userId: number) {
  const since = Date.now() - 366 * 864e5;
  const log = db().prepare("SELECT kind, agent_id AS agentId, created_at AS time, CASE WHEN kind = 'tokens' THEN data END AS data FROM activity WHERE user_id = ? AND kind != 'topic' AND created_at > ?").all(userId, since);
  return log.map(({ data, ...action }: any) => {
    if (!data) return action;
    const { total: tokens, input, output, model } = JSON.parse(data);
    return { ...action, tokens, input, output, model };
  });
}
