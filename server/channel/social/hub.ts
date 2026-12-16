// Temps réel du social : connexions WebSocket par profil, présence (en ligne, ce qu'on regarde ou écoute) et envoi
// d'événements. Les autres modules (chat, watch party…) s'y branchent avec `on(type, handler)` et `send`.
// Tout est en mémoire : un redémarrage du serveur déconnecte, les clients se reconnectent seuls.
import type { WebSocket } from 'ws'
import type { Activity, Presence } from '../types'
import { safeHref, safeId, safeImage } from './clean'
import { friendIds, socialOf, touchSeen } from './store'

export interface Conn {
  socket: WebSocket
  userId: number
  profileId: number
  app: string
  /** Fonctions permises (ACL) au moment de la connexion : les messages en temps réel les respectent aussi */
  features: string[]
  /** Fenêtre ou appareil (plusieurs connexions par profil) */
  id: string
}

const conns = new Map<number, Set<Conn>>()
interface ActivityState {
  activity: Activity
  /** Fin de validité : un client qui ne renouvelle plus (fermé, en pause longue) disparaît du statut */
  until: number
  /** Annoncée par le client (prioritaire) ou déduite par le serveur (avancement de lecture) */
  explicit: boolean
}
const activities = new Map<number, ActivityState>()

// ---------------------------------------------------------------- envoi

export function send(profileId: number, event: { type: string } & Record<string, unknown>) {
  const set = conns.get(profileId)
  if (!set) return 0
  const text = JSON.stringify(event)
  for (const c of set) if (c.socket.readyState === 1) c.socket.send(text)
  return set.size
}

export const isConnected = (profileId: number) => (conns.get(profileId)?.size ?? 0) > 0

// ---------------------------------------------------------------- présence

function rawOnline(profileId: number) {
  const a = activities.get(profileId)
  return isConnected(profileId) || (!!a && a.until > Date.now())
}

/** Présence de [target] telle que [viewer] a le droit de la voir (invisible → hors ligne, statut masqué) */
export function presenceOf(target: number, viewer?: number): Presence {
  const s = socialOf(target)
  const self = viewer === target
  if (s.invisible && !self) return { status: 'offline', lastSeen: undefined }
  const online = rawOnline(target)
  const a = activities.get(target)
  const activity = a && a.until > Date.now() && (s.share_activity || self) ? a.activity : undefined
  return { status: online ? 'online' : 'offline', activity: online ? activity : undefined, lastSeen: online ? undefined : (s.last_seen ?? undefined) }
}

const lastSent = new Map<number, string>()

/** Annonce la présence de [profileId] à ses amis (et à ses autres connexions), seulement si elle a changé */
export function broadcastPresence(profileId: number, force = false) {
  const p = presenceOf(profileId, -1)
  const key = JSON.stringify(p)
  if (!force && lastSent.get(profileId) === key) return
  lastSent.set(profileId, key)
  for (const f of friendIds(profileId)) if (isConnected(f)) send(f, { type: 'presence', profileId: String(profileId), presence: presenceOf(profileId, f) })
  send(profileId, { type: 'presence', profileId: String(profileId), presence: presenceOf(profileId, profileId) })
}

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

/** Activité reçue d'un client, nettoyée (jamais de lien externe ni de schéma exotique) */
export function cleanActivity(raw: unknown): Activity | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.kind !== 'video' && r.kind !== 'live' && r.kind !== 'music') return null
  const title = str(r.title, 140)
  if (!title) return null
  return {
    kind: r.kind,
    title,
    subtitle: str(r.subtitle, 140),
    imageUrl: safeImage(str(r.imageUrl, 500)),
    href: safeHref(str(r.href, 200)),
    mediaId: safeId(str(r.mediaId, 80)),
    // Heure entière (ms) : le site la calcule depuis une position à virgule, et les apps Android la lisent en entier
    // (une décimale y faisait échouer la lecture de toute la liste d'amis, des conversations et des jams)
    startedAt: Math.round(num(r.startedAt) ?? Date.now()),
    paused: r.paused === true,
    position: num(r.position),
    duration: num(r.duration),
    at: Date.now(),
  }
}

/**
 * Statut d'un profil. [explicit] : annoncé par le client (lecteur web, app), gardé 3 min sans renouvellement ;
 * sinon déduit par le serveur (avancement de lecture), gardé 90 s et jamais au-dessus d'un statut annoncé.
 */
export function setActivity(profileId: number, activity: Activity | null, explicit = true) {
  const cur = activities.get(profileId)
  if (!explicit && cur?.explicit && cur.until > Date.now()) return
  if (!activity) activities.delete(profileId)
  else {
    // Même contenu : on garde l'heure de début
    if (cur && cur.until > Date.now() && cur.activity.kind === activity.kind && cur.activity.title === activity.title && cur.activity.subtitle === activity.subtitle)
      activity.startedAt = cur.activity.startedAt
    activities.set(profileId, { activity, until: Date.now() + (explicit ? 180_000 : 90_000), explicit })
  }
  touchSeen(profileId)
  broadcastPresence(profileId)
}

// Statuts expirés : annoncés une fois (hors ligne ou sans activité)
setInterval(() => {
  const now = Date.now()
  for (const [id, a] of activities)
    if (a.until <= now) {
      activities.delete(id)
      broadcastPresence(id)
    }
}, 20_000).unref()

// ---------------------------------------------------------------- messages des clients

type Handler = (conn: Conn, msg: Record<string, unknown>) => void | Promise<void>
const handlers = new Map<string, Handler>()

/** Branche un type de message client (« chat.typing », « party.sync »…) */
export const on = (type: string, handler: Handler) => handlers.set(type, handler)

// Pong : heure du serveur et heure d'envoi du client (« t ») pour caler les horloges (watch party)
on('ping', (c, m) => c.socket.send(JSON.stringify({ type: 'pong', at: Date.now(), t: typeof m.t === 'number' ? m.t : undefined })))
on('activity', (c, m) => setActivity(c.profileId, m.activity == null ? null : cleanActivity(m.activity)))

let seq = 0

/** Connexions ouvertes au plus par profil (onglets, téléphone…) : la plus ancienne cède la place */
const MAX_CONNS = 8
/** Revérification de la session (ou du jeton d'app) et des droits d'une connexion ouverte */
const RECHECK_MS = 60_000

/**
 * Nouvelle connexion WebSocket d'un profil authentifié. [check] : la session vaut-elle encore, avec quels droits
 * (fonctions ACL) ; null = fermée (déconnexion, session révoquée ou expirée, droit « social » retiré).
 */
export function attach(
  socket: WebSocket,
  ctx: Omit<Conn, 'socket' | 'id'> & { check: () => Promise<string[] | null> },
  log: { warn: (o: object, m: string) => void },
) {
  const { check, ...rest } = ctx
  const conn: Conn = { ...rest, socket, id: `${ctx.profileId}.${++seq}` }
  const set = conns.get(ctx.profileId) ?? new Set()
  if (set.size >= MAX_CONNS) [...set][0].socket.close(4008, 'too_many_connections')
  set.add(conn)
  conns.set(ctx.profileId, set)
  socialOf(ctx.profileId)
  touchSeen(ctx.profileId)
  broadcastPresence(ctx.profileId)

  // Battement : un client disparu sans fermer (réseau coupé) est retiré au bout d'une minute
  let alive = true
  socket.on('pong', () => (alive = true))
  const beat = setInterval(() => {
    if (!alive) return socket.terminate()
    alive = false
    socket.ping()
  }, 30_000)
  // Une connexion ouverte ne survit pas à sa session : déconnexion, révocation, fin d'un accès prêté par QR, droits retirés
  const recheck = setInterval(() => {
    check()
      .then((features) => {
        if (!features) return socket.close(4001, 'session_ended')
        conn.features = features
      })
      .catch((err: Error) => log.warn({ err: err.message }, 'revérification de la session sociale impossible'))
  }, RECHECK_MS)

  // Débit borné : 30 messages par 10 s par connexion
  let window = Date.now()
  let count = 0
  socket.on('message', (data, binary) => {
    if (binary || socket.readyState !== 1) return
    if (Date.now() - window > 10_000) {
      window = Date.now()
      count = 0
    }
    if (++count > 30) return
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(String(data))
    } catch {
      return
    }
    const h = typeof msg?.type === 'string' ? handlers.get(msg.type) : undefined
    if (!h) return
    Promise.resolve(h(conn, msg)).catch((err: Error) => log.warn({ err: err.message, type: msg.type }, 'message social en échec'))
  })
  // Trame invalide (code de fermeture 1006 de certaines apps) : la connexion se ferme, sans erreur non gérée
  socket.on('error', () => socket.terminate())
  socket.on('close', () => {
    clearInterval(beat)
    clearInterval(recheck)
    set.delete(conn)
    if (!set.size) conns.delete(ctx.profileId)
    touchSeen(ctx.profileId)
    for (const h of closeHandlers) h(conn)
    broadcastPresence(ctx.profileId)
  })
  return conn
}

const closeHandlers: ((c: Conn) => void)[] = []
/** Appelé à chaque fermeture de connexion (quitter un salon de watch party…) */
export const onClose = (h: (c: Conn) => void) => closeHandlers.push(h)

/** Déconnecte toutes les connexions d'un profil (supprimé, bloqué par un admin…) */
export function kick(profileId: number) {
  for (const c of conns.get(profileId) ?? []) c.socket.close(4001, 'kicked')
}

/** Nombre de profils connectés (page État) */
export const connectedCount = () => conns.size

// Un retrait du canal s'applique aussi aux connexions déjà ouvertes.
export function restrictApps(apps: string[]) {
  for (const set of conns.values())
    for (const c of set) if (!apps.includes(c.app)) c.socket.close(4003, 'app_removed')
}

// Les salons d’assistance et d’activité appartiennent à leur application.
// Ne jamais diffuser leurs messages aux autres applications du canal.
export function deliverRoom(app: string, profile: number, event: unknown) {
  const text = JSON.stringify(event)
  for (const c of conns.get(profile) ?? []) {
    if (c.app === app && c.socket.readyState === 1) c.socket.send(text)
  }
}
