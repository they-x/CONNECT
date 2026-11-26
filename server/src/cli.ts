// Commandes d'administration : node dist/index.js <commande> …
//   create-user <email> <nom> [--admin]    (mot de passe demandé au clavier, ou CONNECT_PASSWORD)
//   set-password <email>                    (idem)
//   set-role <email> <user|admin>
//   invite [--email adresse] [--note texte] (invitation au nom du premier admin)
//   create-client <nom> <web|public|device> <adresse de retour>… [--skip-consent]
//   list-clients
//   import-distract <distract.db> [--secret-file fichier]  (comptes, mots de passe, liaisons, 2FA ; voir README)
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
        const [email, ...name] = args.filter((a) => a !== '--admin')
        if (!email) throw new Error('Usage : create-user <email> <nom> [--admin]')
        const pw = await askHidden('Mot de passe : ')
        const u = await createAccount(email, name.join(' '), pw, isAdmin ? 'admin' : 'user', true)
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
        console.log(r.changes ? `Rôle ${role} donné à ${email}` : 'Compte introuvable')
        break
      }
      case 'invite': {
        const email = flag(args, '--email') ?? null
        const note = flag(args, '--note') ?? 'Créée en ligne de commande'
        const admin = db.prepare(`SELECT id FROM "user" WHERE role = 'admin' ORDER BY id LIMIT 1`).get() as { id: number } | undefined
        if (!admin) throw new Error('Aucun admin : crée-le d’abord (create-user … --admin)')
        const { createInvite } = await import('./invites')
        const inv = createInvite(admin.id, true, email, note)!
        console.log(`Invitation valable 7 jours :\n${inv.url}`)
        break
      }
      case 'create-client': {
        const skip = args.includes('--skip-consent')
        const [name, kind, ...redirects] = args.filter((a) => a !== '--skip-consent')
        if (!name || !['web', 'public', 'device'].includes(kind) || !redirects.length) throw new Error('Usage : create-client <nom> <web|public|device> <adresse de retour>… [--skip-consent]')
        const out = (await auth.api.adminCreateOAuthClient({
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
          },
        })) as { client_id: string; client_secret?: string }
        console.log(`client_id : ${out.client_id}`)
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
        if (!args[0]) throw new Error('Usage : import-distract <distract.db> [--secret-file fichier]')
        const { importDistract } = await import('./importDistract')
        const r = await importDistract(args[0], secretFile ? readFileSync(secretFile, 'utf8').trim() : null)
        console.log(r)
        break
      }
      default:
        throw new Error(`Commande inconnue : ${cmd}`)
    }
  } catch (e) {
    console.error((e as Error).message)
    process.exit(1)
  }
  process.exit(0)
}
