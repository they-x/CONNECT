// Messages : conversations et amis à gauche, conversation ouverte à droite (l'une ou l'autre sur téléphone).
// Même disposition que la page Messages de DISTRACT ; l'app hôte pose l'en-tête et la hauteur.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, EyeOff, MessageSquarePlus, Search, UserPlus, X } from 'lucide-react'
import { useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import { cx } from '../cx'
import type { ChatSummary, SocialMe, SocialPerson } from '../types'
import { Chip, EmptyState, LoadFailed, PillButton, Skeleton } from '../ui'
import { ChatError } from './client'
import { AdminBadge, ChatAvatar, ChatView, PersonAvatar } from './ChatView'
import { messagePreview, noticeText, shortTime } from './format'
import { useChatHost } from './host'

export function Inbox({ chatId, onOpen }: { chatId?: string; onOpen: (chatId: string | null) => void }) {
  const { api, key, poll } = useChatHost()
  const me = useQuery({ queryKey: key('me'), queryFn: api.me, retry: false })
  const chats = useQuery({ queryKey: key('chats'), queryFn: api.chats, refetchInterval: poll || false })
  const friends = useQuery({ queryKey: key('friends'), queryFn: api.friends, refetchInterval: poll ? poll * 3 : false })
  const [creating, setCreating] = useState(false)
  const [tab, setTab] = useState<'chats' | 'friends'>('chats')
  const requests = friends.data?.incoming.length ?? 0

  if (me.isError)
    return (
      <EmptyState
        text={me.error instanceof ChatError && me.error.status === 403 ? 'Ce profil n’a pas accès aux messages.' : 'Les messages ne répondent pas.'}
        action={<PillButton onClick={() => void me.refetch()}>Réessayer</PillButton>}
      />
    )
  return (
    <main className="grid min-h-0 flex-1 grid-cols-[minmax(260px,340px)_minmax(0,1fr)] gap-4 max-md:grid-cols-[minmax(0,1fr)]">
      <aside className={cx('glass flex min-h-0 flex-col overflow-hidden rounded-[10px]', chatId && 'max-md:hidden')}>
        <div className="flex items-center gap-2 border-b border-line p-3">
          <Chip active={tab === 'chats'} className="h-9 px-3.5" onClick={() => setTab('chats')}>
            Conversations
          </Chip>
          <Chip active={tab === 'friends'} className="relative h-9 px-3.5" onClick={() => setTab('friends')}>
            Amis
            {requests > 0 && (
              <span className="ml-1.5 inline-grid h-5 min-w-5 place-items-center rounded-[8px] bg-accent px-1 text-[11px] font-extrabold text-accent-ink">{requests}</span>
            )}
          </Chip>
          <button
            type="button"
            aria-label="Nouveau message"
            title="Nouveau message"
            onClick={() => setCreating(true)}
            className="ml-auto grid h-9 w-9 place-items-center rounded-full border border-line-strong hover:border-text/40"
          >
            <MessageSquarePlus size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {tab === 'friends' ? (
            <Friends me={me.data} onWrite={(id) => (setTab('chats'), onOpen(id))} />
          ) : chats.isPending ? (
            Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="mb-2 h-16 rounded-[10px]" />)
          ) : chats.isError && !chats.data ? (
            <LoadFailed className="p-4" text="Tes conversations ne se chargent pas." retry={() => void chats.refetch()} />
          ) : chats.data?.length ? (
            chats.data.map((c) => <ChatItem key={c.id} chat={c} meId={me.data?.id} active={c.id === chatId} onOpen={() => onOpen(c.id)} />)
          ) : (
            <p className="p-4 text-[14px] text-muted">Aucune conversation. Écris à un ami avec le bouton « Nouveau message ».</p>
          )}
        </div>
      </aside>
      <section className={cx('glass min-h-0 overflow-hidden rounded-[10px]', !chatId && 'max-md:hidden')}>
        {chatId ? (
          <ChatView key={chatId} chatId={chatId} meId={me.data?.id} onBack={() => onOpen(null)} />
        ) : (
          <div className="grid h-full place-items-center p-6">
            <EmptyState text="Choisis une conversation, ou écris à un ami." action={<PillButton onClick={() => setCreating(true)}>Nouveau message</PillButton>} />
          </div>
        )}
      </section>
      {creating && <NewChatDialog onClose={() => setCreating(false)} onOpen={onOpen} />}
    </main>
  )
}

export function ChatItem({ chat, meId, active, onOpen }: { chat: ChatSummary; meId?: string; active: boolean; onOpen: () => void }) {
  const { chatHref } = useChatHost()
  const others = chat.members.filter((m) => m.id !== meId && m.relation !== 'self')
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    onOpen()
  }
  return (
    <a
      href={chatHref(chat.id)}
      onClick={open}
      aria-current={active ? 'page' : undefined}
      className={cx('flex items-center gap-3 rounded-[10px] px-2.5 py-2.5 transition-colors', active ? 'bg-glass-strong' : 'hover:bg-glass')}
    >
      <ChatAvatar chat={chat} meId={meId} size={44} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={cx('flex-1 truncate text-[15px]', chat.unread ? 'font-extrabold' : 'font-bold')}>{chat.title}</span>
          {chat.last && <span className="shrink-0 text-[12px] text-faint">{shortTime(chat.last.createdAt)}</span>}
        </span>
        <span className="flex items-center gap-2">
          <span className={cx('flex-1 truncate text-[13px]', chat.unread ? 'text-text' : 'text-muted')}>
            {chat.last ? messagePreview(chat.last, meId, others) : 'Nouvelle conversation'}
          </span>
          {chat.unread > 0 && (
            <span className="grid h-5 min-w-5 place-items-center rounded-[8px] bg-accent px-1 text-[11px] font-extrabold text-accent-ink">
              {chat.unread > 99 ? '99+' : chat.unread}
            </span>
          )}
        </span>
      </span>
    </a>
  )
}

/** Nouveau message : un ami (message privé) ou plusieurs (groupe, avec un nom facultatif) */
export function NewChatDialog({ onClose, onOpen }: { onClose: () => void; onOpen: (chatId: string) => void }) {
  const { api, key, toast } = useChatHost()
  const qc = useQueryClient()
  const friends = useQuery({ queryKey: key('friends'), queryFn: api.friends })
  const [picked, setPicked] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [title, setTitle] = useState('')
  const list = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return (friends.data?.friends ?? []).filter((p) => !f || p.name.toLowerCase().includes(f) || p.handle.includes(f))
  }, [friends.data, filter])
  const create = useMutation({
    mutationFn: () => api.openChat(picked, picked.length > 1 ? title.trim() || undefined : undefined),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: key('chats') })
      onClose()
      onOpen(c.id)
    },
    onError: () => toast('Impossible de créer la conversation'),
  })
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))

  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-bg/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Nouveau message"
        className="glass-float flex max-h-[80dvh] w-full max-w-[440px] flex-col rounded-[10px] p-5"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="mb-3 flex items-center">
          <h2 className="flex-1 font-display text-[22px] font-bold">Nouveau message</h2>
          <button type="button" aria-label="Fermer" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full hover:bg-glass-strong">
            <X size={18} />
          </button>
        </div>
        <label className="relative mb-3 block">
          <Search size={16} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
          <input
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Chercher un ami…"
            aria-label="Chercher un ami"
            className="h-11 w-full rounded-[8px] border border-line-strong bg-transparent pr-4 pl-10 outline-none focus:border-text/50"
          />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!friends.data?.friends.length && <p className="p-2 text-[14px] text-muted">Ajoute d’abord des amis pour leur écrire.</p>}
          {list.map((p) => (
            <button key={p.id} type="button" onClick={() => toggle(p.id)} aria-pressed={picked.includes(p.id)} className="flex w-full items-center gap-3 rounded-[10px] px-2 py-2 text-left hover:bg-glass">
              <PersonAvatar person={p} size={38} />
              <span className="min-w-0 flex-1 truncate font-semibold">{p.name}</span>
              <span className={cx('grid h-6 w-6 place-items-center rounded-full border-2', picked.includes(p.id) ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong')}>
                {picked.includes(p.id) && <Check size={14} />}
              </span>
            </button>
          ))}
        </div>
        {picked.length > 1 && (
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value.slice(0, 60))}
            placeholder="Nom du groupe (facultatif)"
            aria-label="Nom du groupe"
            className="mt-3 h-11 rounded-[8px] border border-line-strong bg-transparent px-4 outline-none focus:border-text/50"
          />
        )}
        <PillButton primary className="mt-4 h-11 justify-center" disabled={!picked.length || create.isPending} onClick={() => create.mutate()}>
          {picked.length > 1 ? `Créer le groupe (${picked.length + 1})` : 'Écrire'}
        </PillButton>
      </div>
    </div>
  )
}

/** Amis : mon statut, ajout par pseudo, demandes, amis, blocages et confidentialité */
function Friends({ me, onWrite }: { me?: SocialMe; onWrite: (chatId: string) => void }) {
  const { api, key, toast } = useChatHost()
  const qc = useQueryClient()
  const friends = useQuery({ queryKey: key('friends'), queryFn: api.friends })
  const notes = useQuery({ queryKey: key('notifications'), queryFn: api.notifications })
  const [handle, setHandle] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: key() })
  const fail = (e: unknown, text: string) => toast(e instanceof ChatError ? e.message : text)
  const add = useMutation({ mutationFn: () => api.addFriend(handle.trim().replace(/^@/, '')), onSuccess: () => (setHandle(''), toast('Demande envoyée'), refresh()), onError: (e) => fail(e, 'Demande impossible') })
  const accept = useMutation({ mutationFn: api.accept, onSuccess: refresh, onError: (e) => fail(e, 'Action impossible') })
  const remove = useMutation({ mutationFn: api.removeFriend, onSuccess: refresh, onError: (e) => fail(e, 'Action impossible') })
  const block = useMutation({ mutationFn: api.block, onSuccess: refresh, onError: (e) => fail(e, 'Action impossible') })
  const unblock = useMutation({ mutationFn: api.unblock, onSuccess: refresh, onError: (e) => fail(e, 'Action impossible') })
  const write = useMutation({ mutationFn: (id: string) => api.openChat([id]), onSuccess: (c) => (refresh(), onWrite(c.id)), onError: (e) => fail(e, 'Impossible d’écrire') })
  const setMe = useMutation({ mutationFn: api.updateMe, onSuccess: (m) => qc.setQueryData(key('me'), m), onError: (e) => fail(e, 'Réglage non enregistré') })
  const readAll = useMutation({ mutationFn: api.readNotifications, onSuccess: refresh })
  const d = friends.data
  const items = (notes.data?.items ?? []).filter((n) => n.kind !== 'friend_request' && !n.read).slice(0, 8)

  if (friends.isPending) return <Skeleton className="h-40 rounded-[10px]" />
  if (friends.isError || !d) return <LoadFailed className="p-4" text="Tes amis ne se chargent pas." retry={() => void friends.refetch()} />
  return (
    <div className="grid gap-4 p-1">
      {me && (
        <div className="flex items-center gap-3 px-1.5 pt-1">
          <PersonAvatar person={me} size={40} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold">
              {me.name} {me.admin && <AdminBadge className="align-middle" />} <span className="text-[13px] font-normal text-faint">@{me.handle}</span>
            </p>
            <button
              type="button"
              onClick={() => setMe.mutate({ invisible: !me.invisible })}
              className="flex items-center gap-1.5 text-[13px] text-muted hover:text-text"
              title={me.invisible ? 'Tes amis te voient hors ligne' : 'Tes amis voient que tu es en ligne'}
            >
              {me.invisible ? <EyeOff size={13} /> : <span className="h-2 w-2 rounded-full bg-online" />}
              {me.invisible ? 'Invisible · repasser en ligne' : 'En ligne · passer invisible'}
            </button>
          </div>
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (handle.trim()) add.mutate()
        }}
      >
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value.slice(0, 22))}
          placeholder="@pseudo à ajouter"
          aria-label="Pseudo à ajouter"
          className="h-10 min-w-0 flex-1 rounded-[8px] border border-line-strong bg-transparent px-3 text-[14px] outline-none focus:border-text/50"
        />
        <button type="submit" aria-label="Envoyer une demande d’ami" disabled={!handle.trim() || add.isPending} className="grid h-10 w-10 place-items-center rounded-[8px] bg-accent text-accent-ink disabled:opacity-40">
          <UserPlus size={16} />
        </button>
      </form>

      {items.length > 0 && (
        <Group label="Nouveautés" action={<SmallButton onClick={() => readAll.mutate()}>Tout lu</SmallButton>}>
          {items.map((n) => (
            <p key={n.id} className="flex items-center gap-2 px-1.5 py-1 text-[13px]">
              {n.actor && <PersonAvatar person={n.actor} size={24} />}
              <span className="min-w-0 truncate">
                <b>{n.actor?.name ?? 'Quelqu’un'}</b> {noticeText(n.kind)}
              </span>
            </p>
          ))}
        </Group>
      )}
      {d.incoming.length > 0 && (
        <Group label={`Demandes · ${d.incoming.length}`}>
          {d.incoming.map((p) => (
            <Person key={p.id} person={p}>
              <SmallButton primary onClick={() => accept.mutate(p.id)}>
                Accepter
              </SmallButton>
              <SmallButton onClick={() => remove.mutate(p.id)}>Refuser</SmallButton>
            </Person>
          ))}
        </Group>
      )}
      <Group label={`Amis · ${d.friends.length}`}>
        {!d.friends.length && <p className="px-1.5 text-[13px] text-muted">Ajoute quelqu’un avec son pseudo.</p>}
        {d.friends.map((p) => (
          <Person key={p.id} person={p}>
            <SmallButton primary onClick={() => write.mutate(p.id)}>
              Écrire
            </SmallButton>
            {p.relation !== 'family' && (
              <Menu
                items={[
                  ['Retirer', () => confirm(`Retirer ${p.name} de tes amis ?`) && remove.mutate(p.id)],
                  ['Bloquer', () => confirm(`Bloquer ${p.name} ?`) && block.mutate(p.id)],
                ]}
              />
            )}
          </Person>
        ))}
      </Group>
      {d.outgoing.length > 0 && (
        <Group label="En attente">
          {d.outgoing.map((p) => (
            <Person key={p.id} person={p}>
              <SmallButton onClick={() => remove.mutate(p.id)}>Annuler</SmallButton>
            </Person>
          ))}
        </Group>
      )}
      {d.blocked.length > 0 && (
        <Group label="Bloqués">
          {d.blocked.map((p) => (
            <Person key={p.id} person={p}>
              <SmallButton onClick={() => unblock.mutate(p.id)}>Débloquer</SmallButton>
            </Person>
          ))}
        </Group>
      )}
      {me && (
        <Group label="Confidentialité">
          {(
            [
              ['discoverable', 'Visible dans la recherche de pseudos'],
              ['shareActivity', 'Partager mon activité avec mes amis'],
            ] as const
          ).map(([field, label]) => (
            <label key={field} className="flex cursor-pointer items-center gap-3 rounded-[8px] px-1.5 py-1.5 text-[14px] hover:bg-glass">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={me[field]} onChange={(e) => setMe.mutate({ [field]: e.target.checked })} />
              {label}
            </label>
          ))}
        </Group>
      )}
    </div>
  )
}

function Group({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-1 flex items-center px-1.5">
        <p className="mono-label flex-1 text-[10px] text-faint">{label}</p>
        {action}
      </div>
      <div className="grid gap-0.5">{children}</div>
    </section>
  )
}

function Person({ person, children }: { person: SocialPerson; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 rounded-[8px] px-1.5 py-1.5">
      <PersonAvatar person={person} size={34} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 truncate text-[14px] font-semibold">
          <span className="truncate">{person.name}</span>
          {person.admin && <AdminBadge />}
        </span>
        <span className="block truncate text-[12px] text-faint">@{person.handle}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">{children}</span>
    </div>
  )
}

function SmallButton({ primary, onClick, children }: { primary?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx('h-8 rounded-[8px] px-3 text-[12.5px] font-bold', primary ? 'bg-text text-bg' : 'border border-line-strong text-muted hover:text-text')}
    >
      {children}
    </button>
  )
}

function Menu({ items }: { items: [string, () => void][] }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="relative">
      <button type="button" aria-label="Plus d’actions" onClick={() => setOpen((v) => !v)} className="grid h-8 w-8 place-items-center rounded-full text-muted hover:bg-glass-strong hover:text-text">
        …
      </button>
      {open && (
        <span className="glass-float absolute top-9 right-0 z-10 grid w-40 rounded-[10px] p-1" onMouseLeave={() => setOpen(false)}>
          {items.map(([label, run]) => (
            <button key={label} type="button" onClick={() => (setOpen(false), run())} className="rounded-[6px] px-3 py-2 text-left text-[14px] hover:bg-glass-strong">
              {label}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}
