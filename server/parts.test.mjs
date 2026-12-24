import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

test('app de bureau rattachée au site : une règle, un accès, coupés ensemble', async (t) => {
  const dir = mkdtempSync(join(process.cwd(), 'server/test-'))
  t.after(() => rmSync(dir, { recursive: true }))
  Object.assign(process.env, { DATA_DIR: dir, CONNECT_URL: 'http://localhost:3100', SIGNUP: 'invite', SERVICE_APPS: '', MAIL_FROM: '', HCAPTCHA_SECRET: '', ADMIN_EMAIL: '' })
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 200 }))
  const outfile = join(dir, 'auth.mjs')
  await build({
    stdin: { contents: "export * from './server/src/auth';export * from './server/src/access';export * from './server/src/effects';export {db} from './server/src/db'", resolveDir: process.cwd() },
    bundle: true, format: 'esm', platform: 'node', outfile, packages: 'external',
  })
  const { db, initAuth, createAccount, accessOf, attachClient, grant, grantsOfClient, policyOf, revokeGrant, setPolicy, accessChanged, deleteClientAccess, appOf } = await import(outfile)
  t.after(() => db.close())
  await initAuth()
  for (const c of ['site', 'bureau']) {
    db.prepare("INSERT INTO oauthClient(clientId,name,redirectUris,disabled) VALUES (?,?,'[]',0)").run(c, c)
    setPolicy(c, { mode: 'invite' })
  }
  const id = async (n) => Number((await createAccount(`${n}@example.test`, n, null, 'user', true)).id)
  const [alice, bob, chloe] = [await id('alice'), await id('bob'), await id('chloe')]
  grant('site', alice, { role: 'admin', source: 'admin' })
  grant('bureau', alice, { source: 'admin' })
  grant('bureau', bob, { source: 'admin' })
  // Accès retiré sur le site : le rattachement ne le rend pas
  grant('site', chloe, { source: 'admin' })
  revokeGrant('site', chloe)
  grant('bureau', chloe, { source: 'admin' })

  assert.throws(() => attachClient('site', 'site'))
  assert.throws(() => attachClient('bureau', 'absent'))
  attachClient('bureau', 'site')
  attachClient('bureau', 'site')
  assert.throws(() => attachClient('site', 'bureau'))

  assert.deepEqual([accessOf(alice, 'site').role, accessOf(alice, 'bureau').role], ['admin', 'admin'])
  assert.deepEqual([accessOf(bob, 'site').allowed, accessOf(bob, 'bureau').allowed], [true, true])
  assert.deepEqual([accessOf(chloe, 'site').allowed, accessOf(chloe, 'bureau').allowed], [false, false])
  assert.equal(grantsOfClient('bureau').length, 3)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM app_grants WHERE client_id='bureau'").get().n, 0)
  setPolicy('bureau', { mode: 'request' })
  assert.equal(policyOf('site').mode, 'request')

  // Accès retiré à l'app : les jetons du bureau tombent aussi, ceux des autres comptes restent
  const token = (u, c) => db.prepare("INSERT INTO oauthAccessToken(token,clientId,userId,scopes,createdAt,expiresAt) VALUES (?,?,?,'[]',?,?)").run(`${c}-${u}`, c, u, new Date().toISOString(), new Date(Date.now() + 1e6).toISOString())
  for (const u of [alice, bob]) for (const c of ['site', 'bureau']) token(u, c)
  revokeGrant('site', bob)
  accessChanged(bob, 'site')
  assert.deepEqual(db.prepare('SELECT token FROM oauthAccessToken ORDER BY token').all().map((r) => r.token), [`bureau-${alice}`, `site-${alice}`])

  deleteClientAccess('bureau')
  assert.equal(appOf('bureau'), 'bureau')
  assert.equal(accessOf(alice, 'site').role, 'admin')
})
