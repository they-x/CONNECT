// Appareils connectés aux apps : une connexion = une famille de jetons OIDC qui garde le même authorizationCodeId à
// chaque renouvellement. Déconnecter un appareil coupe cette famille seulement. Fin d'accès choisie à l'appairage
// (TV, ordinateur de passage) appliquée au renouvellement et toutes les 10 minutes.
import { createHash, randomBytes } from 'node:crypto'
import { db } from './db'

/** Identifiant public d'un appareil (jamais l'identifiant interne de la famille de jetons) */
export const deviceKey = (clientId: string, family: string | null) => createHash('sha256').update(`${clientId}\n${family ?? ''}`).digest('hex').slice(0, 24)

/** « Google Pixel 9 · DISTRACT 0.27 » : texte simple et court, envoyé par l'app (en-tête X-Device-Name) */
export const cleanDeviceName = (raw: unknown) => (typeof raw === 'string' ? raw.replace(/[^\p{L}\p{N} ._()+·-]/gu, '').trim().slice(0, 80) || null : null)

/**
 * Famille de jetons d'un jeton d'accès (forme stockée). Les jetons d'un appairage par code n'ont pas d'authorizationCodeId :
 * on leur en donne un, que le renouvellement recopie ensuite.
 */
export function familyOfAccess(storedAccessToken: string) {
  const row = db.prepare('SELECT id, refreshId, authorizationCodeId FROM oauthAccessToken WHERE token = ?').get(storedAccessToken) as
    | { id: number; refreshId: number | null; authorizationCodeId: string | null }
    | undefined
  if (!row) return null
  let family = row.authorizationCodeId
  if (!family) {
    family = `dev:${randomBytes(16).toString('hex')}`
    db.prepare('UPDATE oauthAccessToken SET authorizationCodeId = ? WHERE id = ?').run(family, row.id)
    if (row.refreshId) db.prepare('UPDATE oauthRefreshToken SET authorizationCodeId = ? WHERE id = ? AND authorizationCodeId IS NULL').run(family, row.refreshId)
  }
  return family
}

/** Jetons tout juste délivrés : appareil noté (nom, dernière activité, fin d'accès éventuelle) */
export function noteDevice(userId: number, clientId: string, storedAccessToken: string, name: string | null, durationSec?: number | null) {
  const family = familyOfAccess(storedAccessToken)
  if (!family) return
  const key = deviceKey(clientId, family)
  const now = Date.now()
  db.prepare(
    `INSERT INTO app_devices (key, user_id, client_id, family, name, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET last_seen = excluded.last_seen, name = COALESCE(excluded.name, app_devices.name),
       expires_at = COALESCE(excluded.expires_at, app_devices.expires_at)`,
  ).run(key, userId, clientId, family, name, now, now, durationSec ? now + durationSec * 1000 : null)
}

/** Fin d'accès dépassée pour la famille de ce jeton de rafraîchissement : appareil déconnecté (true) */
export function expiredFamily(userId: number, clientId: string, family: string | null) {
  const key = deviceKey(clientId, family)
  const d = db.prepare('SELECT expires_at FROM app_devices WHERE key = ? AND user_id = ?').get(key, userId) as { expires_at: number | null } | undefined
  if (!d?.expires_at || d.expires_at > Date.now()) return false
  revokeDevice(userId, key)
  return true
}

// ---------------------------------------------------------------- durée d'accès choisie à l'appairage

/** Durées proposées pour un appareil appairé par code (secondes) ; null = jusqu'à ce qu'on le déconnecte */
export const DEVICE_DURATIONS = [86_400, 7 * 86_400, 30 * 86_400]

/** Code d'appareil (RFC 8628) → durée choisie à la validation, appliquée quand l'appareil récupère ses jetons */
const durations = new Map<string, { durationSec: number; at: number }>()

interface DeviceCodeRow {
  deviceCode: string
  userId: string | null
  status: string
  expiresAt: string
  clientId: string | null
}

const findDeviceCode = (userCode: string) =>
  db.prepare('SELECT deviceCode, userId, status, expiresAt, clientId FROM deviceCode WHERE userCode = ?').get(userCode) as DeviceCodeRow | undefined

/** Demande d'appairage en attente (null si inconnue ou expirée) */
export function pendingDevice(userCode: string) {
  const d = findDeviceCode(userCode)
  if (!d || Date.parse(d.expiresAt) < Date.now()) return null
  return { status: d.status, clientId: d.clientId }
}

export function setDeviceDuration(userId: number, userCode: string, durationSec: number | null) {
  const d = findDeviceCode(userCode)
  if (!d || d.status !== 'pending' || Date.parse(d.expiresAt) < Date.now() || (d.userId && d.userId !== String(userId))) return false
  for (const [k, v] of durations) if (v.at < Date.now() - 15 * 60_000) durations.delete(k)
  if (durationSec) durations.set(d.deviceCode, { durationSec, at: Date.now() })
  else durations.delete(d.deviceCode)
  return true
}

export function takeDeviceDuration(deviceCode: string) {
  const d = durations.get(deviceCode)
  durations.delete(deviceCode)
  return d?.durationSec ?? null
}

// ---------------------------------------------------------------- liste et déconnexion

interface Family {
  clientId: string
  family: string | null
  since: string
  lastRefresh: string
}

/** Familles de jetons encore valides du compte (= appareils connectés), avec leur nom et dernière activité */
export function listDevices(userId: number) {
  const families = db
    .prepare(
      `SELECT clientId, authorizationCodeId AS family, MIN(createdAt) AS since, MAX(createdAt) AS lastRefresh
       FROM oauthRefreshToken WHERE userId = ? AND revoked IS NULL AND expiresAt > ?
       GROUP BY clientId, authorizationCodeId`,
    )
    .all(userId, new Date().toISOString()) as Family[]
  const now = Date.now()
  return families.flatMap((f) => {
    const key = deviceKey(f.clientId, f.family)
    const d = db.prepare('SELECT name, last_seen, expires_at FROM app_devices WHERE key = ? AND user_id = ?').get(key, userId) as
      | { name: string | null; last_seen: number; expires_at: number | null }
      | undefined
    if (d?.expires_at && d.expires_at < now) {
      revokeDevice(userId, key)
      return []
    }
    const lastSeen = Math.max(d?.last_seen ?? 0, Date.parse(f.lastRefresh) || 0)
    return [{ key, clientId: f.clientId, name: d?.name ?? null, since: Date.parse(f.since) || 0, lastSeen, expiresAt: d?.expires_at ?? null }]
  })
}

/** Déconnecte un appareil : sa famille de jetons est révoquée tout de suite (accès et renouvellement) */
export function revokeDevice(userId: number, key: string): boolean {
  const f = (
    db.prepare('SELECT DISTINCT clientId, authorizationCodeId AS family FROM oauthRefreshToken WHERE userId = ? AND revoked IS NULL').all(userId) as {
      clientId: string
      family: string | null
    }[]
  ).find((x) => deviceKey(x.clientId, x.family) === key)
  const now = new Date().toISOString()
  db.transaction(() => {
    if (f)
      for (const t of ['oauthRefreshToken', 'oauthAccessToken'])
        db.prepare(
          `UPDATE "${t}" SET revoked = ? WHERE userId = ? AND clientId = ? AND revoked IS NULL
           AND (authorizationCodeId = ? OR (? IS NULL AND authorizationCodeId IS NULL))`,
        ).run(now, userId, f.clientId, f.family, f.family)
    db.prepare('DELETE FROM app_devices WHERE key = ? AND user_id = ?').run(key, userId)
  })()
  return !!f
}

/** Tous les jetons d'un compte (nouveau mot de passe, compte suspendu ou supprimé) */
export function dropAllTokens(userId: number | string, clientId?: string) {
  db.transaction(() => {
    for (const t of ['oauthAccessToken', 'oauthRefreshToken'])
      db.prepare(`DELETE FROM ${t} WHERE userId = ?${clientId ? ' AND clientId = ?' : ''}`).run(...(clientId ? [userId, clientId] : [userId]))
    db.prepare(`DELETE FROM app_devices WHERE user_id = ?${clientId ? ' AND client_id = ?' : ''}`).run(...(clientId ? [userId, clientId] : [userId]))
  })()
}

// Appareils arrivés à la fin de leur durée d'accès : déconnectés même s'ils ne se renouvellent plus
setInterval(() => {
  for (const d of db.prepare('SELECT key, user_id FROM app_devices WHERE expires_at IS NOT NULL AND expires_at < ?').all(Date.now()) as { key: string; user_id: number }[])
    if (!revokeDevice(d.user_id, d.key)) db.prepare('DELETE FROM app_devices WHERE key = ?').run(d.key)
}, 10 * 60_000).unref()
