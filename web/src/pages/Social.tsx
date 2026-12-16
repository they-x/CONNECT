import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useOutletContext } from 'react-router'
import type { Me } from '@/components/Shell'
import { Button, Card, CardHead, ErrorLine, Field, PageTitle, Spinner } from '@/components/ui'
import { api } from '@/lib/api'
import { dateTime } from '@/lib/format'

type Person = { avatar?: string; id: string; name: string; handle: string; relation: string }
type MeSocial = Person & {
  shareActivity: boolean
  discoverable: boolean
  invisible: boolean
  bio?: string
}
type Chat = {
  id: string
  title: string
  unread: number
  members: Person[]
  kind: string
}
type Message = {
  id: number
  authorId: string | null
  body: string
  createdAt: number
  deleted?: boolean
  reactions: Record<string, string[]>
  media?: { title: string }
  files?: { path: string; name: string }[]
  replyTo?: { text: string }
}
type Contacts = Record<'friends' | 'incoming' | 'outgoing' | 'blocked', Person[]>
type Channel = { owner: string; channel: string; profiles: { id: number; name: string }[] }

export function SocialPage() {
  const { user, session } = useOutletContext<Me>()
  const [picked, pick] = useState('')
  const source = new URLSearchParams(location.search).get('app')
  const rooms = useQuery({
    queryKey: ['channels', user.id, session.id, source],
    queryFn: () => api<Channel[]>('/me/social' + (source ? '?app=' + encodeURIComponent(source) : '')),
    enabled: !session.fixedUntil,
    gcTime: 0,
  })
  if (session.fixedUntil) return <ErrorLine>Ouvre une session personnelle pour accéder aux discussions.</ErrorLine>
  if (rooms.isError) return <ErrorLine>{rooms.error.message}</ErrorLine>
  if (!rooms.data) return <Spinner />
  const choices = rooms.data.flatMap((c) =>
    c.profiles.map((p) => ({
      owner: c.owner,
      id: c.channel + '/' + p.id,
      label: c.channel + ' · ' + p.name,
    })),
  )
  const selected = choices.find((c) => c.id === picked) ?? (choices.length === 1 ? choices[0] : undefined)
  return (
    <>
      <PageTitle title="Amis et messages" label="Canaux partagés">
        Chaque application liée au même canal retrouve les mêmes contacts et discussions pour le profil choisi.
      </PageTitle>
      <div className="mb-5 flex flex-wrap gap-2">
        {choices.map((c) => (
          <Button small key={c.id} primary={selected?.id === c.id} onClick={() => pick(c.id)}>
            {c.label}
          </Button>
        ))}
        {!choices.length && <p>Ouvre ton profil dans l’application principale du canal pour le retrouver ici.</p>}
      </div>
      {selected && <Inbox owner={selected.owner} key={session.id + selected.id} scope={session.id} path={'/me/social/' + selected.id} />}
    </>
  )
}

function Avatar({ person, owner }: { person: Person; owner: string }) {
  const avatar = person.avatar
  const [failed, setFailed] = useState('')
  const valid = owner === 'distract' && avatar && /^\/avatars\/\d{1,10}\.\d{1,15}$/.test(avatar) && avatar !== failed
  return (
    <span aria-hidden className="mr-2 inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/10 align-middle">
      {valid ? (
        <img src={'https://distract.inferi.fr/api' + avatar} alt="" className="size-full object-cover" loading="lazy"
          referrerPolicy="no-referrer" onError={() => setFailed(avatar)} />
      ) : person.name.trim().slice(0, 1).toLocaleUpperCase()}
    </span>
  )
}

function Inbox({ path, scope, owner }: { owner: string; path: string; scope: string }) {
  const qc = useQueryClient()
  const [active, open] = useState('')
  const [handle, update] = useState('')
  const [members, select] = useState<string[]>([])
  const [body, write] = useState('')
  const [file, attach] = useState<File>()
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [inputId, resetInput] = useState(0)
  const [reply, replyTo] = useState<number>()
  const [before, older] = useState<number>()
  const key = ['channel', scope, path]
  const read = <T,>(route: string) => ({
    queryKey: [...key, route],
    queryFn: () => api<T>(path + route),
    gcTime: 0,
    refetchInterval: 6000,
  })
  const me = useQuery(read<MeSocial>('/me'))
  const people = useQuery(read<Contacts>('/friends'))
  const chats = useQuery(read<Chat[]>('/chats'))
  const notices = useQuery(
    read<{
      items: { id: number; kind: string; actor?: Person; read: boolean }[]
      unread: number
    }>('/notifications'),
  )
  const chat = chats.data?.find((c) => c.id === active)
  const base = '/chats/' + active
  const messages = useQuery({
    ...read<Message[]>(base + '/messages' + (before ? '?before=' + before : '')),
    enabled: !!chat,
    refetchInterval: before ? false : 3000,
  })
  const choose = (id: string) => {
    if (uploading || mutation.isPending) return
    attach(undefined)
    resetInput((i) => i + 1)
    setUploadError('')
    open(id)
    write('')
    replyTo(undefined)
    older(undefined)
  }
  const mutation = useMutation({
    mutationFn: ({ url, json, method }: { url: string; json?: object; method: string }) =>
      api<{ id?: string }>(path + url, { method, json }),
    onSuccess: (r, v) => {
      if (v.url === '/chats' && r.id) {
        open(r.id)
        attach(undefined)
        write('')
        replyTo(undefined)
        older(undefined)
        resetInput((i) => i + 1)
        select([])
      }
      if (v.url === '/friends') update('')
      if (v.url === base + '/messages') {
        attach(undefined)
        resetInput((i) => i + 1)
        write('')
        replyTo(undefined)
        older(undefined)
      }
      return qc.invalidateQueries({ queryKey: key })
    },
  })
  const act = (url: string, json?: object, method = 'POST') => mutation.mutate({ url, json, method })
  async function sendMessage() {
    if (uploading || mutation.isPending || !chat) return
    setUploadError('')
    if (!file) return act(base + '/messages', { body, replyTo: reply })
    if (file.size > 80 * 1024 * 1024 || !file.size) return setUploadError('Choisis un fichier non vide de 80 Mo au maximum.')
    setUploading(true)
    try {
      const res = await fetch('/api' + path + base + '/files', {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      })
      const result = (await res.json()) as { id?: string; message?: string }
      if (!res.ok || !result.id) throw Error(result.message || 'Envoi impossible.')
      act(base + '/messages', { body, replyTo: reply, files: [result.id] })
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Envoi impossible.')
    } finally {
      setUploading(false)
    }
  }
  const last = messages.data?.at(-1)?.id
  useEffect(() => {
    if (!last || !chat?.unread || before || document.hidden) return
    void api(path + base + '/read', { json: { lastId: last } })
      .then(() => qc.invalidateQueries({ queryKey: ['channel', scope, path, '/chats'] }))
      .catch(() => {})
  }, [last, chat?.unread, before, base, path, qc, scope])
  const error = mutation.error ?? people.error ?? me.error ?? chats.error ?? messages.error ?? notices.error
  return (
    <>
      {error && <ErrorLine>{error.message}</ErrorLine>}
      <div className="grid gap-5 lg:grid-cols-[minmax(270px,2fr)_3fr]">
        <div className="grid content-start gap-4">
          <Card>
            <CardHead title={'Boîte de réception · ' + (notices.data?.unread ?? 0)} />
            {notices.data?.items
              .filter((n) => !n.read)
              .map((n) => (
                <p key={n.id}>
                  {n.actor?.name} ·{' '}
                  {n.kind === 'friend_request' ? 'Demande d’amitié' : n.kind === 'friend_accepted' ? 'Invitation acceptée' : n.kind}
                </p>
              ))}
            {!!notices.data?.unread && (
              <Button small onClick={() => act('/notifications/read', {})}>
                Tout marquer comme lu
              </Button>
            )}
            {chats.data?.map((c) => (
              <button
                key={c.id}
                className="flex w-full justify-between gap-3 border-b border-line py-3 text-left"
                onClick={() => choose(c.id)}
              >
                <span className="truncate">{c.title || c.members.map((m) => m.name).join(', ')}</span>
                {c.unread > 0 && <b className="text-accent">{c.unread}</b>}
              </button>
            ))}
            {!chats.data?.length && <p className="mt-3 text-sm text-muted">Aucune discussion.</p>}
          </Card>
          <Card>
            <CardHead title="Mes contacts" label={me.data ? '@' + me.data.handle : ''} />
            <form
              onSubmit={(e) => {
                e.preventDefault()
                act('/friends', { handle })
              }}
            >
              <Field label="Pseudo à ajouter" value={handle} required maxLength={21} onChange={(e) => update(e.target.value)} />
              <Button className="my-3" small type="submit" disabled={mutation.isPending}>
                Envoyer une demande
              </Button>
            </form>
            {(['incoming', 'outgoing', 'friends', 'blocked'] as const).map((group) =>
              people.data?.[group].map((p) => (
                <div key={group + p.id} className="border-t border-line py-3">
                  <Avatar owner={owner} person={p} />
                  <strong>{p.name}</strong> <small>@{p.handle}</small>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {group === 'incoming' && (
                      <Button small onClick={() => act('/friends/' + p.id + '/accept')}>
                        Accepter
                      </Button>
                    )}
                    {group === 'friends' && (
                      <>
                        <Button small primary onClick={() => act('/chats', { members: [p.id] })}>
                          Écrire
                        </Button>
                        <label>
                          <input
                            type="checkbox"
                            checked={members.includes(p.id)}
                            onChange={(e) => select(e.target.checked ? [...members, p.id] : members.filter((id) => id !== p.id))}
                          />{' '}
                          Groupe
                        </label>
                      </>
                    )}
                    {p.relation !== 'family' &&
                      (group === 'blocked' ? (
                        <Button small onClick={() => act('/blocks/' + p.id, undefined, 'DELETE')}>
                          Débloquer
                        </Button>
                      ) : (
                        <>
                          <Button small onClick={() => act('/friends/' + p.id, undefined, 'DELETE')}>
                            {group === 'incoming' ? 'Refuser' : group === 'outgoing' ? 'Annuler' : 'Retirer'}
                          </Button>
                          <Button
                            small
                            onClick={() => {
                              if (confirm('Bloquer ' + p.name + ' sur ce canal ?')) act('/blocks/' + p.id)
                            }}
                          >
                            Bloquer
                          </Button>
                        </>
                      ))}
                  </div>
                </div>
              )),
            )}
            {members.length >= 2 && (
              <Button
                onClick={() => {
                  const title = prompt('Nom du groupe')
                  if (title) act('/chats', { members, title })
                }}
              >
                Créer le groupe ({members.length})
              </Button>
            )}
          </Card>
          {me.data && (
            <Card>
              <CardHead title="Confidentialité" />
              {(['discoverable', 'shareActivity', 'invisible'] as const).map((field, i) => (
                <label key={field} className="block py-2">
                  <input type="checkbox" checked={me.data[field]} onChange={(e) => act('/me', { [field]: e.target.checked }, 'PATCH')} />{' '}
                  {['Visible dans la recherche', 'Partager mon activité', 'Apparaître hors ligne'][i]}
                </label>
              ))}
            </Card>
          )}
        </div>
        <div className="min-w-0">
          {chat ? (
            <Card>
              <CardHead title={chat.title || 'Discussion'} label={chat.members.map((m) => m.name).join(' · ')} />
              {messages.data?.length === 50 && (
                <Button small onClick={() => older(messages.data?.[0]?.id)}>
                  Plus anciens
                </Button>
              )}
              {before && (
                <Button small onClick={() => older(undefined)}>
                  Derniers messages
                </Button>
              )}
              <div
                className="my-4 grid max-h-[53dvh] gap-3 overflow-y-auto"
                role="log"
                ref={(node) => {
                  if (node && !before && node.dataset.last !== String(last)) {
                    node.scrollTop = node.scrollHeight
                    node.dataset.last = String(last)
                  }
                }}
              >
                {messages.data?.map((m) => (
                  <div
                    key={m.id}
                    className={
                      'max-w-[85%] rounded-2xl px-4 py-2 ' +
                      (m.authorId === me.data?.id ? 'justify-self-end bg-white text-black' : 'justify-self-start bg-white/10')
                    }
                  >
                    <small>
                      {chat.members.find((p) => p.id === m.authorId)?.name} · {dateTime(m.createdAt)}
                    </small>
                    {m.replyTo && <blockquote className="border-l pl-2 text-sm opacity-70">{m.replyTo.text}</blockquote>}
                    <p className="whitespace-pre-wrap break-words">{m.deleted ? 'Message supprimé' : m.body || m.media?.title}</p>
                    {m.files?.map((f) => (
                      <a className="block underline" key={f.path} href={'/api' + path + f.path.replace(/^\/social/, '')}>
                        {f.name}
                      </a>
                    ))}
                    {!m.deleted && m.authorId && (
                      <div className="mt-1 flex flex-wrap gap-2 text-xs">
                        <button onClick={() => replyTo(m.id)}>Répondre</button>
                        {['❤️', '👍', '😂'].map((emoji) => (
                          <button
                            key={emoji}
                            onClick={() =>
                              act(base + '/messages/' + m.id + '/reactions', {
                                emoji,
                              })
                            }
                          >
                            {emoji}
                            {m.reactions?.[emoji]?.length}
                          </button>
                        ))}
                        {m.authorId === me.data?.id && (
                          <>
                            <button
                              onClick={() => {
                                const text = prompt('Modifier le message', m.body)
                                if (text) act(base + '/messages/' + m.id, { body: text }, 'PATCH')
                              }}
                            >
                              Modifier
                            </button>
                            <button
                              onClick={() => {
                                if (confirm('Supprimer ce message ?')) act(base + '/messages/' + m.id, undefined, 'DELETE')
                              }}
                            >
                              Supprimer
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {reply && <button onClick={() => replyTo(undefined)}>Réponse au message {reply} ×</button>}
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void sendMessage()
                }}
              >
                <Field
                  label="Message"
                  value={body}
                  disabled={mutation.isPending || uploading}
                  maxLength={2000}
                  onChange={(e) => write(e.target.value)}
                />
                <label className="mt-3 block text-sm">
                  Pièce jointe
                  <input
                    key={inputId}
                    className="mt-1 block max-w-full"
                    type="file"
                    disabled={uploading || mutation.isPending}
                    onChange={(e) => {
                      attach(e.target.files?.[0])
                      setUploadError('')
                    }}
                  />
                </label>
                {uploadError && <ErrorLine>{uploadError}</ErrorLine>}
                <Button className="mt-3" primary type="submit" busy={mutation.isPending || uploading} disabled={!body.trim() && !file}>
                  Envoyer
                </Button>
              </form>
            </Card>
          ) : (
            <Card>Choisis une discussion ou écris à un ami.</Card>
          )}
        </div>
      </div>
    </>
  )
}

type Setup = {
  channels: { key: string; owner: string }[]
  links: { client: string; channel: string }[]
  clients: string[]
  owners: string[]
}
export function ChannelsPage() {
  const { user } = useOutletContext<Me>()
  const list = useQuery({
    queryKey: ['admin-channels', user.id],
    queryFn: () => api<Setup>('/admin/channels'),
    enabled: user.role === 'admin',
  })
  const [key, setKey] = useState('')
  const [owner, setOwner] = useState('')
  const [apps, setApps] = useState<string[]>([])
  const save = useMutation({
    mutationFn: () =>
      api('/admin/channels', {
        method: 'PUT',
        json: { key, owner, apps: [...new Set([owner, ...apps])] },
      }),
    onSuccess: () => list.refetch(),
  })
  if (user.role !== 'admin') return <ErrorLine>Accès réservé à l’administration.</ErrorLine>
  return (
    <>
      <PageTitle title="Canaux sociaux" label="Administration">
        Un canal partage les profils, les amis, les messages et les pièces jointes entre les applications sélectionnées. Seules les
        applications de confiance dotées d’un jeton de service sont éligibles.
      </PageTitle>
      <Card>
        {list.data?.channels.map((c) => (
          <Button
            key={c.key}
            small
            onClick={() => {
              setKey(c.key)
              setOwner(c.owner)
              setApps(list.data.links.filter((l) => l.channel === c.key).map((l) => l.client))
            }}
          >
            {c.key}
          </Button>
        ))}
        <Button
          small
          onClick={() => {
            setKey('')
            setOwner('')
            setApps([])
          }}
        >
          Nouveau canal
        </Button>
        <form
          className="mt-5 grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (confirm('Partager le contenu complet de ce canal avec les applications cochées ?')) save.mutate()
          }}
        >
          <Field
            label="Clé du canal"
            placeholder="cle1"
            required
            pattern="[a-zA-Z0-9_\-]{1,48}"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <label>
            Application qui fournit les profils
            <select className="ml-3 rounded bg-black p-2" required value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Choisir</option>
              {list.data?.owners.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          {list.data?.clients.map((c) => (
            <label key={c}>
              <input
                type="checkbox"
                disabled={c === owner}
                checked={c === owner || apps.includes(c)}
                onChange={(e) => setApps(e.target.checked ? [...apps, c] : apps.filter((a) => a !== c))}
              />{' '}
              {c}
            </label>
          ))}
          <Button type="submit" primary busy={save.isPending}>
            Enregistrer les applications
          </Button>
          {(list.error || save.error) && <ErrorLine>{(list.error ?? save.error)?.message}</ErrorLine>}
          {save.isSuccess && <p>Canal enregistré.</p>}
        </form>
      </Card>
    </>
  )
}
