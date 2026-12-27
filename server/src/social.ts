// Le canal est un espace de données, pas un secret. Seul CONNECT attribue les applications.
import { createHash, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import SQLite from 'better-sqlite3'
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply, type preHandlerHookHandler } from 'fastify'
import type { WebSocket } from 'ws'
import { z } from 'zod'
import { db } from './db'
import { config } from './config'
import { accessOf, ONE_PER_APP } from './access'

db.exec(`
CREATE TABLE IF NOT EXISTS social_channels (key TEXT PRIMARY KEY, owner TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS social_apps (client TEXT PRIMARY KEY, channel TEXT NOT NULL REFERENCES social_channels(key));
`)
const key = z.string().regex(/^[A-Za-z0-9_-]{1,48}$/)
const setup = z.object({
  key,
  owner: z.string().min(1),
  apps: z.array(z.string().min(1)).min(1).max(64),
})
type Room = {
  api: FastifyInstance
  deliverRoom: (app: string, profile: number, event: unknown) => void
  kick: (id: number) => void
  restrictApps: (apps: string[]) => void
  data: SQLite.Database
  connectSocket: (
    socket: WebSocket,
    user: number,
    profile: number,
    app: string,
    check: () => Promise<string[] | null>,
    log: unknown,
  ) => void
}
const rooms = new Map<string, Room>()
const factory = createRequire(import.meta.url)(import.meta.url.endsWith('.ts') ? '../dist/channel.cjs' : './channel.cjs') as (env: {
  db: SQLite.Database
  dir: string
}) => {
  socialRoutes: (api: FastifyInstance) => Promise<void>
  deliverRoom: Room['deliverRoom']
  kick: Room['kick']
  restrictApps: Room['restrictApps']
  connectSocket: Room['connectSocket']
}
function room(channel: string) {
  const cached = rooms.get(channel)
  if (cached) return cached
  const dir = join(config.dataDir, 'channels', key.parse(channel))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const data = new SQLite(join(dir, 'social.db'))
  data.pragma('foreign_keys=ON')
  data.pragma('journal_mode=WAL')
  data.exec(`CREATE TABLE IF NOT EXISTS user(id INTEGER PRIMARY KEY,role TEXT);
    CREATE TABLE IF NOT EXISTS profiles(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES user(id),name TEXT NOT NULL,color INTEGER NOT NULL,created_at INTEGER NOT NULL,avatar_at INTEGER);`)
  data.exec(`CREATE TABLE IF NOT EXISTS retired_profiles(id INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS push_origin(id INTEGER PRIMARY KEY);`)
  const api = Fastify({ routerOptions: { ignoreTrailingSlash: true } })
  const { socialRoutes, connectSocket, kick, restrictApps, deliverRoom } = factory({ db: data, dir })
  data.exec('INSERT INTO push_origin SELECT COALESCE(MAX(id),0) FROM messages HAVING NOT EXISTS(SELECT 1 FROM push_origin)')
  // Réserver la plage basse aux identifiants historiques et aux salons métier.
  data
    .prepare(
      "INSERT INTO sqlite_sequence(name,seq) SELECT 'conversations',999999999 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='conversations')",
    )
    .run()
  data.prepare("UPDATE sqlite_sequence SET seq=max(seq,999999999) WHERE name='conversations'").run()
  api.register(socialRoutes)
  const r = { api, data, connectSocket, kick, restrictApps, deliverRoom }
  rooms.set(channel, r)
  return r
}
function links() {
  return db
    .prepare(
      `SELECT a.client,a.channel,c.owner FROM social_apps a JOIN social_channels c ON c.key=a.channel
    JOIN oauthClient o ON o.clientId=a.client WHERE NOT COALESCE(o.disabled,0)`,
    )
    .all() as { client: string; channel: string; owner: string }[]
}
function clients() {
  return (db.prepare(`SELECT clientId FROM oauthClient WHERE NOT COALESCE(disabled,0) AND ${ONE_PER_APP}`).all() as { clientId: string }[]).map(
    (row) => row.clientId,
  )
}
function authorized(user: number, app: string, channel: string) {
  return links().some((l) => l.client === app && l.channel === channel && accessOf(user, l.owner).allowed) && accessOf(user, app).allowed
}
function profiles(channel: string, user: number) {
  return room(channel)
    .data.prepare('SELECT id,name,color FROM profiles WHERE id NOT IN (SELECT id FROM retired_profiles) AND user_id=?')
    .all(user)
}
const profileInput = z.object({
  name: z.string().trim().min(1).max(100),
  color: z.number().int(),
  created: z.number().int().positive(),
  avatar: z.number().int().positive().nullable().optional(),
})
function serviceIdentity(req: FastifyRequest) {
  const user = Number(req.headers['x-connect-user']),
    profile = Number(req.headers['x-connect-profile'])
  const app = req.serviceApp!
  const link = links().find((l) => l.client === app)
  if (!link || !Number.isSafeInteger(user) || !authorized(user, app, link.channel) || req.headers['x-social-channel'] !== link.channel)
    return
  const r = room(link.channel)
  if (!Number.isSafeInteger(profile) || profile <= 0) return
  if (r.data.prepare('SELECT 1 FROM retired_profiles WHERE id=?').get(profile)) return
  if (app === link.owner) {
    const raw = req.headers['x-connect-person']
    if (typeof raw !== 'string' || raw.length > 1500) return
    let person
    try {
      person = profileInput.parse(JSON.parse(Buffer.from(raw, 'base64url').toString()))
    } catch {
      return
    }
    const role = (
      db.prepare('SELECT role FROM user WHERE id=?').get(user) as {
        role: string
      }
    ).role
    r.data.prepare('INSERT INTO user VALUES(?,?) ON CONFLICT(id) DO UPDATE SET role=excluded.role').run(user, role)
    const update = r.data.prepare(`INSERT INTO profiles(id,user_id,name,color,created_at,avatar_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,avatar_at=excluded.avatar_at
      WHERE profiles.user_id=excluded.user_id AND profiles.created_at=excluded.created_at`)
    if (!update.run(profile, user, person.name, person.color, person.created, person.avatar ?? null).changes) return
  }
  if (!r.data.prepare('SELECT 1 FROM profiles WHERE id NOT IN (SELECT id FROM retired_profiles) AND user_id=? AND id=?').get(user, profile))
    return
  return { r, profile, user, app, channel: link.channel }
}

async function relay(req: FastifyRequest, reply: FastifyReply, r: Room, profile: number) {
  const sub = (req.params as { '*': string })['*']
  if (!/^[a-zA-Z0-9_/-]+$/.test(sub)) return reply.code(400).send({ error: 'invalid' })
  if (req.body instanceof Readable && (req.method !== 'POST' || !/^chats\/[0-9]+\/files$/.test(sub)))
    return reply.code(415).send({ error: 'invalid_content' })
  const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
  const headers: Record<string, string> = { 'x-profile': String(profile) }
  for (const name of ['content-type', 'x-file-name', 'range']) {
    const v = req.headers[name]
    if (typeof v === 'string') headers[name] = v
  }
  const response = await r.api.inject({
    method: req.method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: '/' + sub + query,
    headers,
    payload: req.body as Buffer | undefined,
  })
  for (const name of [
    'content-type',
    'content-range',
    'content-disposition',
    'accept-ranges',
    'content-security-policy',
    'cross-origin-resource-policy',
  ]) {
    const v = response.headers[name]
    if (v) reply.header(name, v)
  }
  return reply.code(response.statusCode).header('Cache-Control', 'private, no-store').send(response.rawPayload)
}

function uploads(app: FastifyInstance) {
  // Le moteur applique les limites de taille et les quotas au fil de la lecture.
  app.addContentTypeParser('application/octet-stream', (_req, stream, done) => done(null, stream))
}
export async function serviceSocial(app: FastifyInstance) {
  uploads(app)
  // L’application propriétaire connaît les membres de ses salons privés. Le
  // destinataire est obligatoirement le profil authentifié du canal.
  app.post('/social/room', { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const actor = serviceIdentity(req)
    if (!actor || !links().some(l => l.channel === actor.channel && l.owner === actor.app))
      return reply.code(403).send({ error: 'forbidden' })
    const parsed = z.object({
      kind: z.enum(['support', 'party']),
      chatId: z.string().regex(/^[1-9][0-9]{0,8}$/),
      event: z.object({
        type: z.enum(['chat.message','chat.read','chat.updated','chat.typing','chat.reaction','chat.edited','support.message']),
        chatId: z.string(),
      }).passthrough().optional(),
    }).strict().safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid' })
    const { chatId, event, kind } = parsed.data
    if (actor.r.data.prepare('SELECT 1 FROM conversations WHERE id=?').get(Number(chatId)))
      return reply.code(409).send({ error: 'reserved' })
    if (event) {
      if (event.chatId !== chatId || (event.type === 'support.message' && kind !== 'support'))
        return reply.code(400).send({ error: 'invalid' })
      actor.r.deliverRoom(actor.app, actor.profile, event)
    }
    return { ok: true }
  })
  // Réservé au service qui fournit les profils, pour son fil et ses recommandations.
  app.route({
    method: ['GET', 'POST'],
    url: '/social/graph',
    handler: async (req, reply) => {
      const link = links().find((l) => l.owner === req.serviceApp && l.client === l.owner && l.channel === req.headers['x-social-channel'])
      if (!link) return reply.code(403).send({ error: 'forbidden' })
      const { data, kick } = room(link.channel)
      const input = z
        .object({
          profiles: z.array(z.tuple([z.number().int(), z.number().int(), z.number().int()])).min(1),
          cursor: z.number().int().nonnegative().optional(),
        })
        .safeParse(req.body)
      if (req.method === 'POST' && !input.success) return reply.code(400).send({ error: 'invalid' })
      if (input.success) {
        const ids = new Map(input.data.profiles.map(([id, user, created]) => [id, user + '-' + created]))
        const known = data.prepare('SELECT id,user_id,created_at FROM profiles').all() as {
          id: number
          user_id: number
          created_at: number
        }[]
        const removed = known.filter((row) => ids.get(row.id) !== row.user_id + '-' + row.created_at)
        data.transaction(() => {
          data.exec('DELETE FROM retired_profiles')
          const retire = data.prepare('INSERT OR IGNORE INTO retired_profiles VALUES(?)')
          for (const row of removed) retire.run(row.id)
        })()
        for (const row of removed) kick(row.id)
      }
      const cursor =
        input.success && input.data.cursor !== undefined ? input.data.cursor : data.prepare('SELECT id FROM push_origin').pluck().get()
      const next = data
        .prepare('SELECT COALESCE(MAX(id),?) FROM (SELECT id FROM messages WHERE id>? ORDER BY id LIMIT 100)')
        .pluck()
        .get(cursor, cursor)
      const notices = data
        .prepare(
          `SELECT DISTINCT m.conversation_id AS chat,p.user_id AS recipient FROM messages m
      JOIN conversation_members c ON c.conversation_id=m.conversation_id JOIN profiles p ON p.id=c.profile_id
      WHERE m.id>? AND m.id<=? AND m.deleted_at IS NULL AND m.author_id<>c.profile_id AND m.created_at>=c.joined_at
      AND m.created_at>? AND COALESCE(c.last_read_id,0)<m.id AND c.profile_id NOT IN (SELECT id FROM retired_profiles)
      AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.profile_id=m.author_id AND b.blocked_id=c.profile_id) OR (b.blocked_id=m.author_id AND b.profile_id=c.profile_id))`,
        )
        .all(cursor, next, Date.now() - 86400000)
      return {
        notices: (notices as { recipient: number }[]).filter((n) => accessOf(n.recipient, link.owner).allowed),
        next,
        people: data.prepare('SELECT * FROM social_profiles WHERE profile_id NOT IN (SELECT id FROM retired_profiles)').all(),
        friends: data.prepare('SELECT requester,addressee,status FROM friendships WHERE requester NOT IN (SELECT id FROM retired_profiles) AND addressee NOT IN (SELECT id FROM retired_profiles)').all(),
        blocks: data.prepare('SELECT profile_id,blocked_id FROM social_blocks WHERE profile_id NOT IN (SELECT id FROM retired_profiles) AND blocked_id NOT IN (SELECT id FROM retired_profiles)').all(),
      }
    },
  })
  app.get('/social/inventory', async (req, reply) => {
    const actor = serviceIdentity(req)
    if (!actor || !links().some((l) => l.owner === actor.app && l.channel === actor.channel))
      return reply.code(403).send({ error: 'forbidden' })
    const { section, offset } = req.query as {
      section?: string
      offset?: string
    }
    const start = Number(offset ?? 0)
    if (!Number.isSafeInteger(start) || start < 0) return reply.code(400).send({ error: 'invalid' })
    const counts: Record<string, number> = {}
    const entries = [
      ['social_profiles', 'handle,bio,share_activity,discoverable,invisible,last_seen', 'profile_id=@id'],
      ['social_blocks', 'blocked_id,created_at', 'profile_id=@id'],
      ['friendships', 'requester,addressee,status,created_at,accepted_at', 'requester=@id OR addressee=@id'],
      ['conversation_members', 'conversation_id,joined_at,last_read_id', 'profile_id=@id'],
      ['messages', 'conversation_id,body,created_at,edited_at,deleted_at', 'author_id=@id'],
      ['message_reactions', 'message_id,emoji', 'profile_id=@id'],
      ['notifications', 'kind,created_at,read_at', 'profile_id=@id'],
      ['chat_files', 'name,kind,size,created_at', 'uploader_id=@id'],
    ]
    reply.header('Cache-Control', 'private, no-store')
    for (const [table, cols, where] of entries) {
      if (section === table)
        return actor.r.data
          .prepare('SELECT ' + cols + ' FROM ' + table + ' WHERE ' + where + ' ORDER BY rowid LIMIT 51 OFFSET @start')
          .all({ id: actor.profile, start })
      counts[table] = actor.r.data
        .prepare('SELECT COUNT(*) FROM ' + table + ' WHERE ' + where)
        .pluck()
        .get({ id: actor.profile }) as number
    }
    return section ? reply.code(404).send({ error: 'unknown' }) : counts
  })
  // Lanceur de la suite : les apps que ce compte peut ouvrir, vues de l'app qui demande (il faut avoir accès à celle-ci)
  app.get('/users/:id/suite', async (req, reply) => {
    const user = Number((req.params as { id: string }).id)
    if (!Number.isSafeInteger(user) || user <= 0 || !accessOf(user, req.serviceApp!).allowed) return reply.code(404).send({ error: 'not_found' })
    return { apps: suiteApps(user, req.serviceApp!) }
  })
  app.get('/social/profiles', async (req, reply) => {
    const user = Number(req.headers['x-connect-user']),
      channel = String(req.headers['x-social-channel'])
    if (!Number.isSafeInteger(user) || !authorized(user, req.serviceApp!, channel)) return reply.code(403).send({ error: 'forbidden' })
    return profiles(channel, user)
  })
  app.get('/social/ws', { websocket: true }, (socket, req) => {
    const actor = serviceIdentity(req)
    if (!actor) return socket.close(4003, 'forbidden')
    const { r, user, profile, app, channel } = actor
    r.connectSocket(
      socket,
      user,
      profile,
      app,
      async () =>
        authorized(user, app, channel) && !r.data.prepare('SELECT 1 FROM retired_profiles WHERE id=?').get(profile) ? ['social'] : null,
      req.log,
    )
  })
  app.route({
    method: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'],
    url: '/social/*',
    bodyLimit: 80 * 1024 * 1024,
    handler: async (req, reply) => {
      const actor = serviceIdentity(req)
      if (!actor) return reply.code(403).send({ error: 'forbidden' })
      return relay(req, reply, actor.r, actor.profile)
    },
  })
}

/**
 * Suite : les apps que ce compte peut ouvrir (lanceur, liens entre apps), CONNECT. en tête. « social » = même canal de
 * messages que l'app qui demande. Ne demande pas de canal : une installation neuve n'en a pas encore.
 */
export function suiteApps(user: number, client?: string) {
  const all = links()
  const channel = all.find((l) => l.client === client)?.channel
  const shared = new Set(channel ? all.filter((l) => l.channel === channel).map((l) => l.client) : [])
  const rows = db.prepare(`SELECT clientId, name, icon, uri FROM oauthClient WHERE NOT COALESCE(disabled,0) AND ${ONE_PER_APP} ORDER BY name`).all() as {
    clientId: string
    name: string | null
    icon: string | null
    uri: string | null
  }[]
  const https = (v: string | null) => (v && /^https:\/\//.test(v) ? v : null)
  return [
    { id: 'connect', name: 'CONNECT.', uri: config.publicUrl, icon: null, social: false },
    ...rows
      .filter((c) => accessOf(user, c.clientId).allowed)
      .map((c) => ({ id: c.clientId, name: c.name ?? c.clientId, uri: https(c.uri), icon: https(c.icon), social: shared.has(c.clientId) })),
  ]
}

/** L'app s'identifie par son secret (Authorization: Basic) */
function basicClient(auth: string | undefined, id: string) {
  if (!auth?.startsWith('Basic ')) return false
  const raw = Buffer.from(auth.slice(6), 'base64').toString()
  if (!raw.startsWith(id + ':') || raw.length <= id.length + 1) return false
  const row = db.prepare('SELECT clientSecret FROM oauthClient WHERE clientId=? AND NOT COALESCE(disabled,0)').get(id) as { clientSecret?: string } | undefined
  // Format du stockage OAuth Provider de Better Auth, SHA-256 en base64url.
  const digest = Buffer.from(createHash('sha256').update(raw.slice(id.length + 1)).digest('base64url'))
  const expected = Buffer.from(row?.clientSecret || '')
  return expected.length === digest.length && timingSafeEqual(expected, digest)
}

export function socialRoutes(
  app: FastifyInstance,
  full: preHandlerHookHandler,
  uid: (req: FastifyRequest) => number,
  admin: preHandlerHookHandler,
) {
  app.get('/admin/channels', { preHandler: admin }, async () => ({
    channels: db.prepare('SELECT key,owner FROM social_channels').all(),
    links: links(),
    clients: clients(),
    owners: config.serviceApps
      .filter((a) => a.token && db.prepare('SELECT 1 FROM oauthClient WHERE clientId=? AND NOT COALESCE(disabled,0)').get(a.clientId))
      .map((a) => a.clientId),
  }))
  app.put('/admin/channels', { preHandler: admin }, async (req, reply) => {
    const input = setup.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid' })
    const { key: channel, apps, owner } = input.data
    const old = db.prepare('SELECT owner FROM social_channels WHERE key=?').get(channel) as { owner: string } | undefined
    if (
      !apps.includes(owner) ||
      !config.serviceApps.some((a) => a.clientId === owner && a.token) ||
      (old && old.owner !== owner) ||
      apps.some(
        (id) =>
          !db.prepare('SELECT 1 FROM oauthClient WHERE clientId=? AND NOT COALESCE(disabled,0)').get(id) ||
          db.prepare('SELECT 1 FROM social_apps WHERE client=? AND channel!=?').get(id, channel),
      )
    )
      return reply.code(409).send({
        error: 'invalid',
        message: 'Vérifie l’application principale, les jetons de service et les affectations existantes.',
      })
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO social_channels VALUES(?,?)').run(channel, owner)
      db.prepare('DELETE FROM social_apps WHERE channel=?').run(channel)
      for (const client of new Set(apps)) db.prepare('INSERT INTO social_apps VALUES(?,?)').run(client, channel)
    })()
    rooms.get(channel)?.restrictApps(apps)
    return { ok: true }
  })
  // Passerelle serveur du client confidentiel ORGANIZE. Le canal est résolu ici,
  // jamais fourni par le navigateur. Aucun droit de gestion de comptes ni de création de profil.
  app.register(async (bridge) => {
    uploads(bridge)
    // Suite, pour toute app à secret sans messagerie (LAUNCH) : les apps que ce compte peut ouvrir. 401 : l'app s'identifie mal ;
    // 403 : ce compte n'a pas (ou plus) accès à l'app, qui peut alors fermer ses sessions.
    bridge.get('/federation/:app/apps', async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { app: id } = req.params as { app: string }
      if (!basicClient(req.headers.authorization, id)) return reply.code(401).send({ message: 'App inconnue' })
      const user = Number(req.headers['x-connect-user'])
      if (!Number.isSafeInteger(user) || user <= 0 || !accessOf(user, id).allowed) return reply.code(403).send({ message: 'Accès refusé' })
      return { apps: suiteApps(user, id) }
    })
    bridge.route({
      method: ['GET','POST','PATCH','DELETE','PUT'],
      url: '/federation/organize/*',
      bodyLimit: 80 * 1024 * 1024,
      handler: async (req,reply) => {
        const deny = () => reply.code(403).send({ message: 'Discussion inaccessible' })
        if (!basicClient(req.headers.authorization, 'organize')) return deny()
        const user = Number(req.headers['x-connect-user'])
        const link = links().find(l => l.client==='organize')
        if (!Number.isSafeInteger(user) || user <= 0 || !accessOf(user, 'organize').allowed) return deny()
        const route = (req.params as {'*':string})['*']
        // Suite : les apps que ce compte peut ouvrir (lanceur, liens entre apps) ; « social » = même canal de messages.
        // Ne demande pas de canal : une installation neuve n'en a pas encore
        if (route === 'apps' && req.method === 'GET') {
          reply.header('Cache-Control', 'private, no-store')
          return { apps: suiteApps(user, 'organize') }
        }
        if (!link || !authorized(user,'organize',link.channel)) return deny()
        const list = profiles(link.channel,user) as {id:number}[]
        if (route === 'profiles' && req.method==='GET') return {owner:link.owner, profiles:list}
        const profile = Number(req.headers['x-connect-profile'])
        if (!list.some(p=>p.id===profile)) return deny()
        return relay(req,reply,room(link.channel),profile)
      },
    })
  })
  app.get('/me/social', { preHandler: full }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const user = uid(req)
    const source = (req.query as { app?: string }).app
    return [
      ...new Set(
        links()
          .filter((l) => (!source || l.client === source) && accessOf(user, l.owner).allowed && accessOf(user, l.client).allowed)
          .map((l) => l.channel),
      ),
    ].map((channel) => ({ channel, owner: links().find((l) => l.channel === channel)?.owner, profiles: profiles(channel, user) }))
  })
  app.register(async (personal) => {
    uploads(personal)
    personal.route({
      method: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'],
      url: '/me/social/:channel/:profile/*',
      preHandler: full,
      handler: async (req, reply) => {
        const { channel, profile } = req.params as {
          channel: string
          profile: string
        }
        const user = uid(req)
        if (
          !links().some((l) => l.channel === channel && l.client === l.owner && accessOf(user, l.owner).allowed) ||
          !room(channel)
            .data.prepare('SELECT 1 FROM profiles WHERE id NOT IN (SELECT id FROM retired_profiles) AND id=? AND user_id=?')
            .get(Number(profile), user)
        )
          return reply.code(403).send({ error: 'forbidden' })
        return relay(req, reply, room(channel), Number(profile))
      },
    })
  })
}
