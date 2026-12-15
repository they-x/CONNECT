import { test } from 'node:test'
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
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const accessOf=(u)=>({allowed:u>0 && u<4})' }))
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
        'x-connect-person': Buffer.from(JSON.stringify({ name: 'Profil' + profile, color: 1, created: 123 })).toString('base64url'),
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
  const chat = await call(2, 'chats', { members: ['1'] })
  const upload = await app.inject({
    method: 'POST',
    url: '/me/social/cle1/1/chats/' + chat.id + '/files',
    headers: { test: 1, 'content-type': 'application/octet-stream', 'x-file-name': 'test.txt' },
    payload: Buffer.from('texte de test'),
  })
  assert.equal(upload.statusCode, 200, upload.body)
  const attached = await call(1, 'chats/' + chat.id + '/messages', { files: [upload.json().id] })
  const file = '/me/social/cle1/2' + attached.files[0].path.replace(/^\/social/, '')
  assert.equal((await app.inject({ url: file, headers: { test: 2 } })).body, 'texte de test')
  assert.equal((await app.inject({ url: file, headers: { test: 3 } })).statusCode, 403)
  const ws = await app.injectWS('/service/social/ws', {
    headers: { client: 'organize', 'x-connect-user': '2', 'x-connect-profile': '2', 'x-social-channel': 'cle1' },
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
  await call(1, 'blocks/2', {})
  await call(2, 'chats/' + chat.id + '/messages', { body: 'refus' }, 'organize', 2, 'cle1', 403)
  await call(1, 'graph', { profiles: [[1, 1, 123]] })
  await call(2, 'me', null, 'organize', 2, 'cle1', 403)
  await app.inject({ method: 'PUT', url: '/admin/channels', payload: { key: 'cle1', owner: 'distract', apps: ['distract'] } })
  await call(2, 'chats', null, 'organize', 2, 'cle1', 403)
})
