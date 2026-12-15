// Accès aux apps : « Mes apps » (accès, apps ouvertes, demandes), activité envoyée par les apps, invitations à des apps,
// page publique d'une invitation, et administration (règle d'une app, comptes et groupes qui y ont accès, demandes,
// groupes, activité de toutes les apps).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Plus, Trash2 } from 'lucide-react'
import QRCode from 'qrcode'
import { useState } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import type { Me } from '@/components/Shell'
import { AuthCard, Button, Card, CardHead, Choice, Copy, Dot, Empty, ErrorLine, Field, Modal, PageTitle, Pill, Row, Spinner, Toggle, cx } from '@/components/ui'
import { api } from '@/lib/api'
import { authClient } from '@/lib/auth'
import { ago, date, dateTime } from '@/lib/format'

const useMeCtx = () => useOutletContext<Me>()

// ---------------------------------------------------------------- types

export type AppMode = 'open' | 'invite' | 'request' | 'admins' | 'closed'
export type AppRole = 'user' | 'admin'
export interface Access {
  allowed: boolean
  role: AppRole
  groups: string[]
  via: 'grant' | 'group' | 'open' | 'global-admin' | null
  expiresAt: number | null
  reason: null | 'unknown' | 'banned' | 'closed' | 'verify_email' | 'need_2fa' | 'invite' | 'request' | 'admins'
}
export interface Policy {
  clientId: string
  mode: AppMode
  requireVerified: boolean
  require2fa: boolean
  inviteWho: 'members' | 'admins'
  invitesPerWeek: number
  accessDays: number
  activityDays: number
}
interface ActivityRow {
  id: number
  clientId: string
  app: string
  userId: number
  user?: string
  at: number
  kind: string
  label: string
  detail: Record<string, unknown> | null
}

export const MODE_LABEL: Record<AppMode, string> = {
  open: 'Ouverte',
  invite: 'Sur invitation',
  request: 'Sur demande',
  admins: 'Admins seulement',
  closed: 'Fermée',
}
const MODE_HELP: Record<AppMode, string> = {
  open: 'Tout compte CONNECT. peut l’utiliser (sous réserve des exigences).',
  invite: 'Seuls les comptes invités, ajoutés par un admin ou membres d’un groupe autorisé.',
  request: 'Comme sur invitation, et chacun peut demander l’accès depuis « Mes apps » : un admin accepte ou refuse.',
  admins: 'Seuls les admins de l’app (et de CONNECT.).',
  closed: 'Personne : app en maintenance ou retirée.',
}
export const REASON_LABEL: Record<NonNullable<Access['reason']>, string> = {
  unknown: 'Compte inconnu.',
  banned: 'Ce compte est suspendu.',
  closed: 'Cette app est fermée pour le moment.',
  verify_email: 'Confirme d’abord ton adresse e-mail (Sécurité).',
  need_2fa: 'Cette app exige la double authentification : active-la dans Sécurité.',
  invite: 'Cette app est sur invitation.',
  request: 'Cette app est sur demande : tu peux demander l’accès.',
  admins: 'Cette app est réservée à ses administrateurs.',
}
const SOURCE_LABEL: Record<string, string> = { invite: 'invitation', admin: 'admin', request: 'demande', import: 'reprise', open: 'app ouverte', group: 'groupe' }

const AppIcon = ({ name, icon, size = 44 }: { name: string; icon?: string | null; size?: number }) =>
  icon ? (
    <img src={icon} alt="" style={{ width: size, height: size }} className="shrink-0 rounded-[10px] object-cover" />
  ) : (
    <span style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-[10px] border border-line font-display text-[20px] text-accent">
      {name.charAt(0)}
    </span>
  )

// ---------------------------------------------------------------- compte : mes apps

interface MyApp {
  clientId: string
  name: string
  icon: string | null
  uri: string | null
  mode: AppMode
  access: Access
  lastSeen: number | null
  requested: boolean
}

export function MyAppsCard() {
  const me = useMeCtx()
  const qc = useQueryClient()
  const apps = useQuery({ queryKey: ['my-access'], queryFn: () => api<MyApp[]>('/me/access') })
  const [asking, setAsking] = useState<MyApp | null>(null)
  const [message, setMessage] = useState('')
  const request = useMutation({
    mutationFn: (a: MyApp) => api(`/me/access/${encodeURIComponent(a.clientId)}/request`, { json: { message: message.trim() || undefined } }),
    onSuccess: () => {
      setAsking(null)
      setMessage('')
      void qc.invalidateQueries({ queryKey: ['my-access'] })
    },
  })
  const mine = apps.data?.filter((a) => a.access.allowed) ?? []
  const others = apps.data?.filter((a) => !a.access.allowed) ?? []
  return (
    <>
      <Card>
        <CardHead label="Accès" title="Mes apps">
          Les apps où ton compte est admis, avec ton rôle. Une app sur invitation s’ouvre avec une clé (« Invitations »).
        </CardHead>
        {!apps.data ? (
          <Spinner />
        ) : mine.length ? (
          mine.map((a) => (
            <Row key={a.clientId}>
              <AppIcon name={a.name} icon={a.icon} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold">{a.name}</p>
                <p className="text-[12px] text-faint">
                  {a.access.role === 'admin' ? 'Administrateur' : 'Membre'}
                  {a.access.expiresAt ? ` · jusqu’au ${date(a.access.expiresAt)}` : ''}
                  {a.lastSeen ? ` · vu ${ago(a.lastSeen)}` : ''}
                </p>
              </div>
              {a.access.role === 'admin' && <Pill tone="white">Admin</Pill>}
              {a.uri && (
                <a href={a.uri} target="_blank" rel="noreferrer">
                  <Button small>Ouvrir</Button>
                </a>
              )}
            </Row>
          ))
        ) : (
          <Empty>Aucune app pour l’instant.</Empty>
        )}
      </Card>
      {others.length > 0 && (
        <Card>
          <CardHead label="Découvrir" title="Autres apps" />
          {others.map((a) => (
            <Row key={a.clientId}>
              <AppIcon name={a.name} icon={a.icon} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold">{a.name}</p>
                <p className="text-[12px] text-faint">{a.access.reason ? REASON_LABEL[a.access.reason] : MODE_LABEL[a.mode]}</p>
              </div>
              {a.mode === 'request' && a.access.reason === 'request' && (a.requested ? <Pill>Demande envoyée</Pill> : <Button small disabled={!!me.session.fixedUntil} onClick={() => setAsking(a)}>Demander l’accès</Button>)}
            </Row>
          ))}
        </Card>
      )}
      {asking && (
        <Modal title={`Demander l’accès à ${asking.name}`} onClose={() => setAsking(null)}>
          <form onSubmit={(e) => (e.preventDefault(), request.mutate(asking))} className="grid gap-4">
            <Field label="Message (facultatif)" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={300} hint="Qui tu es, pourquoi : l’admin le lira." />
            <ErrorLine>{request.error ? (request.error as Error).message : null}</ErrorLine>
            <Button primary type="submit" busy={request.isPending}>
              Envoyer la demande
            </Button>
          </form>
        </Modal>
      )}
    </>
  )
}

// ---------------------------------------------------------------- activité envoyée par les apps

export function AppActivityList({ path, showUser, apps }: { path: string; showUser?: boolean; apps?: { clientId: string; name: string }[] }) {
  const [client, setClient] = useState('')
  const [pages, setPages] = useState<ActivityRow[][]>([])
  const first = useQuery({ queryKey: ['app-activity', path, client], queryFn: () => api<ActivityRow[]>(`${path}${path.includes('?') ? '&' : '?'}client=${encodeURIComponent(client)}`) })
  const rows = [...(first.data ?? []), ...pages.flat()]
  const more = useMutation({
    mutationFn: () => api<ActivityRow[]>(`${path}${path.includes('?') ? '&' : '?'}client=${encodeURIComponent(client)}&before=${rows[rows.length - 1]?.at ?? Date.now()}`),
    onSuccess: (r) => setPages((p) => [...p, r]),
  })
  return (
    <>
      {apps && apps.length > 1 && (
        <div className="mb-4">
          <Choice label="App" value={client} onChange={(v) => (setClient(v), setPages([]))} options={[{ value: '', label: 'Toutes' }, ...apps.map((a) => ({ value: a.clientId, label: a.name }))]} />
        </div>
      )}
      {!first.data ? (
        <Spinner />
      ) : rows.length ? (
        <>
          {rows.map((r) => (
            <Row key={r.id} className="py-2.5!">
              <span className="mono-label w-[120px] shrink-0 text-[10px] text-faint max-md:hidden">{dateTime(r.at)}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px]">{r.label || r.kind}</p>
                <p className="truncate text-[12px] text-faint">
                  {r.app}
                  {showUser && r.user ? ` · ${r.user}` : ''} · <span className="md:hidden">{dateTime(r.at)} · </span>
                  {r.kind}
                </p>
              </div>
            </Row>
          ))}
          {(first.data.length >= 100 || (pages.length > 0 && pages[pages.length - 1].length >= 100)) && (
            <Button small className="mt-4" busy={more.isPending} onClick={() => more.mutate()}>
              Plus ancien
            </Button>
          )}
        </>
      ) : (
        <Empty>Aucune activité envoyée par les apps.</Empty>
      )}
    </>
  )
}

// ---------------------------------------------------------------- invitations : formulaire

interface InviteApp {
  clientId: string
  name: string
  limit: number | null
  used: number
  left: number | null
}
export interface InvitesData {
  quota: { limit: number | null; used: number; left: number | null }
  signup: 'open' | 'invite'
  apps: InviteApp[]
  groups: { id: number; name: string }[]
}

export function InviteForm({ data, onCreated, disabled }: { data: InvitesData; onCreated: () => void; disabled?: boolean }) {
  const [apps, setApps] = useState<string[]>(data.apps.length === 1 ? [data.apps[0].clientId] : [])
  const [email, setEmail] = useState('')
  const [note, setNote] = useState('')
  const [role, setRole] = useState<AppRole>('user')
  const [groupId, setGroupId] = useState<number | null>(null)
  const [uses, setUses] = useState('1')
  const [days, setDays] = useState('')
  const [created, setCreated] = useState<{ url: string; emailSent: boolean } | null>(null)
  const chosen = data.apps.filter((a) => apps.includes(a.clientId))
  // Options réservées : seulement si le compte est admin de toutes les apps choisies (sans limite)
  const privileged = chosen.length > 0 ? chosen.every((a) => a.limit === null) : data.quota.limit === null
  const exhausted = chosen.some((a) => a.left === 0) || (!chosen.length && data.quota.left === 0)
  const noTarget = !chosen.length && data.signup === 'open' && !groupId
  const create = useMutation({
    mutationFn: () =>
      api<{ url: string; emailSent: boolean }>('/me/invites', {
        json: {
          apps,
          email: email.trim(),
          note: note.trim() || undefined,
          ...(privileged ? { appRole: role, groupId, maxUses: Number(uses) || 1, accessDays: days ? Number(days) : null } : {}),
        },
      }),
    onSuccess: (r) => {
      setCreated(r)
      setEmail('')
      setNote('')
      onCreated()
    },
  })
  return (
    <>
      <form onSubmit={(e) => (e.preventDefault(), create.mutate())} className="grid gap-4">
        <div>
          <p className="label-section mb-2">Apps ouvertes par l’invitation</p>
          {data.apps.length ? (
            <div className="flex flex-wrap gap-2">
              {data.apps.map((a) => {
                const on = apps.includes(a.clientId)
                return (
                  <button
                    key={a.clientId}
                    type="button"
                    onClick={() => setApps(on ? apps.filter((x) => x !== a.clientId) : [...apps, a.clientId])}
                    className={cx('h-10 rounded-full border px-4 text-[14px] font-semibold transition-colors', on ? 'border-white bg-white text-black' : 'border-line hover:border-line-strong hover:bg-glass-strong')}
                  >
                    {a.name}
                    <span className="ml-2 text-[12px] font-normal opacity-70">{a.left == null ? '∞' : `${a.left} restante${a.left > 1 ? 's' : ''}`}</span>
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="text-[14px] text-muted">Tu ne peux inviter à aucune app pour l’instant.</p>
          )}
          {data.signup === 'open' && <p className="mt-2 text-[13px] text-faint">Chacun peut créer son compte CONNECT. : l’invitation sert à ouvrir des apps.</p>}
        </div>
        <div className="grid grid-cols-2 gap-3 max-lg:grid-cols-1">
          <Field label="Adresse (facultatif)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} hint="Envoyée par e-mail et réservée à cette adresse." />
          <Field label="Note (facultatif)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} hint="Pour t’en souvenir." />
        </div>
        {privileged && (
          <div className="grid gap-4 rounded-[10px] border border-line p-4">
            <p className="label-section">Options d’admin</p>
            {chosen.length > 0 && (
              <div>
                <p className="mb-2 text-[13px] text-muted">Rôle dans les apps</p>
                <Choice label="Rôle" value={role} onChange={setRole} options={[{ value: 'user', label: 'Membre' }, { value: 'admin', label: 'Administrateur' }]} />
              </div>
            )}
            {data.groups.length > 0 && (
              <label className="block">
                <span className="mb-2 block text-[13px] text-muted">Entrée dans un groupe</span>
                <select className="field" value={groupId ?? ''} onChange={(e) => setGroupId(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">Aucun</option>
                  {data.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1">
              <Field label="Utilisations" type="number" min={1} max={100} value={uses} onChange={(e) => setUses(e.target.value)} hint="Plusieurs personnes avec le même lien." />
              <Field label="Durée de l’accès (jours)" type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} hint="Vide = sans fin." />
            </div>
          </div>
        )}
        <ErrorLine>{create.error ? (create.error as Error).message : exhausted ? 'Quota de la semaine atteint pour une des apps choisies.' : null}</ErrorLine>
        <Button primary type="submit" busy={create.isPending} disabled={disabled || exhausted || noTarget || (!data.apps.length && data.signup === 'open')}>
          Créer l’invitation
        </Button>
      </form>
      {created && (
        <div className="mt-5 rounded-[10px] border border-line p-4">
          <p className="mb-3 flex items-center gap-2 text-[14px]">
            <Dot /> {created.emailSent ? 'Envoyée par e-mail. Le lien, si tu veux le partager toi-même :' : 'Lien à partager (affiché une seule fois) :'}
          </p>
          <Copy value={created.url} />
          <InviteQr key={created.url} url={created.url} />
        </div>
      )}
    </>
  )
}

/** « J'ai une invitation » : un compte déjà inscrit saisit une clé et reçoit l'accès */
export function RedeemCard() {
  const me = useMeCtx()
  const qc = useQueryClient()
  const [key, setKey] = useState('')
  const redeem = useMutation({
    mutationFn: () => api<{ apps: { name: string }[] }>('/me/invites/redeem', { json: { key: keyFrom(key) } }),
    onSuccess: () => {
      setKey('')
      void qc.invalidateQueries({ queryKey: ['my-access'] })
    },
  })
  return (
    <Card>
      <CardHead label="Invitation reçue" title="Utiliser une invitation">
        Colle la clé ou le lien reçu : les apps de l’invitation s’ajoutent à ton compte.
      </CardHead>
      <form onSubmit={(e) => (e.preventDefault(), redeem.mutate())} className="grid grid-cols-[1fr_auto] items-end gap-3 max-md:grid-cols-1">
        <Field label="Clé ou lien" value={key} onChange={(e) => setKey(e.target.value)} required spellCheck={false} autoCapitalize="none" />
        <Button primary type="submit" busy={redeem.isPending} disabled={!!me.session.fixedUntil}>
          Utiliser
        </Button>
      </form>
      {redeem.error && <div className="mt-3"><ErrorLine>{(redeem.error as Error).message}</ErrorLine></div>}
      {redeem.data && (
        <p className="mt-3 flex items-center gap-2 text-[14px]">
          <Dot /> Accès ajouté : {redeem.data.apps.map((a) => a.name).join(', ') || 'groupe'}.
        </p>
      )}
    </Card>
  )
}

/** Clé tirée d'un lien collé (…/invite/<clé>, ?invite=, #invite=) ou clé seule */
export function keyFrom(v: string) {
  const s = v.trim()
  const m = /(?:\/invite\/|[?#&]invite=)([^?#&\s]+)/.exec(s)
  return m ? decodeURIComponent(m[1]) : s
}

// ---------------------------------------------------------------- page publique d'une invitation

interface InvitePreview {
  by: string | null
  apps: { clientId: string; name: string; icon: string | null; uri: string | null }[]
  expiresAt: number
  reserved: boolean
  signup: 'open' | 'invite'
}

export function InvitePage() {
  const { key = '' } = useParams()
  const navigate = useNavigate()
  const session = authClient.useSession()
  const preview = useQuery({ queryKey: ['invite-preview', key], retry: false, queryFn: () => api<InvitePreview>('/invites/preview', { json: { key } }) })
  const redeem = useMutation({ mutationFn: () => api<{ resume?: string; apps: { name: string; uri: string | null }[] }>('/me/invites/redeem', { json: { key } }), onSuccess: ({ resume }) => { if (resume) location.replace(resume) } })
  const here = `/invite/${encodeURIComponent(key)}`
  const p = preview.data
  const what = p?.apps.length ? p.apps.map((a) => a.name).join(', ') : 'CONNECT.'
  return (
    <AuthCard>
      {preview.isLoading || session.isPending ? (
        <div className="mt-8">
          <Spinner />
        </div>
      ) : !p ? (
        <>
          <h1 className="mt-8 font-display text-[34px] leading-tight">Invitation</h1>
          <p className="mt-3 text-[15px] text-muted">{(preview.error as Error | null)?.message ?? 'Invitation invalide, expirée ou déjà utilisée.'}</p>
          <Link to="/">
            <Button className="mt-6 w-full justify-center">Mon compte</Button>
          </Link>
        </>
      ) : redeem.data ? (
        <>
          <h1 className="mt-8 font-display text-[34px] leading-tight">C’est fait</h1>
          <p className="mt-3 text-[15px] text-muted">Ton compte a maintenant accès à {redeem.data.apps.map((a) => a.name).join(', ') || what}.</p>
          <div className="mt-6 grid gap-2.5">
            {redeem.data.apps
              .filter((a) => a.uri)
              .map((a) => (
                <a key={a.name} href={a.uri!}>
                  <Button primary className="w-full justify-center">
                    Ouvrir {a.name}
                  </Button>
                </a>
              ))}
            <Button className="w-full justify-center" onClick={() => navigate('/apps')}>
              Mes apps
            </Button>
          </div>
        </>
      ) : (
        <>
          <h1 className="mt-8 font-display text-[34px] leading-tight">Tu es invité</h1>
          <p className="mt-3 text-[15px] text-muted">
            {p.by ? <strong className="text-text">{p.by}</strong> : 'Quelqu’un'} t’invite à rejoindre <strong className="text-text">{what}</strong> avec un compte CONNECT.
            {p.reserved ? ' Cette invitation est réservée à une adresse précise.' : ''} Valable jusqu’au {date(p.expiresAt)}.
          </p>
          {p.apps.length > 0 && (
            <div className="mt-5 grid gap-2">
              {p.apps.map((a) => (
                <div key={a.clientId} className="flex items-center gap-3 rounded-[10px] border border-line p-3">
                  <AppIcon name={a.name} icon={a.icon} size={36} />
                  <span className="text-[15px] font-semibold">{a.name}</span>
                </div>
              ))}
            </div>
          )}
          {session.data?.user ? (
            <>
              <p className="mt-6 text-[14px] text-muted">
                Connecté en tant que <strong className="text-text">{session.data.user.email}</strong>.
              </p>
              <ErrorLine>{redeem.error ? (redeem.error as Error).message : null}</ErrorLine>
              <Button primary className="mt-3 w-full justify-center" busy={redeem.isPending} onClick={() => redeem.mutate()}>
                Accepter l’invitation
              </Button>
            </>
          ) : (
            <div className="mt-6 grid gap-2.5">
              <Link to={`/register?invite=${encodeURIComponent(key)}`}>
                <Button primary className="w-full justify-center">
                  Créer mon compte
                </Button>
              </Link>
              <Link to={`/login?next=${encodeURIComponent(here)}`}>
                <Button className="w-full justify-center">J’ai déjà un compte</Button>
              </Link>
            </div>
          )}
        </>
      )}
    </AuthCard>
  )
}

// ---------------------------------------------------------------- administration : accès à une app

interface UserLite {
  id: number
  name: string
  email: string
  role: string | null
}
interface GrantRow {
  clientId: string
  userId: number
  role: AppRole
  source: string
  grantedBy: number | null
  createdAt: number
  expiresAt: number | null
  revokedAt: number | null
  note: string | null
  user: UserLite | null
  by: string | null
}
interface RequestRow {
  id: number
  clientId: string
  userId: number
  message: string | null
  createdAt: number
  user: UserLite | null
  app?: string
}
interface ClientAccessData {
  policy: Policy
  grants: GrantRow[]
  groups: { groupId: number; name: string; slug: string; role: AppRole }[]
  requests: RequestRow[]
}
interface GroupRow {
  id: number
  slug: string
  name: string
  description: string | null
  createdAt: number
  members: number
}

export function AdminAppAccess({ clientId }: { clientId: string }) {
  const qc = useQueryClient()
  const data = useQuery({ queryKey: ['admin-client-access', clientId], queryFn: () => api<ClientAccessData>(`/admin/clients/${encodeURIComponent(clientId)}/access`) })
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-client-access', clientId] })
    void qc.invalidateQueries({ queryKey: ['admin-clients'] })
    void qc.invalidateQueries({ queryKey: ['admin-client', clientId] })
  }
  if (!data.data)
    return (
      <Card>
        <Spinner />
      </Card>
    )
  return (
    <>
      <PolicyCard clientId={clientId} policy={data.data.policy} onDone={refresh} />
      <RequestsCard requests={data.data.requests} onDone={refresh} />
      <GrantsCard clientId={clientId} grants={data.data.grants} onDone={refresh} />
      <GroupGrantsCard clientId={clientId} current={data.data.groups} onDone={refresh} />
    </>
  )
}

function PolicyCard({ clientId, policy, onDone }: { clientId: string; policy: Policy; onDone: () => void }) {
  const [p, setP] = useState(policy)
  const save = useMutation({ mutationFn: () => api<Policy>(`/admin/clients/${encodeURIComponent(clientId)}/policy`, { method: 'PUT', json: p }), onSuccess: onDone })
  const changed = JSON.stringify(p) !== JSON.stringify(policy)
  const set = <K extends keyof Policy>(k: K, v: Policy[K]) => setP({ ...p, [k]: v })
  return (
    <Card>
      <CardHead label="Règle" title="Qui peut utiliser l’app">
        {MODE_HELP[p.mode]} Les admins de CONNECT. entrent toujours (sauf app fermée).
      </CardHead>
      <Choice label="Mode" value={p.mode} onChange={(v) => set('mode', v)} options={(Object.keys(MODE_LABEL) as AppMode[]).map((m) => ({ value: m, label: MODE_LABEL[m] }))} />
      <div className="mt-4">
        <Row className="py-3!">
          <span className="flex-1 text-[15px]">Adresse e-mail vérifiée exigée</span>
          <Toggle label="Adresse vérifiée" on={p.requireVerified} onChange={(v) => set('requireVerified', v)} />
        </Row>
        <Row className="py-3!">
          <span className="flex-1 text-[15px]">Double authentification exigée</span>
          <Toggle label="2FA exigée" on={p.require2fa} onChange={(v) => set('require2fa', v)} />
        </Row>
        <Row className="py-3!">
          <span className="flex-1 text-[15px]">
            Les membres peuvent inviter <span className="block text-[13px] text-muted">Sinon, seuls les admins de l’app.</span>
          </span>
          <Toggle label="Les membres invitent" on={p.inviteWho === 'members'} onChange={(v) => set('inviteWho', v ? 'members' : 'admins')} />
        </Row>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3 max-lg:grid-cols-1">
        <Field label="Invitations / semaine / membre" type="number" min={0} max={100} value={p.invitesPerWeek} onChange={(e) => set('invitesPerWeek', Number(e.target.value))} />
        <Field label="Durée de l’accès (jours)" type="number" min={0} max={3650} value={p.accessDays} onChange={(e) => set('accessDays', Number(e.target.value))} hint="0 = sans fin." />
        <Field label="Activité gardée (jours)" type="number" min={1} max={730} value={p.activityDays} onChange={(e) => set('activityDays', Number(e.target.value))} />
      </div>
      <Button primary small className="mt-5" disabled={!changed} busy={save.isPending} onClick={() => (p.mode === 'closed' && !confirm('Fermer l’app ? Tous ses utilisateurs seront déconnectés.') ? null : save.mutate())}>
        Enregistrer
      </Button>
      {save.error && <ErrorLine>{(save.error as Error).message}</ErrorLine>}
    </Card>
  )
}

export function RequestsCard({ requests, onDone, showApp }: { requests: RequestRow[]; onDone: () => void; showApp?: boolean }) {
  const decide = useMutation({ mutationFn: ({ id, approve }: { id: number; approve: boolean }) => api(`/admin/requests/${id}`, { json: { approve } }), onSuccess: onDone })
  if (!requests.length && !showApp) return null
  return (
    <Card>
      <CardHead label="Demandes" title={`Demandes d’accès${requests.length ? ` (${requests.length})` : ''}`} />
      {requests.length ? (
        requests.map((r) => (
          <Row key={r.id}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-medium">
                {r.user?.name ?? `#${r.userId}`} <span className="text-muted">{r.user?.email}</span>
              </p>
              <p className="truncate text-[12px] text-faint">
                {showApp && r.app ? `${r.app} · ` : ''}
                {ago(r.createdAt)}
                {r.message ? ` · « ${r.message} »` : ''}
              </p>
            </div>
            <Button small primary disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: true })}>
              Accepter
            </Button>
            <Button small disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: false })}>
              Refuser
            </Button>
          </Row>
        ))
      ) : (
        <Empty>Aucune demande en attente.</Empty>
      )}
    </Card>
  )
}

function GrantsCard({ clientId, grants, onDone }: { clientId: string; grants: GrantRow[]; onDone: () => void }) {
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [showRevoked, setShowRevoked] = useState(false)
  const put = useMutation({
    mutationFn: ({ userId, role, expiresAt }: { userId: number; role: AppRole; expiresAt: number | null }) =>
      api(`/admin/clients/${encodeURIComponent(clientId)}/grants/${userId}`, { method: 'PUT', json: { role, expiresAt } }),
    onSuccess: onDone,
  })
  const del = useMutation({ mutationFn: (userId: number) => api(`/admin/clients/${encodeURIComponent(clientId)}/grants/${userId}`, { method: 'DELETE' }), onSuccess: onDone })
  const active = (g: GrantRow) => !g.revokedAt && (!g.expiresAt || g.expiresAt > Date.now())
  const list = grants
    .filter((g) => showRevoked || active(g))
    .filter((g) => !q || `${g.user?.name} ${g.user?.email}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <Card>
      <CardHead
        label="Comptes"
        title={`Accès accordés (${grants.filter(active).length})`}
        right={
          <Button small onClick={() => setAdding(true)}>
            <Plus size={15} /> Ajouter
          </Button>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <input className="field h-10! max-w-[320px] flex-1" placeholder="Nom ou e-mail" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-2 text-[13px] text-muted">
          <Toggle label="Afficher les accès retirés" on={showRevoked} onChange={setShowRevoked} /> Retirés et expirés
        </label>
      </div>
      <div className="max-h-[520px] overflow-y-auto">
        {list.length ? (
          list.map((g) => (
            <Row key={g.userId} className={cx(!active(g) && 'opacity-50')}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-medium">
                  <Link to={`/admin/comptes/${g.userId}`} className="hover:underline">
                    {g.user?.name ?? `#${g.userId}`}
                  </Link>{' '}
                  <span className="text-[13px] text-muted">{g.user?.email}</span>
                </p>
                <p className="truncate text-[12px] text-faint">
                  {SOURCE_LABEL[g.source] ?? g.source} · {date(g.createdAt)}
                  {g.by ? ` · par ${g.by}` : ''}
                  {g.expiresAt ? ` · ${g.expiresAt > Date.now() ? 'jusqu’au' : 'fini le'} ${date(g.expiresAt)}` : ''}
                  {g.revokedAt ? ` · retiré le ${date(g.revokedAt)}` : ''}
                  {g.note ? ` · ${g.note}` : ''}
                </p>
              </div>
              {active(g) ? (
                <>
                  <select
                    className="field h-9! w-[150px]! text-[13px]!"
                    value={g.role}
                    disabled={put.isPending}
                    onChange={(e) => put.mutate({ userId: g.userId, role: e.target.value as AppRole, expiresAt: g.expiresAt })}
                    aria-label="Rôle dans l’app"
                  >
                    <option value="user">Membre</option>
                    <option value="admin">Administrateur</option>
                  </select>
                  <Button small disabled={del.isPending} onClick={() => confirm(`Retirer l’accès de ${g.user?.email ?? g.userId} ?`) && del.mutate(g.userId)}>
                    Retirer
                  </Button>
                </>
              ) : (
                <Button small disabled={put.isPending} onClick={() => put.mutate({ userId: g.userId, role: g.role, expiresAt: null })}>
                  Rendre l’accès
                </Button>
              )}
            </Row>
          ))
        ) : (
          <Empty>Aucun compte.</Empty>
        )}
      </div>
      {adding && <AddGrant onClose={() => setAdding(false)} onAdd={(userId, role, expiresAt) => put.mutate({ userId, role, expiresAt }, { onSuccess: () => setAdding(false) })} busy={put.isPending} />}
      {put.error && <ErrorLine>{(put.error as Error).message}</ErrorLine>}
    </Card>
  )
}

function AddGrant({ onClose, onAdd, busy }: { onClose: () => void; onAdd: (userId: number, role: AppRole, expiresAt: number | null) => void; busy: boolean }) {
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<UserLite | null>(null)
  const [role, setRole] = useState<AppRole>('user')
  const [days, setDays] = useState('')
  const users = useQuery({ queryKey: ['admin-users', q], queryFn: () => api<UserLite[]>(`/admin/users?q=${encodeURIComponent(q)}`) })
  return (
    <Modal title="Donner l’accès" onClose={onClose}>
      <div className="grid gap-4">
        {picked ? (
          <Row>
            <span className="flex-1 text-[15px]">
              {picked.name} <span className="text-muted">{picked.email}</span>
            </span>
            <Button small onClick={() => setPicked(null)}>
              Changer
            </Button>
          </Row>
        ) : (
          <>
            <Field label="Rechercher un compte" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            <div className="max-h-[240px] overflow-y-auto rounded-[10px] border border-line p-1">
              {(users.data ?? []).slice(0, 50).map((u) => (
                <button key={u.id} type="button" onClick={() => setPicked(u)} className="flex w-full items-center gap-3 rounded-[8px] px-3 py-2 text-left text-[14px] hover:bg-glass-strong">
                  <span className="flex-1 truncate">{u.name}</span>
                  <span className="truncate text-muted">{u.email}</span>
                </button>
              ))}
            </div>
          </>
        )}
        <Choice label="Rôle" value={role} onChange={setRole} options={[{ value: 'user', label: 'Membre' }, { value: 'admin', label: 'Administrateur' }]} />
        <Field label="Durée (jours)" type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} hint="Vide = sans fin." />
        <Button primary disabled={!picked} busy={busy} onClick={() => picked && onAdd(picked.id, role, days ? Date.now() + Number(days) * 86_400_000 : null)}>
          Donner l’accès
        </Button>
      </div>
    </Modal>
  )
}

function GroupGrantsCard({ clientId, current, onDone }: { clientId: string; current: ClientAccessData['groups']; onDone: () => void }) {
  const groups = useQuery({ queryKey: ['admin-groups'], queryFn: () => api<GroupRow[]>('/admin/groups') })
  const set = useMutation({
    mutationFn: ({ groupId, role }: { groupId: number; role: AppRole | null }) => api(`/admin/clients/${encodeURIComponent(clientId)}/groups/${groupId}`, { method: 'PUT', json: { role } }),
    onSuccess: onDone,
  })
  const roleOf = (id: number) => current.find((g) => g.groupId === id)?.role ?? null
  return (
    <Card>
      <CardHead label="Groupes" title="Accès par groupe">
        Tous les membres d’un groupe autorisé entrent dans l’app, avec le rôle choisi.{' '}
        <Link to="/admin/groupes" className="underline">
          Gérer les groupes
        </Link>
      </CardHead>
      {!groups.data ? (
        <Spinner />
      ) : groups.data.length ? (
        groups.data.map((g) => (
          <Row key={g.id}>
            <span className="min-w-0 flex-1 truncate text-[15px]">
              {g.name} <span className="text-[12px] text-faint">· {g.members} membre{g.members > 1 ? 's' : ''}</span>
            </span>
            <select
              className="field h-9! w-[170px]! text-[13px]!"
              value={roleOf(g.id) ?? ''}
              disabled={set.isPending}
              onChange={(e) => set.mutate({ groupId: g.id, role: (e.target.value || null) as AppRole | null })}
              aria-label={`Accès du groupe ${g.name}`}
            >
              <option value="">Pas d’accès</option>
              <option value="user">Membres</option>
              <option value="admin">Administrateurs</option>
            </select>
          </Row>
        ))
      ) : (
        <Empty>Aucun groupe.</Empty>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------- administration : groupes

export function AdminGroupsPage() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const groups = useQuery({ queryKey: ['admin-groups'], queryFn: () => api<GroupRow[]>('/admin/groups') })
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const create = useMutation({
    mutationFn: () => api<GroupRow>('/admin/groups', { json: { name: name.trim(), description: description.trim() || undefined } }),
    onSuccess: (g) => {
      void qc.invalidateQueries({ queryKey: ['admin-groups'] })
      navigate(`/admin/groupes/${g.id}`)
    },
  })
  return (
    <>
      <PageTitle label="Administration" title="Groupes">
        Des ensembles de comptes (Famille, Amis…) : un groupe reçoit l’accès à des apps en bloc, et chaque app reçoit la liste des groupes de ses utilisateurs (revendication « groups ») pour ses propres droits.
      </PageTitle>
      <div className="grid gap-4">
        <Card>
          <CardHead label="Nouveau" title="Créer un groupe" />
          <form onSubmit={(e) => (e.preventDefault(), create.mutate())} className="grid grid-cols-[1fr_1.4fr_auto] items-end gap-3 max-lg:grid-cols-1">
            <Field label="Nom" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="Famille" hint="Identifiant tiré du nom (famille), lu par les apps." />
            <Field label="Description (facultatif)" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
            <Button primary type="submit" busy={create.isPending}>
              Créer
            </Button>
          </form>
          {create.error && <ErrorLine>{(create.error as Error).message}</ErrorLine>}
        </Card>
        <Card className="p-2!">
          {!groups.data ? (
            <div className="p-5">
              <Spinner />
            </div>
          ) : groups.data.length ? (
            groups.data.map((g) => (
              <Link key={g.id} to={`/admin/groupes/${g.id}`} className="flex items-center gap-4 rounded-[8px] px-4 py-3 hover:bg-glass-strong">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium">{g.name}</p>
                  <p className="truncate text-[12px] text-faint">
                    <span className="font-mono">{g.slug}</span>
                    {g.description ? ` · ${g.description}` : ''}
                  </p>
                </div>
                <span className="mono-label text-[10px] text-faint">
                  {g.members} membre{g.members > 1 ? 's' : ''}
                </span>
                <ChevronRight size={16} className="text-faint" />
              </Link>
            ))
          ) : (
            <div className="p-4">
              <Empty>Aucun groupe.</Empty>
            </div>
          )}
        </Card>
      </div>
    </>
  )
}

interface GroupDetail extends Omit<GroupRow, 'members'> {
  members: UserLite[]
  apps: { clientId: string; name: string; role: AppRole }[]
}

export function AdminGroupPage() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const g = useQuery({ queryKey: ['admin-group', id], queryFn: () => api<GroupDetail>(`/admin/groups/${id}`) })
  const [adding, setAdding] = useState(false)
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-group', id] })
    void qc.invalidateQueries({ queryKey: ['admin-groups'] })
  }
  const add = useMutation({ mutationFn: (userId: number) => api(`/admin/groups/${id}/members/${userId}`, { method: 'PUT', json: {} }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (userId: number) => api(`/admin/groups/${id}/members/${userId}`, { method: 'DELETE' }), onSuccess: refresh })
  const del = useMutation({
    mutationFn: () => api(`/admin/groups/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-groups'] })
      navigate('/admin/groupes')
    },
  })
  if (!g.data) return <Spinner />
  return (
    <>
      <Link to="/admin/groupes" className="mono-label text-muted hover:text-text">
        ← Groupes
      </Link>
      <div className="mt-4 mb-8 flex flex-wrap items-center gap-4">
        <h1 className="min-w-0 flex-1 font-display text-[38px] leading-tight">{g.data.name}</h1>
        <Pill>{g.data.slug}</Pill>
      </div>
      <div className="grid grid-cols-2 gap-4 max-lg:grid-cols-1">
        <Card>
          <CardHead
            label="Membres"
            title={`${g.data.members.length} membre${g.data.members.length > 1 ? 's' : ''}`}
            right={
              <Button small onClick={() => setAdding(true)}>
                <Plus size={15} /> Ajouter
              </Button>
            }
          />
          {g.data.members.length ? (
            g.data.members.map((m) => (
              <Row key={m.id}>
                <Link to={`/admin/comptes/${m.id}`} className="min-w-0 flex-1 truncate text-[15px] hover:underline">
                  {m.name} <span className="text-muted">{m.email}</span>
                </Link>
                <button type="button" aria-label="Retirer du groupe" className="text-faint hover:text-text" disabled={remove.isPending} onClick={() => remove.mutate(m.id)}>
                  <Trash2 size={16} />
                </button>
              </Row>
            ))
          ) : (
            <Empty>Aucun membre.</Empty>
          )}
        </Card>
        <Card>
          <CardHead label="Apps" title="Apps ouvertes au groupe">
            Se règle depuis chaque app (Apps clientes › app › Accès par groupe).
          </CardHead>
          {g.data.apps.length ? (
            g.data.apps.map((a) => (
              <Row key={a.clientId}>
                <Link to={`/admin/apps/${encodeURIComponent(a.clientId)}`} className="flex-1 text-[15px] hover:underline">
                  {a.name}
                </Link>
                <Pill tone={a.role === 'admin' ? 'white' : 'neutral'}>{a.role === 'admin' ? 'Administrateurs' : 'Membres'}</Pill>
              </Row>
            ))
          ) : (
            <Empty>Aucune app.</Empty>
          )}
          <div className="mt-5 border-t border-line pt-4">
            <Button small danger busy={del.isPending} onClick={() => confirm(`Supprimer le groupe ${g.data!.name} ? Ses membres perdent l’accès donné par le groupe.`) && del.mutate()}>
              Supprimer le groupe
            </Button>
          </div>
        </Card>
      </div>
      {adding && <PickUser title="Ajouter au groupe" onClose={() => setAdding(false)} onPick={(u) => add.mutate(u.id, { onSuccess: () => setAdding(false) })} />}
    </>
  )
}

function PickUser({ title, onClose, onPick }: { title: string; onClose: () => void; onPick: (u: UserLite) => void }) {
  const [q, setQ] = useState('')
  const users = useQuery({ queryKey: ['admin-users', q], queryFn: () => api<UserLite[]>(`/admin/users?q=${encodeURIComponent(q)}`) })
  return (
    <Modal title={title} onClose={onClose}>
      <Field label="Rechercher un compte" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="mt-3 max-h-[320px] overflow-y-auto rounded-[10px] border border-line p-1">
        {(users.data ?? []).slice(0, 60).map((u) => (
          <button key={u.id} type="button" onClick={() => onPick(u)} className="flex w-full items-center gap-3 rounded-[8px] px-3 py-2 text-left text-[14px] hover:bg-glass-strong">
            <span className="flex-1 truncate">{u.name}</span>
            <span className="truncate text-muted">{u.email}</span>
          </button>
        ))}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- administration : demandes et activité

export function AdminRequestsPage() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['admin-requests'], queryFn: () => api<RequestRow[]>('/admin/requests') })
  return (
    <>
      <PageTitle label="Administration" title="Demandes d’accès">
        Les comptes qui demandent à entrer dans une app « sur demande ».
      </PageTitle>
      {list.data ? <RequestsCard requests={list.data} showApp onDone={() => qc.invalidateQueries({ queryKey: ['admin-requests'] })} /> : <Spinner />}
    </>
  )
}

export function AdminActivityPage() {
  const clients = useQuery({ queryKey: ['admin-clients'], queryFn: () => api<{ clientId: string; name: string | null }[]>('/admin/clients') })
  return (
    <>
      <PageTitle label="Administration" title="Activité des apps">
        Ce que les comptes font dans chaque app, envoyé par les apps elles-mêmes (gardé selon la règle de chaque app).
      </PageTitle>
      <Card>
        <AppActivityList path="/admin/app-activity" showUser apps={(clients.data ?? []).map((c) => ({ clientId: c.clientId, name: c.name ?? c.clientId }))} />
      </Card>
    </>
  )
}

// ---------------------------------------------------------------- administration : accès d'un compte

export interface UserAccessRow {
  clientId: string
  name: string
  access: Access
  grant: Omit<GrantRow, 'user' | 'by'> | null
}

export function UserAccessCard({ userId, rows, groups, lastSeen, onDone }: { userId: number; rows: UserAccessRow[]; groups: { id: number; slug: string; name: string }[]; lastSeen: { clientId: string; at: number }[]; onDone: () => void }) {
  const [addingGroup, setAddingGroup] = useState(false)
  const allGroups = useQuery({ queryKey: ['admin-groups'], queryFn: () => api<GroupRow[]>('/admin/groups'), enabled: addingGroup })
  const put = useMutation({
    mutationFn: ({ clientId, role }: { clientId: string; role: AppRole }) => api(`/admin/clients/${encodeURIComponent(clientId)}/grants/${userId}`, { method: 'PUT', json: { role, expiresAt: null } }),
    onSuccess: onDone,
  })
  const del = useMutation({ mutationFn: (clientId: string) => api(`/admin/clients/${encodeURIComponent(clientId)}/grants/${userId}`, { method: 'DELETE' }), onSuccess: onDone })
  const join = useMutation({ mutationFn: (groupId: number) => api(`/admin/groups/${groupId}/members/${userId}`, { method: 'PUT', json: {} }), onSuccess: onDone })
  const leave = useMutation({ mutationFn: (groupId: number) => api(`/admin/groups/${groupId}/members/${userId}`, { method: 'DELETE' }), onSuccess: onDone })
  const seen = new Map(lastSeen.map((r) => [r.clientId, r.at]))
  return (
    <Card>
      <CardHead label="Apps" title="Accès aux apps" />
      {rows.map((r) => (
        <Row key={r.clientId}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-medium">{r.name}</p>
            <p className="truncate text-[12px] text-faint">
              {r.access.allowed
                ? `${r.access.role === 'admin' ? 'Administrateur' : 'Membre'} · ${r.access.via === 'group' ? 'par un groupe' : r.access.via === 'open' ? 'app ouverte' : r.access.via === 'global-admin' ? 'admin de CONNECT.' : r.grant ? (SOURCE_LABEL[r.grant.source] ?? r.grant.source) : ''}${r.access.expiresAt ? ` · jusqu’au ${date(r.access.expiresAt)}` : ''}`
                : (r.access.reason ? REASON_LABEL[r.access.reason] : 'Pas d’accès')}
              {seen.get(r.clientId) ? ` · vu ${ago(seen.get(r.clientId)!)}` : ''}
            </p>
          </div>
          <select
            className="field h-9! w-[150px]! text-[13px]!"
            value={r.grant && !r.grant.revokedAt ? r.grant.role : ''}
            disabled={put.isPending || del.isPending}
            onChange={(e) => (e.target.value ? put.mutate({ clientId: r.clientId, role: e.target.value as AppRole }) : del.mutate(r.clientId))}
            aria-label={`Accès à ${r.name}`}
          >
            <option value="">Pas d’accès direct</option>
            <option value="user">Membre</option>
            <option value="admin">Administrateur</option>
          </select>
        </Row>
      ))}
      <div className="mt-5 border-t border-line pt-4">
        <p className="label-section mb-3">Groupes</p>
        <div className="flex flex-wrap items-center gap-2">
          {groups.map((g) => (
            <span key={g.id} className="flex items-center gap-1.5 rounded-full border border-line py-1 pr-2 pl-3 text-[13px]">
              {g.name}
              <button type="button" aria-label={`Retirer de ${g.name}`} className="text-faint hover:text-text" onClick={() => leave.mutate(g.id)}>
                ×
              </button>
            </span>
          ))}
          {addingGroup ? (
            <select className="field h-9! w-[180px]! text-[13px]!" defaultValue="" onChange={(e) => e.target.value && join.mutate(Number(e.target.value), { onSuccess: () => setAddingGroup(false) })}>
              <option value="">Choisir…</option>
              {(allGroups.data ?? [])
                .filter((g) => !groups.some((x) => x.id === g.id))
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
            </select>
          ) : (
            <Button small onClick={() => setAddingGroup(true)}>
              <Plus size={14} /> Groupe
            </Button>
          )}
        </div>
      </div>
      {(put.error || del.error) && <ErrorLine>{((put.error || del.error) as Error).message}</ErrorLine>}
    </Card>
  )
}

function InviteQr({url}: {url: string}) {
  const [image, setImage] = useState('')
  return <div className="mt-3">
    <Button type="button" onClick={() => image ? setImage('') : void QRCode.toDataURL(url, {width: 320}).then(setImage).catch(() => setImage('error'))}>{image ? 'Masquer' : 'QR code'}</Button>
    {image === 'error' ? <ErrorLine>QR code indisponible.</ErrorLine> : image && <img className="mx-auto mt-3 w-60 max-w-full" src={image} alt="QR code de l’invitation" />}
  </div>
}
