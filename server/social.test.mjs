import { test } from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import websocket from '@fastify/websocket'
import Fastify from 'fastify'
import './build-channel.mjs'

test('deux applications liées partagent un canal, les profils et les canaux restent isolés', async (t) => {
  const dir = mkdtempSync(join(process.cwd(), 'server/dist/test-'))
  process.env.DATA_DIR = dir
  process.env.SERVICE_APPS = 'distract,organize,autre'
  for (const name of ['DISTRACT', 'ORGANIZE', 'AUTRE']) process.env['SERVICE_TOKEN_' + name] = 'x'.repeat(48)
  const outfile = join(dir, 'social.mjs')
  copyFileSync('server/dist/channel.cjs', join(dir, 'channel.cjs'))
  await build({
    stdin: { contents: "export * from './server/src/social';export {db} from './server/src/db'", resolveDir: process.cwd() },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    packages: 'external',
    plugins: [
      {
        name: 'droits',
        setup(b) {
          b.onResolve({ filter: /^\.\/access$/ }, () => ({ path: 'access', namespace: 'mock' }))
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const ONE_PER_APP="1";export const accessOf=(u)=>({allowed:u>0 && u<4})' }))
        },
      },
    ],
  })
  const { socialRoutes, serviceSocial, db } = await import(outfile)
  const app = Fastify()
  t.after(async () => {
    await app.close()
    db.close()
    rmSync(dir, { recursive: true })
  })
  db.exec(
    "CREATE TABLE user(id INTEGER PRIMARY KEY,name TEXT,role TEXT);INSERT INTO user VALUES (1,'A','user'),(2,'B','user'),(3,'C','user');CREATE TABLE oauthClient(clientId TEXT,disabled INTEGER);INSERT INTO oauthClient VALUES ('distract',0),('organize',0),('autre',0)",
  )
  db.exec('ALTER TABLE oauthClient ADD COLUMN clientSecret TEXT')
  db.exec('ALTER TABLE oauthClient ADD COLUMN name TEXT;ALTER TABLE oauthClient ADD COLUMN icon TEXT;ALTER TABLE oauthClient ADD COLUMN uri TEXT')
  db.exec("UPDATE oauthClient SET name=upper(clientId), uri='https://'||clientId||'.inferi.fr'")
  db.prepare("UPDATE oauthClient SET clientSecret=? WHERE clientId='organize'").run((await import('node:crypto')).createHash('sha256').update('test').digest('base64url'))
  await app.register(websocket)
  socialRoutes(
    app,
    async () => {},
    (req) => Number(req.headers.test),
    async () => {},
  )
  app.addHook('onRequest', async (req) => {
    req.serviceApp = req.headers.client
  })
  await app.register(serviceSocial, { prefix: '/service' })
  for (const [key, owner, apps] of [
    ['cle1', 'distract', ['distract', 'organize']],
    ['cle2', 'autre', ['autre']],
  ]) {
    const res = await app.inject({ method: 'PUT', url: '/admin/channels', payload: { key, owner, apps } })
    assert.equal(res.statusCode, 200, res.body)
  }
  async function call(user, path, payload, client = 'distract', profile = user, channel = 'cle1', status = 200) {
    const res = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/service/social/' + path,
      payload,
      headers: {
        client,
        'x-connect-user': user,
        'x-connect-profile': profile,
        'x-social-channel': channel,
        'x-connect-person': Buffer.from(JSON.stringify({ name: 'Profil' + profile, color: 1, created: 123, avatar: 555 })).toString('base64url'),
      },
    })
    assert.equal(res.statusCode, status, res.body)
    return res.json()
  }
  const a = await call(1, 'me')
  await call(2, 'me')
  await call(2, 'friends', { handle: a.handle })
  await call(1, 'friends/2/accept', {})
  assert.equal((await call(1, 'friends', null, 'organize')).friends[0].id, '2')
  assert.equal((await call(1, 'friends', null, 'organize')).friends[0].avatar, '/avatars/2.555')
  const relay = (profile, auth = 'test') => app.inject({url:'/federation/organize/chats',headers:{authorization:'Basic '+Buffer.from('organize:'+auth).toString('base64'),'x-connect-user':'1','x-connect-profile':String(profile)}})
  assert.equal((await relay(2)).statusCode,403)
  assert.equal((await relay(1,'bad')).statusCode,403)
  // Suite : apps ouvertes au compte, celles du même canal marquées « social »
  const suite = (user) => app.inject({url:'/federation/organize/apps',headers:{authorization:'Basic '+Buffer.from('organize:test').toString('base64'),'x-connect-user':String(user)}})
  const apps = (await suite(1)).json().apps
  assert.deepEqual(apps.map((x) => x.id), ['connect', 'autre', 'distract', 'organize'])
  assert.deepEqual(apps.map((x) => x.social), [false, false, true, true])
  assert.equal(apps[2].uri, 'https://distract.inferi.fr')
  assert.equal((await suite(4)).statusCode, 403)
  // Route commune aux autres apps à secret : 401 si l'app s'identifie mal, 403 si le compte n'y a pas accès
  db.prepare("UPDATE oauthClient SET clientSecret=? WHERE clientId='autre'").run((await import('node:crypto')).createHash('sha256').update('cle').digest('base64url'))
  const other = (user, secret = 'cle', id = 'autre') => app.inject({ url: `/federation/${id}/apps`, headers: { authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'x-connect-user': String(user) } })
  assert.deepEqual((await other(1)).json().apps.map((x) => x.id), apps.map((x) => x.id))
  assert.equal((await other(4)).statusCode, 403)
  assert.equal((await other('x')).statusCode, 403)
  assert.equal((await other(1, 'faux')).statusCode, 401)
  assert.equal((await other(1, '')).statusCode, 401)
  assert.equal((await other(1, 'cle', 'inconnue')).statusCode, 401)
  // Même liste pour une app de service (DISTRACT), avec les droits du compte
  const service = (user, client) => app.inject({ url: `/service/users/${user}/suite`, headers: { client } })
  assert.deepEqual((await service(1, 'distract')).json().apps, apps)
  assert.equal((await service(4, 'distract')).statusCode, 404)
  const shared = (await app.inject({ url: '/me/social?app=organize', headers: { test: 2 } })).json()
  assert.equal(shared[0].owner, 'distract')
  const chat = await call(2, 'chats', { members: ['1'] })
  assert.equal((await relay(1)).json()[0].id,chat.id)
  const upload = await app.inject({
    method: 'POST',
    url: '/me/social/cle1/1/chats/' + chat.id + '/files',
    headers: { test: 1, 'content-type': 'application/octet-stream', 'x-file-name': 'test.txt' },
    payload: Buffer.from('texte de test'),
  })
  assert.equal(upload.statusCode, 200, upload.body)
  const oversized = await app.inject({
    method: 'POST',
    url: '/me/social/cle1/1/chats/' + chat.id + '/files',
    headers: { test: 1, 'content-type': 'application/octet-stream', 'x-file-name': 'trop-grand.txt' },
    payload: Buffer.alloc(50 * 1024 * 1024 + 1, 'a'),
  })
  assert.equal(oversized.statusCode, 413, oversized.body)
  await call(1, 'chats/' + chat.id + '/messages', { files: ['1','2','3','4','5','6','7'] }, 'distract', 1, 'cle1', 400)
  const attached = await call(1, 'chats/' + chat.id + '/messages', { files: [upload.json().id] })
  const file = '/me/social/cle1/2' + attached.files[0].path.replace(/^\/social/, '')
  assert.equal((await app.inject({ url: file, headers: { test: 2 } })).body, 'texte de test')
  assert.equal((await app.inject({ url: file, headers: { test: 3 } })).statusCode, 403)
  const ws = await app.injectWS('/service/social/ws', {
    headers: { client: 'organize', 'x-connect-user': '2', 'x-connect-profile': '2', 'x-social-channel': 'cle1' },
  })
  const scoped = await app.injectWS('/service/social/ws', {
    headers: { client: 'distract', 'x-connect-user': '2', 'x-connect-profile': '2', 'x-social-channel': 'cle1',
      'x-connect-person': Buffer.from(JSON.stringify({name:'Profil2',color:1,created:123,avatar:555})).toString('base64url') },
  })
  const frame = { kind:'support', chatId:'44', event:{ type:'chat.message', chatId:'44', message:{body:'aide'} } }
  await call(2, 'room', frame, 'organize', 2, 'cle1', 403)
  await call(2, 'room', {...frame,chatId:'42'}, 'distract', 2, 'cle1', 400)
  const privateMessage = new Promise((resolve,reject) => {
    const timer=setTimeout(()=>reject(Error('Assistance inaccessible')),2000)
    scoped.on('message', raw=>{
      const msg=JSON.parse(raw.toString())
      if(msg.type==='chat.message') {clearTimeout(timer);resolve(msg)}
    })
  })
  const event = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Message temps réel absent')), 2000)
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString())
      if (msg.type === 'chat.message') {
        clearTimeout(timer)
        resolve(msg.message.body)
      }
    })
  })
  await call(2, 'room', frame)
  assert.deepEqual(await privateMessage,frame.event)
  scoped.terminate()
  await call(1, 'chats/' + chat.id + '/messages', { body: 'salut' }, 'organize')
  assert.equal(await event, 'salut')
  ws.terminate()
  assert.equal((await call(2, 'chats/' + chat.id + '/messages')).at(-1).body, 'salut')
  await call(3, 'chats/' + chat.id + '/messages', null, 'distract', 3, 'cle1', 404)
  await call(2, 'me', null, 'organize', 1, 'cle1', 403)
  await call(1, 'me', null, 'autre', 1, 'cle1', 403)
  assert.deepEqual(await call(1, 'chats', null, 'autre', 1, 'cle2'), [])
  assert.equal((await app.inject({ url: '/me/social/cle1/1/chats', headers: { test: 1 } })).json().length, 1)
  assert.equal((await call(1, 'inventory')).friendships, 1)
  await call(1, 'inventory', null, 'organize', 1, 'cle1', 403)
  const group = await call(1, 'chats', { members: ['2'], title: 'Amis' })
  assert.equal((await call(2, 'chats/' + group.id, null, 'organize')).kind, 'group')
  const msg = await call(1, 'chats/' + group.id + '/messages', { body: 'Nouveau' })
  const result = await call(2, 'chats/' + group.id + '/messages/' + msg.id + '/reactions', { emoji: '👍' }, 'organize')
  assert.deepEqual(result.reactions['👍'], ['2'])
  const graph = await call(1, 'graph', {
    profiles: [
      [1, 1, 123],
      [2, 2, 123],
      [3, 3, 123],
    ],
  })
  assert.ok(graph.notices.some((n) => n.recipient === 2 && n.chat === Number(group.id)))
  assert.deepEqual(
    (
      await call(1, 'graph', {
        profiles: [
          [1, 1, 123],
          [2, 2, 123],
        ],
        cursor: graph.next,
      })
    ).notices,
    [],
  )
  assert.deepEqual(
    (await app.inject({ url: '/me/social?app=autre', headers: { test: 1 } })).json().map((c) => c.channel),
    ['cle2'],
  )
  const socket = (id) => app.injectWS('/service/social/ws', {
    headers: { client: 'organize', 'x-connect-user': id, 'x-connect-profile': id, 'x-social-channel': 'cle1' },
  })
  const removed = await socket('2')
  const closed = once(removed, 'close', { signal: AbortSignal.timeout(2000) })
  const reduced = await call(1, 'graph', { profiles: [[1, 1, 123], [2, 2, 456]] })
  assert.equal((await closed)[0], 4001)
  assert.deepEqual(reduced.friends, [])
  assert.ok(!reduced.people.some((p) => p.profile_id === 2))
  assert.ok(!reduced.notices.some((n) => n.recipient === 2))
  assert.deepEqual((await call(1, 'friends')).friends, [])
  await call(1, 'chats/' + chat.id + '/messages', { body: 'profil retiré' }, 'distract', 1, 'cle1', 403)
  await call(2, 'me', null, 'distract', 2, 'cle1', 403)
  assert.equal((await app.inject({ url: file, headers: { test: 2 } })).statusCode, 403)
  await call(1, 'graph', { profiles: [[1, 1, 123], [2, 2, 123]] })
  assert.equal((await call(1, 'friends')).friends[0].id, '2')
  await call(1, 'blocks/2', {})
  await call(2, 'chats/' + chat.id + '/messages', { body: 'refus' }, 'organize', 2, 'cle1', 403)
  await call(1, 'graph', { profiles: [[1, 1, 123]] })
  await call(2, 'me', null, 'organize', 2, 'cle1', 403)
  const unlinked = await socket('1')
  const revoked = once(unlinked, 'close', { signal: AbortSignal.timeout(2000) })
  await app.inject({ method: 'PUT', url: '/admin/channels', payload: { key: 'cle1', owner: 'distract', apps: ['distract'] } })
  assert.equal((await revoked)[0], 4003)
  await call(1, 'chats', null, 'organize', 1, 'cle1', 403)
  await call(1, 'me')
})
