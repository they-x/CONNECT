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
`)

export const hasTable = (name: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name)
export const columns = (table: string) => (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name)

// Journal gardé un an
setInterval(() => db.prepare('DELETE FROM audit WHERE at < ?').run(Date.now() - 365 * 86_400_000), 6 * 3600_000).unref()
