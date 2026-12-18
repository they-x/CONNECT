// Ce que l'app hôte fournit à la messagerie commune : son nom, l'accès au canal et ses gestes propres
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { AppId } from '../apps'
import type { SharedMedia, SocialPerson } from '../types'
import { avatarUrl, chatApi, type ChatApi, type ChatTransport } from './client'

export interface ChatHostProps {
  /** App qui affiche la messagerie */
  app: AppId
  transport: ChatTransport
  /** Message bref (toast de l'app) */
  toast: (text: string) => void
  /** Ouvrir une page de l'app (lien interne, sans recharger) */
  navigate: (href: string) => void
  /** Adresse d'une conversation dans l'app (« /messages/12 ») */
  chatHref: (chatId: string) => string
  /** Sans temps réel : relecture des conversations toutes les `poll` ms (0 : l'app reçoit les événements) */
  poll: number
  /** Lecture sur place d'un titre (DISTRACT) ; absente : la carte ouvre le contenu */
  play?: (m: SharedMedia) => Promise<void>
  /** Sélecteur de contenus propres à l'app (films, pages…), affiché au-dessus de la saisie */
  contentPicker?: (p: { onPick: (m: SharedMedia) => void; onClose: () => void }) => ReactNode
  /** Libellé du bouton du sélecteur */
  contentLabel?: string
  /** Fiche d'une personne dans l'app */
  personHref?: (p: SocialPerson) => string | undefined
}

interface ChatHost extends ChatHostProps {
  api: ChatApi
  /** Clé de cache propre au profil (changer de profil isole les requêtes) */
  key: (...parts: unknown[]) => unknown[]
  avatar: (p: Pick<SocialPerson, 'avatar'>) => string | undefined
}

const Ctx = createContext<ChatHost | null>(null)

export function ChatHostProvider({ children, ...props }: ChatHostProps & { children: ReactNode }) {
  const { base, owner } = props.transport
  const app = props.app
  const tools = useMemo(() => {
    const transport = { base, owner }
    return {
      api: chatApi(transport),
      key: (...parts: unknown[]) => ['socle-chat', base, ...parts],
      avatar: (p: Pick<SocialPerson, 'avatar'>) => avatarUrl(transport, p, app),
    }
  }, [base, owner, app])
  return <Ctx.Provider value={{ ...props, ...tools }}>{children}</Ctx.Provider>
}

export function useChatHost() {
  const v = useContext(Ctx)
  if (!v) throw new Error('ChatHostProvider manquant')
  return v
}
