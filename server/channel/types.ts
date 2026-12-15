export type Id = string
// ---- Social (la personne = le profil)
/** Ce qu'un profil regarde ou écoute */
export interface Activity {
  kind: 'video' | 'live' | 'music'
  title: string
  /** « S2 E5 · Le titre », artiste, programme en cours… */
  subtitle?: string
  imageUrl?: string
  /** Page interne à ouvrir (« /video/title/movie-603 ») */
  href?: string
  mediaId?: string
  startedAt: number
  paused?: boolean
  /** Position et durée (s) au moment `at` */
  position?: number
  duration?: number
  at: number
}

export interface Presence {
  status: 'online' | 'offline'
  activity?: Activity
  /** Dernière connexion (ms), hors ligne seulement */
  lastSeen?: number
}

export type SocialRelation = 'self' | 'family' | 'friend' | 'incoming' | 'outgoing' | 'blocked' | 'blocked_by' | 'none'

export interface SocialPerson {
  id: Id
  handle: string
  name: string
  color: number
  avatar?: string
  bio?: string
  relation: SocialRelation
  /** Compte administrateur de DISTRACT : badge [ADMIN] rouge à côté du pseudo, partout */
  admin?: boolean
  /** Amis, famille et soi seulement */
  presence?: Presence
}

export interface SocialMe extends SocialPerson {
  shareActivity: boolean
  discoverable: boolean
  invisible: boolean
}

export interface SocialNotification {
  id: number
  kind: string
  actor?: SocialPerson
  data: Record<string, unknown>
  createdAt: number
  read: boolean
}

export interface FriendsOverview {
  friends: SocialPerson[]
  incoming: (SocialPerson & { at: number })[]
  outgoing: (SocialPerson & { at: number })[]
  blocked: SocialPerson[]
}

// ---- Chat
/** Contenu de DISTRACT partagé dans un message */
export interface SharedMedia {
  kind: 'movie' | 'series' | 'episode' | 'album' | 'track' | 'artist' | 'playlist' | 'channel' | 'book' | 'game' | 'party' | 'video' | 'ytplaylist'
  id: string
  title: string
  subtitle?: string
  imageUrl?: string
  /** Page interne (« /video/title/movie-603 ») */
  href: string
}

/** Pièce jointe d'un message (adresse relative à l'API, membres de la conversation seulement) */
export interface ChatFile {
  id: string
  kind: 'image' | 'gif' | 'video' | 'audio' | 'file'
  name: string
  mime: string
  size: number
  width?: number
  height?: number
  path: string
}

/** Message auquel on répond (extrait) */
export interface ChatReply {
  id: number
  authorId: string | null
  /** Extrait du texte, ou nature de la pièce jointe ; vide : message supprimé */
  text: string
}

export interface ChatMessage {
  id: number
  chatId: string
  /** null : message du système (« Lucas a ajouté Maïté ») */
  authorId: string | null
  body: string
  media?: SharedMedia
  files?: ChatFile[]
  replyTo?: ChatReply
  /** Emoji → ids des profils qui ont réagi */
  reactions: Record<string, string[]>
  createdAt: number
  editedAt?: number
  deleted?: boolean
}

export interface ChatSummary {
  id: string
  kind: 'direct' | 'group' | 'support' | 'party'
  /** Nom du groupe ; pour un message privé, celui de l'autre personne */
  title: string
  members: SocialPerson[]
  last?: ChatMessage
  unread: number
  /** Dernier message lu par chaque membre (accusés de lecture) */
  readBy: Record<string, number>
  createdAt: number
  ownerId?: string
}
