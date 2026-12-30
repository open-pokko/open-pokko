import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_TYPES, sanitizeConfig, soulPrompt } from "@/lib/agents";
import { dataDir, encrypt } from "./secret";

function open() {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "pokko.db"));
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  quickWrites(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      avatar TEXT,
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      config TEXT NOT NULL,
      telegram TEXT,
      discord TEXT,
      created_at INTEGER NOT NULL,
      slack TEXT,
      teams TEXT
    );
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT,
      kind TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS activity_user ON activity(user_id, created_at);
    CREATE INDEX IF NOT EXISTS activity_kind ON activity(user_id, kind, agent_id);
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      args TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meetings (
      agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      time TEXT NOT NULL,
      topic TEXT NOT NULL,
      last_day TEXT
    );
    CREATE TABLE IF NOT EXISTS chatter (
      agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      per_day INTEGER NOT NULL,
      next_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS missions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      task TEXT NOT NULL,
      schedule TEXT NOT NULL,
      next_at INTEGER NOT NULL,
      last_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      trigger TEXT NOT NULL,
      steps TEXT NOT NULL,
      next_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      state TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS workflow_runs_workflow ON workflow_runs(workflow_id, started_at);
    CREATE TABLE IF NOT EXISTS recipes (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      params TEXT NOT NULL,
      steps TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      mime TEXT NOT NULL,
      text TEXT,
      data BLOB,
      created_at INTEGER NOT NULL
    );
    -- Les apps gardées. Pas de lien vers le Pok : le supprimer n'y touche pas. « data » en dernier : long, rarement lu.
    CREATE TABLE IF NOT EXISTS mini_apps (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT,
      maker TEXT NOT NULL,
      name TEXT NOT NULL,
      icon TEXT NOT NULL,
      file_name TEXT NOT NULL,
      rev INTEGER NOT NULL,
      origin TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mini_apps_user ON mini_apps(user_id);
    CREATE TABLE IF NOT EXISTS mini_app_versions (
      app_id TEXT NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
      n INTEGER NOT NULL,
      note TEXT NOT NULL,
      file_id TEXT,
      release INTEGER,
      created_at INTEGER NOT NULL,
      html TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (app_id, n)
    );
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      url TEXT,
      paged INTEGER NOT NULL,
      pages INTEGER NOT NULL,
      chars INTEGER NOT NULL,
      everyone INTEGER NOT NULL,
      guests INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS document_agents (
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      PRIMARY KEY (document_id, agent_id)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(text, document_id UNINDEXED, page UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS forget_passages AFTER DELETE ON documents BEGIN
      DELETE FROM passages WHERE document_id = old.id;
    END;
    CREATE TABLE IF NOT EXISTS connectors (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      catalog TEXT,
      name TEXT NOT NULL,
      config TEXT NOT NULL,
      tools TEXT NOT NULL,
      modes TEXT NOT NULL,
      agents TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS google_links (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT,
      email TEXT NOT NULL,
      data TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hooks (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      task TEXT NOT NULL,
      token TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      paused INTEGER NOT NULL DEFAULT 0,
      count INTEGER NOT NULL DEFAULT 0,
      last_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      agents TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      agent_id TEXT,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS group_messages_group ON group_messages(group_id, id);
    CREATE TABLE IF NOT EXISTS todos (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT,
      text TEXT NOT NULL,
      due TEXT,
      done_at INTEGER,
      created_at INTEGER NOT NULL
    );
    -- Le journal de ce que les Poks ont fait, et de quoi le défaire (voir deeds.ts).
    CREATE TABLE IF NOT EXISTS deeds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      tool TEXT NOT NULL,
      label TEXT NOT NULL,
      text TEXT NOT NULL,
      undo TEXT,
      approval_id TEXT,
      created_at INTEGER NOT NULL,
      undone_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS deeds_user ON deeds(user_id, id);
    CREATE TABLE IF NOT EXISTS push_devices (
      endpoint TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_members (
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS team_invites (
      id INTEGER PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invitee_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    -- Entre amis (voir friends.ts) : des personnes jointes par Discord, sans Open-Pokko.
    CREATE TABLE IF NOT EXISTS friends (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      discord_id TEXT NOT NULL,
      handle TEXT NOT NULL,
      problem TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE (user_id, discord_id)
    );
    CREATE TABLE IF NOT EXISTS friend_invites (
      id INTEGER PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS friend_plans (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      what TEXT NOT NULL,
      minutes INTEGER NOT NULL,
      slots TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      chosen INTEGER,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    -- Une ligne par personne interrogée. answer : les moments choisis, une fois envoyés ; draft : avant ça.
    CREATE TABLE IF NOT EXISTS friend_guests (
      key TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL REFERENCES friend_plans(id) ON DELETE CASCADE,
      friend_id TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
      discord_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      channel_id TEXT,
      message_id TEXT,
      draft TEXT,
      answer TEXT,
      problem TEXT
    );
    CREATE INDEX IF NOT EXISTS friend_guests_plan ON friend_guests(plan_id);
    -- Le compte des questions envoyées, gardé même si l'ami est retiré puis remis.
    CREATE TABLE IF NOT EXISTS friend_contacts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      discord_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    -- Ceux qui ne veulent plus jamais être contactés, par personne sur cette instance.
    CREATE TABLE IF NOT EXISTS friend_refusals (discord_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
    -- Demander quelque chose à des amis (voir friend-talks.ts) : la demande, une conversation par personne, ses messages.
    CREATE TABLE IF NOT EXISTS friend_talks (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
      message TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      expects INTEGER NOT NULL DEFAULT 1,
      closed INTEGER NOT NULL DEFAULT 0,
      told_at INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS friend_threads (
      key TEXT PRIMARY KEY,
      talk_id TEXT NOT NULL REFERENCES friend_talks(id) ON DELETE CASCADE,
      friend_id TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
      discord_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      channel_id TEXT,
      message_id TEXT,
      status TEXT NOT NULL,
      answer TEXT,
      answered_at INTEGER,
      turns INTEGER NOT NULL DEFAULT 0,
      tries INTEGER NOT NULL DEFAULT 0,
      problem TEXT
    );
    CREATE INDEX IF NOT EXISTS friend_threads_talk ON friend_threads(talk_id);
    CREATE INDEX IF NOT EXISTS friend_threads_person ON friend_threads(discord_id);
    CREATE TABLE IF NOT EXISTS friend_lines (
      id INTEGER PRIMARY KEY,
      thread_key TEXT NOT NULL REFERENCES friend_threads(key) ON DELETE CASCADE,
      who TEXT NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS friend_lines_thread ON friend_lines(thread_key);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_key TEXT,
      models TEXT NOT NULL,
      default_model TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'openai'
    );
  `);
  migrate(db);
  // Fermée proprement, la base tient de nouveau dans un seul fichier.
  process.once("exit", () => db.isOpen && db.close());
  return db;
}

// Chaque écriture bloque tout le serveur. En WAL, elle s'ajoute à la fin d'un fichier au lieu d'attendre le disque
// plusieurs fois : des millisecondes en moins à chaque message, surtout sous Windows. Une coupure de courant peut
// faire perdre les toutes dernières écritures, jamais abîmer la base.
function quickWrites(db) {
  try {
    if (db.prepare("PRAGMA journal_mode = WAL").get().journal_mode === "wal") db.exec("PRAGMA synchronous = NORMAL");
  } catch {
    // Un autre processus écrit en ce moment (next build, mise à jour à chaud) : on garde le mode d'avant, on réessaiera au prochain démarrage.
  }
}

// Met à niveau une base créée par une version précédente.
function migrate(db) {
  // Fournisseurs : « openai » (clé API) ou « chatgpt » (abonnement, voir chatgpt.ts).
  if (!db.prepare("PRAGMA table_info(agents)").all().some((c) => c.name === "slack")) db.exec("ALTER TABLE agents ADD COLUMN slack TEXT");
  if (!db.prepare("PRAGMA table_info(agents)").all().some((c) => c.name === "teams")) db.exec("ALTER TABLE agents ADD COLUMN teams TEXT");
  // Multijoueur : les humains invités dans un groupe (identifiants, en JSON).
  if (!db.prepare("PRAGMA table_info(groups)").all().some((c) => c.name === "people")) db.exec("ALTER TABLE groups ADD COLUMN people TEXT NOT NULL DEFAULT '[]'");
  // Workflows : réglages (description, actif, notifications), adresse secrète du déclencheur webhook,
  // et ce qu'une exécution a reçu au départ.
  if (!db.prepare("PRAGMA table_info(workflows)").all().some((c) => c.name === "options")) db.exec("ALTER TABLE workflows ADD COLUMN options TEXT NOT NULL DEFAULT '{}'");
  if (!db.prepare("PRAGMA table_info(workflows)").all().some((c) => c.name === "token")) db.exec("ALTER TABLE workflows ADD COLUMN token TEXT; ALTER TABLE workflows ADD COLUMN token_hash TEXT");
  if (!db.prepare("PRAGMA table_info(workflow_runs)").all().some((c) => c.name === "input")) db.exec("ALTER TABLE workflow_runs ADD COLUMN input TEXT; ALTER TABLE workflow_runs ADD COLUMN via TEXT NOT NULL DEFAULT 'manual'");
  // La fenêtre de contexte de chaque modèle, quand le fournisseur l'indique : { modèle: tokens }.
  if (!db.prepare("PRAGMA table_info(providers)").all().some((c) => c.name === "contexts")) db.exec("ALTER TABLE providers ADD COLUMN contexts TEXT NOT NULL DEFAULT '{}'");
  if (!db.prepare("PRAGMA table_info(providers)").all().some((c) => c.name === "kind")) db.exec("ALTER TABLE providers ADD COLUMN kind TEXT NOT NULL DEFAULT 'openai'");
  // Mini-apps : d'où vient une app installée, et la version publiée que chacune de ses versions contient (aucune : son code a été changé ici).
  if (!db.prepare("PRAGMA table_info(mini_apps)").all().some((c) => c.name === "origin")) db.exec("ALTER TABLE mini_apps ADD COLUMN origin TEXT");
  if (!db.prepare("PRAGMA table_info(mini_app_versions)").all().some((c) => c.name === "release")) db.exec("ALTER TABLE mini_app_versions ADD COLUMN release INTEGER");
  // Le lien de partage d'une app (shareMiniApp) : le secret, et son empreinte pour la retrouver.
  if (!db.prepare("PRAGMA table_info(mini_apps)").all().some((c) => c.name === "share")) db.exec("ALTER TABLE mini_apps ADD COLUMN share TEXT; ALTER TABLE mini_apps ADD COLUMN share_hash TEXT; CREATE UNIQUE INDEX IF NOT EXISTS mini_apps_share ON mini_apps(share_hash)");
  // Partage iPhone : l'adresse du raccourci, et ce qu'a donné le dernier envoi. Celles créées avant se reconnaissent à leur nom.
  if (!db.prepare("PRAGMA table_info(hooks)").all().some((c) => c.name === "share")) {
    db.exec("ALTER TABLE hooks ADD COLUMN share INTEGER NOT NULL DEFAULT 0; ALTER TABLE hooks ADD COLUMN last TEXT");
    db.exec("UPDATE hooks SET share = 1 WHERE id IN (SELECT id FROM hooks WHERE name IN ('Partage iPhone', 'iPhone share') GROUP BY user_id)");
  }
  // Missions en équipe : la chaîne de Poks, dans l'ordre (vide : le Pok seul).
  if (!db.prepare("PRAGMA table_info(missions)").all().some((c) => c.name === "steps")) db.exec("ALTER TABLE missions ADD COLUMN steps TEXT");
  // Journal : ce qu'il faut savoir d'une action faite sur le PC (défaite en partie, fichiers laissés tels quels).
  if (!db.prepare("PRAGMA table_info(deeds)").all().some((c) => c.name === "note")) db.exec("ALTER TABLE deeds ADD COLUMN note TEXT");
  const columns = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!columns.includes("role")) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  if (!columns.includes("theme")) db.exec("ALTER TABLE users ADD COLUMN theme TEXT");
  if (!columns.includes("lang")) db.exec("ALTER TABLE users ADD COLUMN lang TEXT");
  if (!columns.includes("shortcuts")) db.exec("ALTER TABLE users ADD COLUMN shortcuts TEXT");
  // Badges décernés par un admin (les autres se gagnent tout seuls, voir lib/server/badges.js).
  if (!columns.includes("badges")) db.exec("ALTER TABLE users ADD COLUMN badges TEXT NOT NULL DEFAULT '[]'");
  // Les fonctions de marché ont été retirées : on efface leurs données.
  if (columns.includes("holdings")) db.exec("ALTER TABLE users DROP COLUMN holdings");
  db.exec("DROP TABLE IF EXISTS price_alerts; DROP TABLE IF EXISTS predictions; DROP TABLE IF EXISTS training_trades; DROP TABLE IF EXISTS training_sessions;");
  db.exec("DELETE FROM activity WHERE kind = 'alert'");
  // Les conversations de Poks supprimés, promises effacées, restaient là et se retrouvaient en cherchant.
  db.exec("DELETE FROM activity WHERE kind IN ('message', 'reply', 'topic') AND agent_id NOT IN (SELECT id FROM agents)");
  for (const row of db.prepare("SELECT id, config FROM agents").all()) {
    const old = JSON.parse(row.config as string);
    const known = Object.hasOwn(AGENT_TYPES, old.type);
    if (known && !("symbols" in old)) continue;
    // Ancien rôle, ou instructions qui parlent encore de marchés : on repart de celles du rôle.
    const stale = !known || /crypto|march[ée]|trad(e|ing)|portefeuille/i.test(old.prompt ?? "");
    const config = sanitizeConfig(old);
    if (stale) config.prompt = soulPrompt(config.type);
    db.prepare("UPDATE agents SET config = ? WHERE id = ?").run(JSON.stringify(config), row.id);
  }
  // Le tout premier compte est l'administrateur.
  db.exec(`UPDATE users SET role = 'admin'
    WHERE id = (SELECT MIN(id) FROM users) AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')`);
  // Chiffre les tokens de bots enregistrés en clair.
  for (const column of ["telegram", "discord", "slack", "teams"]) {
    for (const row of db.prepare(`SELECT id, ${column} AS raw FROM agents WHERE ${column} IS NOT NULL`).all()) {
      const channel = JSON.parse(row.raw);
      if (channel.token.startsWith("enc1:")) continue;
      channel.token = encrypt(channel.token);
      db.prepare(`UPDATE agents SET ${column} = ? WHERE id = ?`).run(JSON.stringify(channel), row.id);
    }
  }
}

export function db() {
  globalThis.__pokkoDb ??= open();
  return globalThis.__pokkoDb;
}

// Renvoie le numéro de la ligne.
export function logActivity(userId, agentId, kind, data = {}) {
  return db()
    .prepare("INSERT INTO activity (user_id, agent_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(userId, agentId, kind, JSON.stringify(data), Date.now()).lastInsertRowid;
}

export function getSetting(key, fallback) {
  const row = db().prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? JSON.parse(row.value) : fallback;
}

export function setSetting(key, value) {
  db()
    .prepare("INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(value));
}
