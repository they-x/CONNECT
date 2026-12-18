// La suite inferi.fr : CONNECT. est la base (identité, accès, canaux), les apps s'y branchent.
// Seule liste des apps connues des clients ; CONNECT dit lesquelles sont activées pour un compte.
import connectSymbol from './brand/connect.svg'
import distractSymbol from './brand/distract.svg'
import organizeSymbol from './brand/organize.svg'

export type AppId = 'connect' | 'distract' | 'organize'

export interface SuiteApp {
  id: AppId
  /** Nom affiché, avec son point final quand la marque en a un */
  name: string
  /** Ce que fait l'app, en quelques mots (lanceur) */
  tagline: string
  /** Adresse publique ; remplaçable en développement par configureSuite */
  origin: string
  /** Symbole vectoriel (trame de points) */
  symbol: string
}

const DEFAULTS: Record<AppId, SuiteApp> = {
  connect: { id: 'connect', name: 'CONNECT.', tagline: 'Compte, accès et appareils', origin: 'https://connect.inferi.fr', symbol: connectSymbol },
  distract: { id: 'distract', name: 'DISTRACT', tagline: 'Films, musique, jeux et livres', origin: 'https://distract.inferi.fr', symbol: distractSymbol },
  organize: { id: 'organize', name: 'ORGANIZE.', tagline: 'Notes, documents et bases', origin: 'https://organize.inferi.fr', symbol: organizeSymbol },
}

let suite: Record<AppId, SuiteApp> = { ...DEFAULTS }

/** Adresses propres à un environnement (développement, essais) : `configureSuite({ organize: 'http://localhost:5173' })` */
export function configureSuite(origins: Partial<Record<AppId, string>>) {
  suite = Object.fromEntries(
    (Object.keys(DEFAULTS) as AppId[]).map((id) => [id, { ...DEFAULTS[id], origin: (origins[id] ?? DEFAULTS[id].origin).replace(/\/$/, '') }]),
  ) as Record<AppId, SuiteApp>
}

export const suiteApp = (id: AppId) => suite[id]
export const suiteApps = () => Object.values(suite)
export const isAppId = (v: unknown): v is AppId => typeof v === 'string' && Object.hasOwn(DEFAULTS, v)

/** Adresse absolue d'une page d'une app de la suite */
export function appUrl(app: AppId, path = '/') {
  return suite[app].origin + (path.startsWith('/') ? path : '/' + path)
}

/** App activée pour le compte, telle que CONNECT la décrit (GET …/apps) */
export interface ActiveApp {
  id: string
  name: string
  uri: string | null
  icon: string | null
  /** L'app partage le canal social de celle qui demande (messages communs) */
  social: boolean
}

/** Apps activées, dans l'ordre de la suite ; une app inconnue du socle garde le nom et l'adresse donnés par CONNECT */
export function activeSuite(list: ActiveApp[] | undefined) {
  const known = suiteApps()
  return (list ?? [])
    .map((a) => {
      const app = isAppId(a.id) ? suite[a.id] : undefined
      return {
        id: a.id,
        name: app?.name ?? a.name,
        tagline: app?.tagline ?? '',
        url: app?.origin ?? a.uri ?? '',
        symbol: app?.symbol ?? a.icon ?? '',
        social: a.social,
      }
    })
    .filter((a) => /^https?:\/\//.test(a.url))
    .sort((x, y) => {
      const ix = known.findIndex((k) => k.id === x.id)
      const iy = known.findIndex((k) => k.id === y.id)
      return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy)
    })
}
