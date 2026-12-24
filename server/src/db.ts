// Base SQLite de CONNECT. : tables de Better Auth (créées par ses migrations) + tables propres à CONNECT.
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { config } from './config'

mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
export const db = new Database(path.join(config.dataDir, 'connect.db'))
db.pragma('journal_mode = WAL')
db.pragma('busy_timeout = 5000')
db.pragma('foreign_keys = ON')

db.exec(`
-- Appareils connectés aux apps (une famille de jetons OIDC = un appareil), nom et fin d'accès choisie
CREATE TABLE IF NOT EXISTS app_devices (
  key         TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  client_id   TEXT NOT NULL,
  family      TEXT NOT NULL,
  name        TEXT,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  expires_at  INTEGER
);
CREATE INDEX IF NOT EXISTS app_devices_user ON app_devices (user_id);

-- Qui peut utiliser une app : tout le monde (par défaut), les admins, ou une liste de comptes
CREATE TABLE IF NOT EXISTS client_access (
  client_id   TEXT PRIMARY KEY,
  mode        TEXT NOT NULL DEFAULT 'all',
  updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS client_access_users (
  client_id   TEXT NOT NULL,
  user_id     INTEGER NOT NULL,
  PRIMARY KEY (client_id, user_id)
);

-- Invitations : seule l'empreinte de la clé est gardée
CREATE TABLE IF NOT EXISTS invitations (
  id          INTEGER PRIMARY KEY,
  key_hash    TEXT NOT NULL UNIQUE,
  created_by  INTEGER NOT NULL,
  email       TEXT,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_by     INTEGER,
  used_at     INTEGER,
  revoked_at  INTEGER
);
CREATE INDEX IF NOT EXISTS invitations_by ON invitations (created_by);

-- Journal : connexions, sécurité du compte, administration
CREATE TABLE IF NOT EXISTS audit (
  id          INTEGER PRIMARY KEY,
  at          INTEGER NOT NULL,
  user_id     INTEGER,
  actor_id    INTEGER,
  kind        TEXT NOT NULL,
  ip          TEXT,
  ua          TEXT,
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS audit_user ON audit (user_id, at);
CREATE INDEX IF NOT EXISTS audit_at ON audit (at);

-- Préférences e-mail (codes de connexion par e-mail)
CREATE TABLE IF NOT EXISTS mail_prefs (
  user_id     INTEGER PRIMARY KEY,
  otp         INTEGER NOT NULL DEFAULT 0
);

-- Événements de comptes à envoyer aux apps (file par destinataire, envoi dans l'ordre, nouvel essai en cas d'échec)
CREATE TABLE IF NOT EXISTS rp_events (
  id            INTEGER PRIMARY KEY,
  target        TEXT NOT NULL,
  payload       TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_at       INTEGER NOT NULL,
  delivered_at  INTEGER,
  last_error    TEXT
);
CREATE INDEX IF NOT EXISTS rp_events_pending ON rp_events (target, delivered_at, id);

-- Quota d'invitations remis à zéro par un admin : seules comptent les invitations créées depuis
CREATE TABLE IF NOT EXISTS invite_quota_resets (
  user_id     INTEGER PRIMARY KEY,
  at          INTEGER NOT NULL
);
`)

db.exec(`
-- Règle d'accès de chaque app (sans ligne : sur invitation)
CREATE TABLE IF NOT EXISTS app_policies (
  client_id         TEXT PRIMARY KEY,
  mode              TEXT NOT NULL DEFAULT 'invite',
  require_verified  INTEGER NOT NULL DEFAULT 0,
  require_2fa       INTEGER NOT NULL DEFAULT 0,
  invite_who        TEXT NOT NULL DEFAULT 'members',
  invites_per_week  INTEGER NOT NULL DEFAULT 3,
  access_days       INTEGER NOT NULL DEFAULT 0,
  activity_days     INTEGER NOT NULL DEFAULT 90,
  updated_at        INTEGER NOT NULL
);

-- Accès accordés : un compte, une app, un rôle dans l'app, une origine, une fin éventuelle
CREATE TABLE IF NOT EXISTS app_grants (
  client_id   TEXT NOT NULL,
  user_id     INTEGER NOT NULL,
  role        TEXT NOT NULL DEFAULT 'user',
  source      TEXT NOT NULL,
  granted_by  INTEGER,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER,
  revoked_at  INTEGER,
  note        TEXT,
  last_seen   INTEGER,
  PRIMARY KEY (client_id, user_id)
);
CREATE INDEX IF NOT EXISTS app_grants_user ON app_grants (user_id);

-- Groupes (Famille, Amis…) : accès en bloc à des apps, et liste transmise aux apps
CREATE TABLE IF NOT EXISTS groups (
  id           INTEGER PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  description  TEXT,
  created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id  INTEGER NOT NULL,
  user_id   INTEGER NOT NULL,
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user ON group_members (user_id);
CREATE TABLE IF NOT EXISTS app_group_grants (
  client_id  TEXT NOT NULL,
  group_id   INTEGER NOT NULL,
  role       TEXT NOT NULL DEFAULT 'user',
  PRIMARY KEY (client_id, group_id)
);

-- Demandes d'accès à une app « sur demande »
CREATE TABLE IF NOT EXISTS access_requests (
  id          INTEGER PRIMARY KEY,
  client_id   TEXT NOT NULL,
  user_id     INTEGER NOT NULL,
  message     TEXT,
  created_at  INTEGER NOT NULL,
  decided_at  INTEGER,
  decided_by  INTEGER,
  decision    TEXT
);
CREATE INDEX IF NOT EXISTS access_requests_client ON access_requests (client_id, decided_at);

-- Ce que chaque compte fait dans chaque app (envoyé par l'app), gardé selon la règle de l'app
CREATE TABLE IF NOT EXISTS app_activity (
  id         INTEGER PRIMARY KEY,
  client_id  TEXT NOT NULL,
  user_id    INTEGER NOT NULL,
  at         INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  label      TEXT NOT NULL,
  detail     TEXT
);
CREATE INDEX IF NOT EXISTS app_activity_user ON app_activity (user_id, at);
CREATE INDEX IF NOT EXISTS app_activity_client ON app_activity (client_id, at);

-- Une même app peut avoir plusieurs inscriptions OIDC (site avec secret, app de bureau sans secret) : celles listées ici
-- font partie de l'app app_id, qui porte seule la règle, les accès et l'activité
CREATE TABLE IF NOT EXISTS app_parts (
  client_id  TEXT PRIMARY KEY,
  app_id     TEXT NOT NULL
);

-- Utilisations d'une invitation à plusieurs usages
CREATE TABLE IF NOT EXISTS invite_uses (
  invite_id  INTEGER NOT NULL,
  user_id    INTEGER NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (invite_id, user_id)
);
`)

export const hasTable = (name: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name)
export const columns = (table: string) => (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name)

// Invitations : apps auxquelles elles donnent accès (JSON), groupe, rôle dans les apps, nombre d'utilisations, durée de l'accès
for (const [col, def] of [
  ['apps', "TEXT NOT NULL DEFAULT '[]'"],
  ['group_id', 'INTEGER'],
  ['app_role', "TEXT NOT NULL DEFAULT 'user'"],
  ['max_uses', 'INTEGER NOT NULL DEFAULT 1'],
  ['uses', 'INTEGER NOT NULL DEFAULT 0'],
  ['access_days', 'INTEGER'],
] as const)
  if (!columns('invitations').includes(col)) db.exec(`ALTER TABLE invitations ADD COLUMN ${col} ${def}`)
db.exec('UPDATE invitations SET uses = 1 WHERE used_at IS NOT NULL AND uses = 0')

// Ancien modèle (tout le monde / admins / liste) → règles et accès accordés, une seule fois
if (hasTable('client_access') && !(db.prepare('SELECT 1 FROM app_policies LIMIT 1').get())) {
  const now = Date.now()
  db.transaction(() => {
    for (const r of db.prepare('SELECT client_id, mode FROM client_access').all() as { client_id: string; mode: string }[])
      db.prepare('INSERT OR IGNORE INTO app_policies (client_id, mode, updated_at) VALUES (?, ?, ?)').run(r.client_id, r.mode === 'all' ? 'open' : r.mode === 'admins' ? 'admins' : 'invite', now)
    // Apps sans réglage : elles étaient ouvertes à tous
    if (hasTable('oauthClient'))
      for (const r of db.prepare('SELECT clientId FROM oauthClient').all() as { clientId: string }[])
        db.prepare(`INSERT OR IGNORE INTO app_policies (client_id, mode, updated_at) VALUES (?, 'open', ?)`).run(r.clientId, now)
    for (const r of db.prepare('SELECT client_id, user_id FROM client_access_users').all() as { client_id: string; user_id: number }[])
      db.prepare(`INSERT OR IGNORE INTO app_grants (client_id, user_id, role, source, created_at) VALUES (?, ?, 'user', 'admin', ?)`).run(r.client_id, r.user_id, now)
  })()
}

// Journal gardé un an
setInterval(() => db.prepare('DELETE FROM audit WHERE at < ?').run(Date.now() - 365 * 86_400_000), 6 * 3600_000).unref()
