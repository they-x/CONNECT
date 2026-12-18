#!/usr/bin/env node
// Copie le socle de la suite dans une app, ou vérifie qu'une app n'a pas modifié sa copie.
//   node socle/sync.mjs <dossier de l'app> [--slint]   copie (web, polices comprises ; Slint sur demande)
//   node <app>/src/socle/check.mjs                                 vérifie la copie d'une app (CI, avant un commit)
// Le socle ne se modifie que dans CONNECT (socle/), jamais dans une app : la copie d'une app est écrasée à chaque synchro.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const app = args.find((a) => !a.startsWith('--'))
if (!app) {
  console.error('Usage : node socle/sync.mjs <dossier de l’app> [--slint]')
  process.exit(2)
}
const root = resolve(app)
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]))

const targets = [['web', 'src/socle']]
// Slint : le global Suite, et les symboles des apps à côté (suite.slint les charge par @image-url("brand/…"))
if (args.includes('--slint')) targets.push(['slint', 'desktop/ui/socle'], ['web/brand', 'desktop/ui/socle/brand'])

const files = {}
for (const [from, to] of targets) {
  const src = join(here, from)
  const dst = join(root, to)
  // Le dossier du socle appartient au socle : il est remplacé en entier
  rmSync(dst, { recursive: true, force: true })
  for (const f of walk(src)) {
    const out = join(dst, relative(src, f))
    mkdirSync(dirname(out), { recursive: true })
    copyFileSync(f, out)
    files[relative(root, out).split('\\').join('/')] = sha(out)
  }
}
let revision = 'inconnue'
try {
  revision = execFileSync('git', ['-C', here, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()
} catch {
  /* hors dépôt */
}
const lock = { version: readFileSync(join(here, 'VERSION'), 'utf8').trim(), revision, files }
writeFileSync(join(root, 'src/socle/check.mjs'), readFileSync(join(here, 'check.mjs')))
writeFileSync(join(root, 'src/socle/socle.lock.json'), JSON.stringify(lock, null, 2) + '\n')
console.log(`Socle ${lock.version} (${revision}) copié dans ${root} : ${Object.keys(files).length} fichiers`)
