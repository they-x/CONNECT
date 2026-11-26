// Serveur de CONNECT. en un seul fichier (dépendances gardées dans node_modules) + informations de version
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const here = new URL('.', import.meta.url)
const { version } = JSON.parse(await readFile(new URL('../package.json', here), 'utf8'))
let revision = 'local'
try {
  revision = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()
} catch {}
await build({
  entryPoints: [new URL('src/index.ts', here).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  outfile: new URL('dist/index.js', here).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
  logLevel: 'warning',
})
await mkdir(new URL('dist', here), { recursive: true })
await writeFile(new URL('dist/build.json', here), JSON.stringify({ version, revision, builtAt: new Date().toISOString() }) + '\n')
