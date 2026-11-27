// Événements de comptes envoyés aux apps maison (SERVICE_APPS : DISTRACT…) : profil, accès à l'app (rôle dans l'app,
// groupes, refus), suspension, suppression, accès à couper. File SQLite par app, envoi dans l'ordre, nouvel essai avec
// attente croissante : rien ne se perd si l'app est arrêtée. Corps JSON signé avec le jeton de service de l'app :
// HMAC-SHA256 de « <horodatage>.<corps> », en-tête X-Connect-Signature « t=<secondes>,v1=<hex> ». L'app vérifie la
// signature et l'âge (5 min) et ignore un id déjà traité.
import { createHmac } from 'node:crypto'
import { accessOf, type Access } from './access'
import { config } from './config'
import { db } from './db'

export interface UserSnapshot {
  id: number
  name: string
  email: string
  emailVerified: boolean
  image: string | null
  /** Rôle dans CONNECT. (admin de CONNECT. ou non) */
  role: string
  banned: boolean
  banReason: string | null
  /** Fin de la suspension (ms) ; null = sans fin */
  banExpires: number | null
  createdAt: string
  /** Accès à l'app destinataire : autorisé, rôle dans l'app, groupes, raison d'un refus */
  access?: Access
}

export type AccountEvent =
  | { type: 'user.upsert'; user: UserSnapshot }
  | { type: 'user.deleted'; userId: number }
  /** Mot de passe changé, compte suspendu, accès retiré, « tout déconnecter » : sessions et appareils à couper */
  | { type: 'user.revoke'; userId: number; reason: string }

const toMs = (v: unknown) => (v == null || v === '' ? null : typeof v === 'number' ? v : new Date(String(v)).getTime() || null)

export function userSnapshot(id: number | string, clientId?: string): UserSnapshot | null {
  const u = db.prepare('SELECT id, name, email, emailVerified, image, role, banned, banReason, banExpires, createdAt FROM "user" WHERE id = ?').get(Number(id)) as
    | { id: number; name: string; email: string; emailVerified: number; image: string | null; role: string | null; banned: number | null; banReason: string | null; banExpires: unknown; createdAt: unknown }
    | undefined
  if (!u) return null
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    emailVerified: !!u.emailVerified,
    image: u.image,
    role: u.role ?? 'user',
    banned: !!u.banned,
    banReason: u.banReason,
    banExpires: toMs(u.banExpires),
    createdAt: new Date(toMs(u.createdAt) ?? Date.now()).toISOString(),
    ...(clientId ? { access: accessOf(u.id, clientId) } : {}),
  }
}

const targets = () => config.serviceApps.filter((a) => a.hook && a.token) as { clientId: string; token: string; hook: string }[]

function enqueue(clientId: string, event: AccountEvent) {
  const now = Date.now()
  db.prepare('INSERT INTO rp_events (target, payload, created_at, next_at) VALUES (?, ?, ?, ?)').run(clientId, JSON.stringify(event), now, now)
}

/** Met l'événement dans la file de chaque app (ou d'une seule), dans la transaction en cours s'il y en a une */
export function emit(event: AccountEvent, clientId?: string) {
  const list = targets().filter((t) => !clientId || t.clientId === clientId)
  if (!list.length) return
  for (const t of list) enqueue(t.clientId, event)
  setImmediate(() => void pump())
}

/** État courant du compte (et de son accès) envoyé à chaque app, ou à une seule */
export function emitUser(id: number | string, clientId?: string) {
  for (const t of targets()) {
    if (clientId && t.clientId !== clientId) continue
    const user = userSnapshot(id, t.clientId)
    if (user) enqueue(t.clientId, { type: 'user.upsert', user })
  }
  setImmediate(() => void pump())
}

/** Tous les comptes renvoyés à une app (règle de l'app changée, groupe supprimé…) */
export function emitAll(clientId: string) {
  for (const { id } of db.prepare('SELECT id FROM "user"').all() as { id: number }[]) emitUser(id, clientId)
}

export const emitRevoke = (userId: number | string, reason: string, clientId?: string) => emit({ type: 'user.revoke', userId: Number(userId), reason }, clientId)

// ---------------------------------------------------------------- envoi

export function sign(body: string, secret: string, at = Math.floor(Date.now() / 1000)) {
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`
}

const KEEP_MS = 7 * 86_400_000
const MAX_WAIT_MS = 10 * 60_000
let running = false
let again = false

async function deliver(t: { hook: string; token: string }, id: number, payload: string) {
  const body = JSON.stringify({ id, at: Date.now(), ...JSON.parse(payload) })
  const res = await fetch(t.hook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Connect-Signature': sign(body, t.token), 'User-Agent': 'CONNECT-events' },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

/** Envoie, pour chaque app, ses événements en attente dans l'ordre ; s'arrête au premier échec (ordre gardé) */
async function pump() {
  if (running) return void (again = true)
  running = true
  try {
    do {
      again = false
      for (const t of targets()) {
        for (;;) {
          const e = db.prepare('SELECT id, payload, attempts, next_at FROM rp_events WHERE target = ? AND delivered_at IS NULL ORDER BY id LIMIT 1').get(t.clientId) as
            | { id: number; payload: string; attempts: number; next_at: number }
            | undefined
          if (!e || e.next_at > Date.now()) break
          try {
            await deliver(t, e.id, e.payload)
            db.prepare('UPDATE rp_events SET delivered_at = ?, last_error = NULL WHERE id = ?').run(Date.now(), e.id)
          } catch (err) {
            const attempts = e.attempts + 1
            const wait = Math.min(MAX_WAIT_MS, 5000 * 2 ** Math.min(attempts, 10))
            db.prepare('UPDATE rp_events SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?').run(attempts, Date.now() + wait, String((err as Error).message).slice(0, 200), e.id)
            if (attempts === 1 || attempts % 10 === 0) console.warn(`[events] envoi à ${t.clientId} en échec (${attempts} essai(s)) : ${(err as Error).message}`)
            break
          }
        }
      }
    } while (again)
  } finally {
    running = false
  }
}

export function startEvents() {
  setInterval(() => void pump(), 15_000).unref()
  setInterval(() => {
    const old = Date.now() - KEEP_MS
    db.prepare('DELETE FROM rp_events WHERE delivered_at IS NOT NULL AND delivered_at < ?').run(old)
    const dropped = db.prepare('DELETE FROM rp_events WHERE delivered_at IS NULL AND created_at < ?').run(old).changes
    if (dropped) console.warn(`[events] ${dropped} événement(s) jamais remis abandonnés après 7 jours`)
  }, 6 * 3600_000).unref()
  void pump()
}

/** Pour l'administration : événements en attente par app */
export const pendingEvents = () =>
  db.prepare('SELECT target, COUNT(*) AS n, MAX(attempts) AS attempts, MAX(last_error) AS lastError FROM rp_events WHERE delivered_at IS NULL GROUP BY target').all() as {
    target: string
    n: number
    attempts: number
    lastError: string | null
  }[]
