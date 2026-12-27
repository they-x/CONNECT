// Commandes d'administration : node dist/index.js <commande> …
//   create-user <email> <nom> [--admin]    (mot de passe demandé au clavier, ou CONNECT_PASSWORD)
//               --no-password [--google <identifiant>] [--unverified]   (reprise d'une autre app : connexion par Google ou
//               « mot de passe oublié » ; aucun e-mail n'est envoyé)
//   set-password <email>                    (idem)
//   set-role <email> <user|admin>
//   invite [--app id]… [--admin] [--uses n] [--email adresse] [--note texte] (invitation au nom du premier admin)
//   grant <email> <app> [user|admin]        (accès à une app)   ·   revoke <email> <app>
//   policy <app> <open|invite|request|admins|closed>
//   create-client <nom> <web|public|device> <adresse de retour>… [--skip-consent] [--logout adresse]… [--mode open|invite|request|admins|closed]
//                                           [--id identifiant] [--uri adresse de l’app] [--icon image] [--if-missing]
//   list-clients
//   import-distract <distract.db> [--secret-file fichier] [--client distract]  (comptes, mots de passe, liaisons, 2FA, invitations, accès ; voir README)
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { readFileSync } from 'node:fs'

async function askHidden(prompt: string) {
  if (process.env.CONNECT_PASSWORD) return process.env.CONNECT_PASSWORD
  let muted = false
  const out = new Writable({
    write(chunk, enc, cb) {
      if (!muted) process.stdout.write(chunk, enc)
      cb()
    },
  })
  const rl = createInterface({ input: process.stdin, output: out, terminal: true })
  const answer = new Promise<string>((resolve) => rl.question(prompt, (a) => (rl.close(), process.stdout.write('\n'), resolve(a))))
  muted = true
  return answer
}

const flag = (args: string[], name: string) => {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  const v = args[i + 1]
  args.splice(i, 2)
  return v
}

export async function runCli(): Promise<boolean> {
  const [cmd, ...args] = process.argv.slice(2)
  if (!cmd || cmd === 'serve') return false
  const { auth, createAccount, initAuth, setPassword } = await import('./auth')
  const { db } = await import('./db')
  await initAuth()
  try {
    switch (cmd) {
      case 'create-user': {
        const isAdmin = args.includes('--admin')
        const google = flag(args, '--google') ?? null
        const noPassword = args.includes('--no-password')
        const verified = !args.includes('--unverified')
        const [email, ...name] = args.filter((a) => !['--admin', '--no-password', '--unverified'].includes(a))
        if (!email) throw new Error('Usage : create-user <email> <nom> [--admin] [--no-password [--google <identifiant>] [--unverified]]')
        if (google && !/^\d{5,30}$/.test(google)) throw new Error('--google : identifiant numérique du compte Google')
        if (google && db.prepare("SELECT 1 FROM account WHERE providerId = 'google' AND accountId = ?").get(google)) throw new Error('Ce compte Google est déjà lié à un autre compte')
        const pw = noPassword ? null : await askHidden('Mot de passe : ')
        const u = await createAccount(email, name.join(' '), pw, isAdmin ? 'admin' : 'user', verified)
        if (google) await (await auth.$context).internalAdapter.linkAccount({ userId: u.id, providerId: 'google', accountId: google })
        console.log(`Compte ${u.email} créé (n° ${u.id}${isAdmin ? ', admin' : ''})`)
        break
      }
      case 'set-password': {
        if (!args[0]) throw new Error('Usage : set-password <email>')
        await setPassword(args[0], await askHidden('Nouveau mot de passe : '))
        console.log('Mot de passe changé, sessions et apps déconnectées')
        break
      }
      case 'set-role': {
        const [email, role] = args
        if (!email || (role !== 'user' && role !== 'admin')) throw new Error('Usage : set-role <email> <user|admin>')
        const r = db.prepare('UPDATE "user" SET role = ? WHERE lower(email) = ?').run(role, email.toLowerCase())
        const u = db.prepare('SELECT id FROM "user" WHERE lower(email) = ?').get(email.toLowerCase()) as { id: number } | undefined
        if (u) (await import('./events')).emitUser(u.id)
        console.log(r.changes ? `Rôle ${role} donné à ${email}` : 'Compte introuvable')
        break
      }
      case 'invite': {
        const email = flag(args, '--email') ?? null
        const note = flag(args, '--note') ?? 'Créée en ligne de commande'
        const admin = db.prepare(`SELECT id FROM "user" WHERE role = 'admin' ORDER BY id LIMIT 1`).get() as { id: number } | undefined
        if (!admin) throw new Error('Aucun admin : crée-le d’abord (create-user … --admin)')
        const { createInvite } = await import('./invites')
        const apps: string[] = []
        for (let v = flag(args, '--app'); v; v = flag(args, '--app')) apps.push(v)
        const maxUses = Number(flag(args, '--uses') ?? 1)
        const appRole = args.includes('--admin') ? 'admin' : 'user'
        const inv = createInvite(admin.id, { apps, email, note, maxUses, appRole })
        if ('error' in inv) throw new Error(inv.error)
        console.log(`Invitation valable 7 jours${apps.length ? ` (${apps.join(', ')})` : ''} :\n${inv.url}`)
        break
      }
      case 'grant':
      case 'revoke': {
        const [email, clientId, role] = args
        if (!email || !clientId) throw new Error(`Usage : ${cmd} <email> <app>${cmd === 'grant' ? ' [user|admin]' : ''}`)
        const u = db.prepare('SELECT id FROM "user" WHERE lower(email) = ?').get(email.toLowerCase()) as { id: number } | undefined
        if (!u) throw new Error('Compte introuvable')
        const { grant, revokeGrant } = await import('./access')
        const { accessChanged } = await import('./effects')
        if (cmd === 'grant') grant(clientId, u.id, { role: role === 'admin' ? 'admin' : 'user', source: 'admin', exact: true })
        else revokeGrant(clientId, u.id)
        accessChanged(u.id, clientId)
        console.log(cmd === 'grant' ? `Accès à ${clientId} donné à ${email}` : `Accès à ${clientId} retiré à ${email}`)
        break
      }
      case 'policy': {
        const [clientId, mode] = args
        const { isMode, setPolicy } = await import('./access')
        if (!clientId || !isMode(mode)) throw new Error('Usage : policy <app> <open|invite|request|admins|closed>')
        setPolicy(clientId, { mode })
        ;(await import('./effects')).policyChanged(clientId)
        console.log(`Règle de ${clientId} : ${mode}`)
        break
      }
      case 'rename-client': {
        // Identifiant lisible pour une app maison (ex. « distract ») : seulement avant tout jeton ou accès
        const [from, to] = args
        if (!from || !to || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(to)) throw new Error('Usage : rename-client <client_id> <nouvel-id>')
        if (db.prepare('SELECT 1 FROM oauthClient WHERE clientId = ?').get(to)) throw new Error('Identifiant déjà pris')
        for (const t of ['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent']) if ((db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE clientId = ?`).get(from) as { n: number }).n) throw new Error('L’app a déjà des jetons ou des accords')
        const r = db.prepare('UPDATE oauthClient SET clientId = ? WHERE clientId = ?').run(to, from)
        if (!r.changes) throw new Error('App introuvable')
        db.prepare('UPDATE app_policies SET client_id = ? WHERE client_id = ?').run(to, from)
        db.prepare('UPDATE app_parts SET client_id = ? WHERE client_id = ?').run(to, from)
        db.prepare('UPDATE app_parts SET app_id = ? WHERE app_id = ?').run(to, from)
        ;(await import('./auth')).syncClientMetadata()
        console.log(`App renommée : ${to}`)
        break
      }
      case 'attach-client': {
        // Une seule app pour l'utilisateur : l'inscription du bureau (sans secret) rejoint celle du site
        const [clientId, app] = args
        if (!clientId || !app) throw new Error('Usage : attach-client <client_id> <app>')
        ;(await import('./access')).attachClient(clientId, app)
        ;(await import('./effects')).policyChanged(app)
        console.log(`${clientId} fait partie de ${app}`)
        break
      }
      case 'create-client': {
        const skip = args.includes('--skip-consent')
        const logout: string[] = []
        for (let v = flag(args, '--logout'); v; v = flag(args, '--logout')) logout.push(v)
        const mode = flag(args, '--mode')
        // Installation automatique : identifiant lisible et adresse de l'app
        const id = flag(args, '--id')
        const uri = flag(args, '--uri')?.replace(/\/$/, '')
        const icon = flag(args, '--icon')
        const ifMissing = args.includes('--if-missing')
        if (ifMissing) args.splice(args.indexOf('--if-missing'), 1)
        if (id && !/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) throw new Error('--id : minuscules, chiffres et tirets')
        if (uri && !/^https?:\/\//.test(uri)) throw new Error('--uri : adresse complète attendue')
        if (icon && !/^https:\/\//.test(icon)) throw new Error('--icon : adresse https attendue')
        if (id && db.prepare('SELECT 1 FROM oauthClient WHERE clientId = ?').get(id)) {
          if (!ifMissing) throw new Error('Identifiant déjà pris')
          console.log(`App ${id} déjà enregistrée`)
          break
        }
        const [name, kind, ...redirects] = args.filter((a) => a !== '--skip-consent')
        if (!name || !['web', 'public', 'device'].includes(kind) || !redirects.length) throw new Error('Usage : create-client <nom> <web|public|device> <adresse de retour>… [--skip-consent]')
        // Better Auth exige la session d'un admin pour créer une app : session éphémère du premier admin, fermée ensuite
        const admin = db.prepare(`SELECT id FROM "user" WHERE role = 'admin' ORDER BY id LIMIT 1`).get() as { id: number } | undefined
        if (!admin) throw new Error('Aucun admin : crée-le d’abord (create-user … --admin)')
        const ctx = await auth.$context
        const temp = await ctx.internalAdapter.createSession(String(admin.id), true)
        const { serializeSignedCookie } = await import('better-call')
        const cookie = (await serializeSignedCookie(ctx.authCookies.sessionToken.name, temp.token, ctx.secret)).split(';')[0]
        const out = (await auth.api
          .adminCreateOAuthClient({
          headers: new Headers({ cookie }),
          body: {
            client_name: name,
            redirect_uris: redirects,
            token_endpoint_auth_method: kind === 'web' ? 'client_secret_basic' : 'none',
            application_type: kind === 'web' ? 'web' : 'native',
            grant_types: kind === 'device' ? ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'] : ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            scope: 'openid profile email offline_access',
            skip_consent: skip,
            enable_end_session: true,
            require_pkce: true,
            ...(logout.length ? { post_logout_redirect_uris: logout } : {}),
          },
        })
          .finally(() => ctx.internalAdapter.deleteSession(temp.token))) as { client_id: string; client_secret?: string }
        const clientId = id ?? out.client_id
        if (id) db.prepare('UPDATE oauthClient SET clientId = ? WHERE clientId = ?').run(id, out.client_id)
        if (uri) db.prepare('UPDATE oauthClient SET uri = ? WHERE clientId = ?').run(uri, clientId)
        if (icon) db.prepare('UPDATE oauthClient SET icon = ? WHERE clientId = ?').run(icon, clientId)
        const { isMode, setPolicy } = await import('./access')
        setPolicy(clientId, { mode: isMode(mode) ? mode : 'invite' })
        ;(await import('./auth')).syncClientMetadata()
        console.log(`client_id : ${clientId}`)
        if (out.client_secret) console.log(`client_secret (affiché une seule fois) : ${out.client_secret}`)
        break
      }
      case 'list-clients': {
        for (const c of db.prepare('SELECT clientId, name, tokenEndpointAuthMethod, redirectUris, disabled FROM oauthClient').all() as Record<string, string>[])
          console.log(`${c.clientId}  ${c.name}  ${c.tokenEndpointAuthMethod}${c.disabled ? '  (désactivée)' : ''}  ${c.redirectUris}`)
        break
      }
      case 'import-distract': {
        const secretFile = flag(args, '--secret-file')
        const client = flag(args, '--client') ?? null
        if (!args[0]) throw new Error('Usage : import-distract <distract.db> [--secret-file fichier] [--client id-de-l-app]')
        const { importDistract } = await import('./importDistract')
        const r = await importDistract(args[0], secretFile ? readFileSync(secretFile, 'utf8').trim() : null, client)
        console.log(r)
        break
      }
      default:
        throw new Error(`Commande inconnue : ${cmd}`)
    }
  } catch (e) {
    const body = (e as { body?: { message?: string; error_description?: string; error?: string } }).body
    console.error(body?.error_description ?? body?.message ?? body?.error ?? ((e as Error).message || String(e)), process.env.CLI_DEBUG ? e : "")
    process.exit(1)
  }
  process.exit(0)
}
