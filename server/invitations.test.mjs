import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

test('invitation DISTRACT, inscription CONNECT et retour vers le client enregistré', async (t) => {
  const dir = mkdtempSync(join(process.cwd(), 'server/test-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const origin = 'http://localhost:3100'
  Object.assign(process.env, {
    DATA_DIR: dir, CONNECT_URL: origin, SIGNUP: 'invite', SERVICE_APPS: '', MAIL_FROM: '', HCAPTCHA_SECRET: '', ADMIN_EMAIL: '',
  })
  // Aucun mot de passe, compte ni service externe réel.
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 200 }))
  const outfile = join(dir, 'auth.mjs')
  await build({
    stdin: {
      contents: "export * from './server/src/auth';export * from './server/src/invites';export {db} from './server/src/db'",
      resolveDir: process.cwd(),
    },
    bundle: true, format: 'esm', platform: 'node', outfile, packages: 'external',
  })
  const { db, auth, initAuth, createAccount, createInvite, findInvite, invitationReturn } = await import(outfile)
  t.after(() => db.close())
  await initAuth()
  const inviter = await createAccount('alice@example.test', 'Alice', null, 'admin', true)
  const callback = 'https://distract.inferi.fr/api/auth/connect/callback'
  db.prepare("INSERT INTO oauthClient(clientId,redirectUris,disabled) VALUES ('distract',?,0)").run(JSON.stringify([callback]))
  const invite = createInvite(Number(inviter.id), { apps: ['distract'], email: 'bob@example.test' })
  assert.ok(invite.key)
  async function register(email) {
    return auth.handler(new Request(origin + '/api/auth/connect/register', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, invite: invite.key, name: 'Bob', password: randomUUID() }),
    }))
  }
  assert.equal((await register('autre@example.test')).status, 400)
  const result = await register('bob@example.test')
  assert.deepEqual(await result.json(), { ok: true, resume: 'https://distract.inferi.fr/api/auth/connect/start' })
  assert.ok(result.headers.has('set-cookie'))
  assert.equal(findInvite(invite.key), null)
  const grant = db.prepare("SELECT source FROM app_grants JOIN user ON user.id=app_grants.user_id WHERE email=? AND client_id='distract'").get('bob@example.test')
  assert.equal(grant.source, 'invite')
  assert.equal((await register('bob@example.test')).status, 400)
  assert.equal(invitationReturn(['distract', 'organize']), null)
  db.exec('UPDATE oauthClient SET disabled=1')
  assert.equal(invitationReturn(['distract']), null)
  db.prepare('UPDATE oauthClient SET disabled=0,redirectUris=?').run(JSON.stringify([callback + '-autre']))
  assert.equal(invitationReturn(['distract']), null)
})
