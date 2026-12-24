// Administration : tableau de bord, comptes, apps clientes (OIDC) et leurs droits d'accès, invitations, journal.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Plus, Search } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import { Avatar, type Me } from '@/components/Shell'
import { Button, Card, CardHead, Choice, Copy, Dot, Empty, ErrorLine, Field, Modal, PageTitle, Pill, Row, Spinner, Stat, Toggle } from '@/components/ui'
import { api, getFeatures } from '@/lib/api'
import { authClient, authErrorMessage } from '@/lib/auth'
import { ago, AUDIT_LABELS, date, dateTime, device } from '@/lib/format'
import { AuditList, inviteState, type AuditRow } from './Account'
import { AdminAppAccess, AppActivityList, MODE_LABEL, UserAccessCard, type AppMode, type Policy, type UserAccessRow } from './Access'

const useMeCtx = () => useOutletContext<Me>()

/** Appel admin de Better Auth : erreur en français */
async function ba<T>(p: Promise<{ data: T | null; error: { status?: number; code?: string; message?: string } | null }>) {
  const { data, error } = await p
  if (error) throw new Error(authErrorMessage(error))
  return data as T
}

// ---------------------------------------------------------------- tableau de bord

interface Overview {
  users: number
  admins: number
  banned: number
  twoFactor: number
  passkeys: number
  sessions: number
  clients: number
  devices: number
  signIns24h: number
  failures24h: number
  invitesPending: number
  requestsPending: number
  groups: number
  recent: AuditRow[]
  mail: boolean
  features: { discord: boolean; google: boolean; hcaptchaSiteKey: string | null; mail: boolean }
}

export function AdminOverviewPage() {
  const o = useQuery({ queryKey: ['admin-overview'], queryFn: () => api<Overview>('/admin/overview'), refetchInterval: 30_000 })
  const cfg = useQuery({ queryKey: ['features'], queryFn: getFeatures, staleTime: Infinity })
  if (!o.data) return <Spinner />
  const d = o.data
  const services = [
    { label: 'Captcha (hCaptcha)', on: !!d.features.hcaptchaSiteKey },
    { label: 'E-mails', on: d.mail },
    { label: 'Discord', on: d.features.discord },
    { label: 'Google', on: d.features.google },
  ]
  return (
    <>
      <PageTitle label="Administration" title="Tableau de bord" />
      <div className="grid grid-cols-4 gap-4 max-lg:grid-cols-2">
        <Stat label="Comptes" value={d.users} />
        <Stat label="Apps clientes" value={d.clients} />
        <Stat label="Connexions 24 h" value={d.signIns24h} />
        <Stat label="Échecs 24 h" value={d.failures24h} tone={d.failures24h > 20 ? 'red' : undefined} />
        <Stat label="Sessions actives" value={d.sessions} />
        <Stat label="Appareils d’apps" value={d.devices} />
        <Stat label="Avec 2FA" value={`${d.twoFactor}/${d.users}`} />
        <Stat label="Invitations en attente" value={d.invitesPending} />
        <Stat label="Demandes d’accès" value={d.requestsPending} tone={d.requestsPending ? 'red' : undefined} />
        <Stat label="Groupes" value={d.groups} />
      </div>
      <div className="mt-4 grid grid-cols-[1.4fr_1fr] gap-4 max-lg:grid-cols-1">
        <Card>
          <CardHead label="Journal" title="Dernières actions" right={<Link to="/admin/journal"><Button small>Tout voir</Button></Link>} />
          <AuditList rows={d.recent} showUser />
        </Card>
        <Card>
          <CardHead label="Configuration" title="Services" />
          {services.map((s) => (
            <Row key={s.label} className="py-3!">
              <span className="flex-1 text-[15px]">{s.label}</span>
              {s.on ? <Pill tone="ok">Actif</Pill> : <Pill>Non configuré</Pill>}
            </Row>
          ))}
          <div className="mt-5 border-t border-line pt-4">
            <p className="label-section mb-2">Émetteur OIDC</p>
            <Copy value={cfg.data?.issuer ?? ''} />
            <p className="mt-2 text-[12px] text-faint">Découverte : {cfg.data?.issuer}/.well-known/openid-configuration · version {cfg.data?.version}</p>
          </div>
        </Card>
      </div>
    </>
  )
}

// ---------------------------------------------------------------- comptes

interface UserRow {
  id: number
  name: string
  email: string
  emailVerified: boolean
  role: string | null
  banned: boolean
  banReason: string | null
  twoFactorEnabled: boolean
  passkeys: number
  createdAt: string
  lastSignIn: number | null
}

export function AdminUsersPage() {
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const users = useQuery({ queryKey: ['admin-users', q], queryFn: () => api<UserRow[]>(`/admin/users?q=${encodeURIComponent(q)}`) })
  return (
    <>
      <PageTitle label="Administration" title="Comptes" />
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="relative min-w-[240px] flex-1">
          <Search size={17} className="absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
          <input className="field pl-11!" placeholder="Rechercher un nom ou une adresse" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher" />
        </label>
        <Button primary onClick={() => setCreating(true)}>
          <Plus size={16} /> Nouveau compte
        </Button>
      </div>
      <Card className="p-2!">
        {!users.data ? (
          <div className="p-5">
            <Spinner />
          </div>
        ) : users.data.length ? (
          users.data.map((u) => (
            <Link key={u.id} to={`/admin/comptes/${u.id}`} className="flex items-center gap-4 rounded-[8px] px-4 py-3 hover:bg-glass-strong">
              <Avatar name={u.name} size={36} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-medium">{u.name}</p>
                <p className="truncate text-[13px] text-muted">{u.email}</p>
              </div>
              <div className="flex flex-wrap justify-end gap-1.5 max-md:hidden">
                {u.role === 'admin' && <Pill tone="white">Admin</Pill>}
                {u.banned && <Pill tone="red">Suspendu</Pill>}
                {u.twoFactorEnabled && <Pill>2FA</Pill>}
                {u.passkeys > 0 && <Pill>Passkey</Pill>}
              </div>
              <span className="mono-label w-[110px] text-right text-[10px] text-faint max-md:hidden">{u.lastSignIn ? ago(u.lastSignIn) : 'jamais'}</span>
              <ChevronRight size={16} className="text-faint" />
            </Link>
          ))
        ) : (
          <div className="p-4">
            <Empty>Aucun compte.</Empty>
          </div>
        )}
      </Card>
      {creating && <CreateUser onClose={() => setCreating(false)} />}
    </>
  )
}

function CreateUser({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [admin, setAdmin] = useState(false)
  const create = useMutation({
    mutationFn: () =>
      ba<{ user: { id: string | number } }>(
        authClient.admin.createUser({ name: name.trim(), email: email.trim().toLowerCase(), password, role: admin ? 'admin' : 'user', data: { emailVerified: true } }),
      ),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['admin-users'] })
      navigate(`/admin/comptes/${r.user.id}`)
    },
  })
  return (
    <Modal title="Nouveau compte" onClose={onClose}>
      <form onSubmit={(e) => (e.preventDefault(), create.mutate())} className="grid gap-4">
        <Field label="Nom" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
        <Field label="Adresse e-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <Field label="Mot de passe provisoire" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoComplete="new-password" hint="À transmettre de vive voix ; la personne le change ensuite. Une invitation est souvent plus simple." />
        <label className="flex items-center justify-between gap-3 text-[15px]">
          Administrateur
          <Toggle label="Administrateur" on={admin} onChange={setAdmin} />
        </label>
        <ErrorLine>{create.error ? (create.error as Error).message : null}</ErrorLine>
        <Button primary type="submit" busy={create.isPending}>
          Créer le compte
        </Button>
      </form>
    </Modal>
  )
}

interface UserDetail {
  user: UserRow & { image: string | null; banExpires: string | null; updatedAt: string }
  sessions: { id: string; createdAt: string; updatedAt: string; ipAddress: string | null; userAgent: string | null; fixedUntil: number | null }[]
  accounts: { providerId: string; createdAt: string }[]
  passkeys: { id: string; name: string | null; deviceType: string; createdAt: string }[]
  apps: { clientId: string; name: string; createdAt: string }[]
  devices: { key: string; app: string; name: string | null; lastSeen: number; expiresAt: number | null }[]
  activity: AuditRow[]
  access: UserAccessRow[]
  groups: { id: number; slug: string; name: string }[]
  lastSeen: { clientId: string; at: number; app: string }[]
}

export function AdminUserPage() {
  const { id } = useParams()
  const me = useMeCtx()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const detail = useQuery({ queryKey: ['admin-user', id], queryFn: () => api<UserDetail>(`/admin/users/${id}`) })
  const [modal, setModal] = useState<'password' | 'ban' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-user', id] })
    void qc.invalidateQueries({ queryKey: ['admin-users'] })
  }
  const act = useMutation({
    mutationFn: (f: () => Promise<unknown>) => f(),
    onSuccess: refresh,
    onError: (e) => setError((e as Error).message),
  })
  if (!detail.data) return <Spinner />
  const { user, sessions, accounts, passkeys, apps, devices, activity } = detail.data
  const self = Number(user.id) === Number(me.user.id)
  const userId = String(user.id)
  return (
    <>
      <Link to="/admin/comptes" className="mono-label text-muted hover:text-text">
        ← Comptes
      </Link>
      <div className="mt-4 mb-8 flex flex-wrap items-center gap-5">
        <Avatar name={user.name} image={user.image} size={64} />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[38px] leading-tight">{user.name}</h1>
          <p className="text-muted">
            {user.email} · n° {user.id} · créé le {date(user.createdAt)}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {user.role === 'admin' && <Pill tone="white">Admin</Pill>}
          {user.banned && <Pill tone="red">Suspendu</Pill>}
          {user.emailVerified ? <Pill tone="ok">Adresse confirmée</Pill> : <Pill>Adresse non confirmée</Pill>}
        </div>
      </div>
      {error && <ErrorLine>{error}</ErrorLine>}
      <div className="grid grid-cols-2 gap-4 max-lg:grid-cols-1">
        <Card>
          <CardHead label="Actions" title="Compte" />
          <div className="flex flex-wrap gap-2">
            <Button small disabled={self || act.isPending} onClick={() => act.mutate(() => ba(authClient.admin.setRole({ userId, role: user.role === 'admin' ? 'user' : 'admin' })))}>
              {user.role === 'admin' ? 'Retirer le rôle admin' : 'Rendre admin'}
            </Button>
            <Button small onClick={() => setModal('password')}>
              Définir le mot de passe
            </Button>
            <Button small disabled={act.isPending} onClick={() => act.mutate(() => ba(authClient.admin.revokeUserSessions({ userId })))}>
              Déconnecter partout
            </Button>
            {user.banned ? (
              <Button small disabled={act.isPending} onClick={() => act.mutate(() => ba(authClient.admin.unbanUser({ userId })))}>
                Rétablir
              </Button>
            ) : (
              <Button small disabled={self} onClick={() => setModal('ban')}>
                Suspendre
              </Button>
            )}
            {!user.emailVerified && (
              <Button small disabled={act.isPending} onClick={() => act.mutate(() => ba(authClient.admin.updateUser({ userId, data: { emailVerified: true } })))}>
                Marquer l’adresse confirmée
              </Button>
            )}
            <Button
              small
              danger
              disabled={self || act.isPending}
              onClick={() =>
                confirm(`Supprimer définitivement le compte ${user.email} ? Ses apps perdront l’accès.`) &&
                act.mutate(async () => {
                  await ba(authClient.admin.removeUser({ userId }))
                  navigate('/admin/comptes')
                })
              }
            >
              Supprimer
            </Button>
          </div>
          {user.banned && user.banReason && <p className="mt-4 text-[14px] text-muted">Motif : {user.banReason}</p>}
        </Card>
        <Card>
          <CardHead label="Sécurité" title="Méthodes de connexion" />
          <Row className="py-3!">
            <span className="flex-1 text-[15px]">Mot de passe</span>
            {accounts.some((a) => a.providerId === 'credential') ? <Pill tone="ok">Défini</Pill> : <Pill>Aucun</Pill>}
          </Row>
          <Row className="py-3!">
            <span className="flex-1 text-[15px]">Double authentification</span>
            {user.twoFactorEnabled ? (
              <Button small disabled={act.isPending} onClick={() => confirm('Désactiver la 2FA de ce compte (téléphone perdu) ?') && act.mutate(() => api(`/admin/users/${id}/two-factor`, { method: 'DELETE' }))}>
                Désactiver
              </Button>
            ) : (
              <Pill>Inactive</Pill>
            )}
          </Row>
          {accounts
            .filter((a) => a.providerId !== 'credential')
            .map((a) => (
              <Row key={a.providerId} className="py-3!">
                <span className="flex-1 text-[15px] capitalize">{a.providerId}</span>
                <Pill tone="ok">Relié {ago(a.createdAt)}</Pill>
              </Row>
            ))}
          {passkeys.map((p) => (
            <Row key={p.id} className="py-3!">
              <span className="flex-1 truncate text-[15px]">Passkey · {p.name ?? p.deviceType}</span>
              <Button small disabled={act.isPending} onClick={() => act.mutate(() => api(`/admin/users/${id}/passkeys/${p.id}`, { method: 'DELETE' }))}>
                Retirer
              </Button>
            </Row>
          ))}
        </Card>
        <Card>
          <CardHead label="Apps" title={`Appareils (${devices.length})`} />
          {devices.length ? (
            devices.map((d) => (
              <Row key={d.key} className="py-3!">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px]">
                    {d.name ?? 'Appareil'} <span className="text-muted">· {d.app}</span>
                  </p>
                  <p className="text-[12px] text-faint">actif {ago(d.lastSeen)}{d.expiresAt ? ` · jusqu’au ${dateTime(d.expiresAt)}` : ''}</p>
                </div>
                <Button small disabled={act.isPending} onClick={() => act.mutate(() => api(`/admin/users/${id}/devices/${d.key}`, { method: 'DELETE' }))}>
                  Déconnecter
                </Button>
              </Row>
            ))
          ) : (
            <Empty>Aucun appareil.</Empty>
          )}
          {apps.length > 0 && <p className="mt-4 text-[13px] text-muted">Apps autorisées : {apps.map((a) => a.name).join(', ')}</p>}
        </Card>
        <Card>
          <CardHead label="Navigateurs" title={`Sessions (${sessions.length})`} />
          {sessions.length ? (
            sessions.map((s) => (
              <Row key={s.id} className="py-3!">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px]">
                    {device(s.userAgent)} {s.fixedUntil && <Pill>QR</Pill>}
                  </p>
                  <p className="text-[12px] text-faint">
                    {s.ipAddress ?? '—'} · active {ago(s.updatedAt)}
                  </p>
                </div>
              </Row>
            ))
          ) : (
            <Empty>Aucune session.</Empty>
          )}
        </Card>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-4 max-lg:grid-cols-1">
        <UserAccessCard userId={Number(user.id)} rows={detail.data.access} groups={detail.data.groups} lastSeen={detail.data.lastSeen} onDone={refresh} />
        <Card>
          <CardHead label="Apps" title="Activité dans les apps" />
          <AppActivityList path={`/admin/users/${id}/app-activity`} apps={detail.data.access.map((a) => ({ clientId: a.clientId, name: a.name }))} />
        </Card>
      </div>
      <Card className="mt-4">
        <CardHead label="Journal" title="Activité du compte" />
        <AuditList rows={activity} />
      </Card>
      {modal === 'password' && <SetPassword userId={userId} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'ban' && <Ban userId={userId} onClose={() => setModal(null)} onDone={refresh} />}
    </>
  )
}

function SetPassword({ userId, onClose, onDone }: { userId: string; onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const m = useMutation({ mutationFn: () => ba(authClient.admin.setUserPassword({ userId, newPassword: password })), onSuccess: () => (onDone(), onClose()) })
  return (
    <Modal title="Définir le mot de passe" onClose={onClose}>
      <form onSubmit={(e) => (e.preventDefault(), m.mutate())} className="grid gap-4">
        <Field label="Nouveau mot de passe" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoComplete="new-password" hint="Toutes ses sessions et apps seront déconnectées." />
        <ErrorLine>{m.error ? (m.error as Error).message : null}</ErrorLine>
        <Button primary type="submit" busy={m.isPending}>
          Enregistrer
        </Button>
      </form>
    </Modal>
  )
}

function Ban({ userId, onClose, onDone }: { userId: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('')
  const [days, setDays] = useState<number | null>(null)
  const m = useMutation({
    mutationFn: () => ba(authClient.admin.banUser({ userId, banReason: reason.trim() || undefined, banExpiresIn: days ? days * 86_400 : undefined })),
    onSuccess: () => (onDone(), onClose()),
  })
  return (
    <Modal title="Suspendre le compte" onClose={onClose}>
      <form onSubmit={(e) => (e.preventDefault(), m.mutate())} className="grid gap-4">
        <Field label="Motif (facultatif)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
        <div>
          <p className="label-section mb-2">Durée</p>
          <Choice label="Durée" value={days} onChange={setDays} options={[{ value: null, label: 'Sans fin' }, { value: 1, label: '1 jour' }, { value: 7, label: '7 jours' }, { value: 30, label: '30 jours' }]} />
        </div>
        <p className="text-[13px] text-muted">Ses sessions sont fermées et ses apps perdent l’accès tout de suite.</p>
        <ErrorLine>{m.error ? (m.error as Error).message : null}</ErrorLine>
        <Button danger type="submit" busy={m.isPending}>
          Suspendre
        </Button>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------- apps clientes

interface Client {
  clientId: string
  name: string | null
  uri: string | null
  icon: string | null
  disabled: boolean
  skipConsent: boolean
  enableEndSession: boolean
  redirectUris: string[]
  postLogoutRedirectUris: string[]
  backchannelLogoutUri: string | null
  tokenEndpointAuthMethod: string
  public: boolean
  parts: { clientId: string; name: string }[]
  grantTypes: string[]
  scopes: string[]
  applicationType: string | null
  createdAt: string
  policy: Policy
  users: number
  requests: number
}
const DEVICE = 'urn:ietf:params:oauth:grant-type:device_code'
const kindOf = (c: Client) => (c.grantTypes.includes(DEVICE) ? 'Appareil (code)' : c.public ? 'App native / publique' : 'Site web (secret)')

export function AdminClientsPage() {
  const clients = useQuery({ queryKey: ['admin-clients'], queryFn: () => api<Client[]>('/admin/clients') })
  const [creating, setCreating] = useState(false)
  return (
    <>
      <PageTitle label="Administration" title="Apps clientes">
        Les applications qui utilisent CONNECT. pour connecter leurs utilisateurs (OpenID Connect).
      </PageTitle>
      <div className="mb-4 flex justify-end">
        <Button primary onClick={() => setCreating(true)}>
          <Plus size={16} /> Nouvelle app
        </Button>
      </div>
      <Card className="p-2!">
        {!clients.data ? (
          <div className="p-5">
            <Spinner />
          </div>
        ) : clients.data.length ? (
          clients.data.map((c) => (
            <Link key={c.clientId} to={`/admin/apps/${encodeURIComponent(c.clientId)}`} className="flex items-center gap-4 rounded-[8px] px-4 py-3 hover:bg-glass-strong">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] border border-line font-display text-[18px] text-accent">{(c.name ?? '?').charAt(0)}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-medium">{c.name ?? c.clientId}</p>
                <p className="truncate font-mono text-[12px] text-faint">{c.clientId}</p>
              </div>
              <div className="flex flex-wrap justify-end gap-1.5 max-md:hidden">
                <Pill>{kindOf(c)}</Pill>
                {c.parts.length > 0 && <Pill>{`+ ${c.parts.length} app${c.parts.length > 1 ? 's' : ''} native${c.parts.length > 1 ? 's' : ''}`}</Pill>}
                <Pill tone={c.policy.mode === 'open' ? 'ok' : c.policy.mode === 'closed' ? 'red' : 'neutral'}>{MODE_LABEL[c.policy.mode]}</Pill>
                {c.requests > 0 && <Pill tone="red">{c.requests} demande{c.requests > 1 ? 's' : ''}</Pill>}
                {c.disabled && <Pill tone="red">Désactivée</Pill>}
              </div>
              <span className="mono-label w-[90px] text-right text-[10px] text-faint max-md:hidden">
                {c.users} compte{c.users > 1 ? 's' : ''}
              </span>
              <ChevronRight size={16} className="text-faint" />
            </Link>
          ))
        ) : (
          <div className="p-4">
            <Empty>Aucune app. Crée la première (DISTRACT, par exemple).</Empty>
          </div>
        )}
      </Card>
      {creating && <CreateClient onClose={() => setCreating(false)} />}
    </>
  )
}

const lines = (s: string) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean)

function CreateClient({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'web' | 'public' | 'device'>('web')
  const [redirects, setRedirects] = useState('')
  const [uri, setUri] = useState('')
  const [skip, setSkip] = useState(false)
  const [mode, setMode] = useState<AppMode>('invite')
  const [secret, setSecret] = useState<{ id: string; secret: string | null } | null>(null)
  const create = useMutation({
    mutationFn: () => api<{ clientId: string; clientSecret: string | null }>('/admin/clients', { json: { name: name.trim(), kind, redirectUris: lines(redirects), uri: uri.trim(), skipConsent: skip, mode } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['admin-clients'] })
      setSecret({ id: r.clientId, secret: r.clientSecret })
    },
  })
  if (secret)
    return (
      <Modal title="App créée" onClose={() => navigate(`/admin/apps/${encodeURIComponent(secret.id)}`)}>
        <p className="label-section mb-2">client_id</p>
        <Copy value={secret.id} />
        {secret.secret && (
          <>
            <p className="label-section mt-5 mb-2">client_secret</p>
            <Copy value={secret.secret} />
            <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
              <Dot /> Affiché une seule fois : range-le dans la configuration de l’app.
            </p>
          </>
        )}
        <Button primary className="mt-6" onClick={() => navigate(`/admin/apps/${encodeURIComponent(secret.id)}`)}>
          Continuer
        </Button>
      </Modal>
    )
  return (
    <Modal title="Nouvelle app" onClose={onClose}>
      <form onSubmit={(e) => (e.preventDefault(), create.mutate())} className="grid gap-4">
        <Field label="Nom" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="DISTRACT" />
        <div>
          <p className="label-section mb-2">Type</p>
          <Choice
            label="Type"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'web', label: 'Site web' },
              { value: 'public', label: 'App native' },
              { value: 'device', label: 'TV / bureau' },
            ]}
          />
          <p className="mt-2 text-[13px] text-faint">
            {kind === 'web' ? 'Serveur qui garde un secret (client_secret_basic), PKCE exigé.' : kind === 'public' ? 'App sans secret (Android, SPA) : PKCE obligatoire.' : 'Sans secret, avec appairage par code (RFC 8628) en plus.'}
          </p>
        </div>
        <label className="block">
          <span className="label-section mb-2 block">Adresses de retour (une par ligne)</span>
          <textarea className="field min-h-[90px] font-mono text-[13px]!" value={redirects} onChange={(e) => setRedirects(e.target.value)} required placeholder="https://distract.exemple.com/api/auth/oauth2/callback/connect" />
        </label>
        <Field label="Adresse de l’app (facultatif)" type="url" value={uri} onChange={(e) => setUri(e.target.value)} placeholder="https://distract.exemple.com" />
        <div>
          <p className="label-section mb-2">Qui peut l’utiliser</p>
          <Choice label="Règle d’accès" value={mode} onChange={setMode} options={(Object.keys(MODE_LABEL) as AppMode[]).map((m) => ({ value: m, label: MODE_LABEL[m] }))} />
        </div>
        <label className="flex items-center justify-between gap-3 text-[15px]">
          <span>
            App de confiance <span className="block text-[13px] text-muted">Pas d’écran de consentement (apps maison seulement).</span>
          </span>
          <Toggle label="App de confiance" on={skip} onChange={setSkip} />
        </label>
        <ErrorLine>{create.error ? (create.error as Error).message : null}</ErrorLine>
        <Button primary type="submit" busy={create.isPending}>
          Créer
        </Button>
      </form>
    </Modal>
  )
}

export function AdminClientPage() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const c = useQuery({ queryKey: ['admin-client', id], queryFn: () => api<Client>(`/admin/clients/${encodeURIComponent(id)}`) })
  const cfg = useQuery({ queryKey: ['features'], queryFn: getFeatures, staleTime: Infinity })
  const [secret, setSecret] = useState<string | null>(null)
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-client', id] })
    void qc.invalidateQueries({ queryKey: ['admin-clients'] })
  }
  const patch = useMutation({ mutationFn: (body: Record<string, unknown>) => api(`/admin/clients/${encodeURIComponent(id)}`, { method: 'PATCH', json: body }), onSuccess: refresh })
  const rotate = useMutation({ mutationFn: () => api<{ clientSecret: string }>(`/admin/clients/${encodeURIComponent(id)}/secret`, { json: {} }), onSuccess: (r) => setSecret(r.clientSecret) })
  const del = useMutation({
    mutationFn: () => api(`/admin/clients/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-clients'] })
      navigate('/admin/apps')
    },
  })
  if (!c.data) return <Spinner />
  const cl = c.data
  return (
    <>
      <Link to="/admin/apps" className="mono-label text-muted hover:text-text">
        ← Apps clientes
      </Link>
      <div className="mt-4 mb-8 flex flex-wrap items-center gap-4">
        <h1 className="min-w-0 flex-1 font-display text-[38px] leading-tight">{cl.name ?? cl.clientId}</h1>
        <div className="flex flex-wrap gap-1.5">
          <Pill>{kindOf(cl)}</Pill>
          {cl.skipConsent && <Pill tone="white">De confiance</Pill>}
          {cl.disabled && <Pill tone="red">Désactivée</Pill>}
        </div>
      </div>
      {patch.error && <ErrorLine>{(patch.error as Error).message}</ErrorLine>}
      <div className="grid grid-cols-2 gap-4 max-lg:grid-cols-1">
        <Card>
          <CardHead label="Identifiants" title="Configuration de l’app" />
          <p className="label-section mb-2">client_id</p>
          <Copy value={cl.clientId} />
          {cl.parts.map((p) => (
            <div key={p.clientId}>
              <p className="label-section mt-4 mb-2">client_id de l’app native (mêmes accès)</p>
              <Copy value={p.clientId} />
            </div>
          ))}
          <p className="label-section mt-4 mb-2">Émetteur (issuer)</p>
          <Copy value={cfg.data?.issuer ?? ''} />
          <p className="mt-3 text-[13px] text-muted">
            Authentification : <span className="font-mono">{cl.tokenEndpointAuthMethod}</span> · PKCE exigé · portées {cl.scopes.join(' ') || 'openid profile email offline_access'}
          </p>
          {!cl.public && (
            <div className="mt-5 border-t border-line pt-4">
              {secret ? (
                <>
                  <p className="label-section mb-2">Nouveau client_secret (affiché une fois)</p>
                  <Copy value={secret} />
                </>
              ) : (
                <Button small busy={rotate.isPending} onClick={() => confirm('Renouveler le secret ? L’ancien cessera de fonctionner.') && rotate.mutate()}>
                  Renouveler le secret
                </Button>
              )}
            </div>
          )}
        </Card>
        <ClientEdit client={cl} onSave={(b) => patch.mutate(b)} busy={patch.isPending} />
        <Card>
          <CardHead label="État" title="Réglages" />
          <Row className="py-3!">
            <span className="flex-1 text-[15px]">
              App de confiance <span className="block text-[13px] text-muted">Pas d’écran de consentement.</span>
            </span>
            <Toggle label="App de confiance" on={cl.skipConsent} disabled={patch.isPending} onChange={(v) => patch.mutate({ skipConsent: v })} />
          </Row>
          <Row className="py-3!">
            <span className="flex-1 text-[15px]">
              Déconnexion depuis l’app <span className="block text-[13px] text-muted">Point de fin de session (end_session) autorisé.</span>
            </span>
            <Toggle label="Déconnexion depuis l’app" on={cl.enableEndSession} disabled={patch.isPending} onChange={(v) => patch.mutate({ enableEndSession: v })} />
          </Row>
          <Row className="py-3!">
            <span className="flex-1 text-[15px]">
              Désactivée <span className="block text-[13px] text-muted">Plus de connexion ; jetons existants retirés.</span>
            </span>
            <Toggle label="Désactivée" on={cl.disabled} disabled={patch.isPending} onChange={(v) => (!v || confirm('Désactiver l’app ? Tous ses appareils seront déconnectés.')) && patch.mutate({ disabled: v })} />
          </Row>
          <div className="mt-5 border-t border-line pt-4">
            <Button small danger busy={del.isPending} onClick={() => confirm(`Supprimer ${cl.name ?? cl.clientId} ? Ses utilisateurs perdront l’accès.`) && del.mutate()}>
              Supprimer l’app
            </Button>
          </div>
        </Card>
      </div>
      <h2 className="mt-10 mb-4 font-display text-[28px]">Accès</h2>
      <div className="grid grid-cols-2 gap-4 max-lg:grid-cols-1">
        <AdminAppAccess clientId={cl.clientId} />
      </div>
    </>
  )
}

function ClientEdit({ client, onSave, busy }: { client: Client; onSave: (b: Record<string, unknown>) => void; busy: boolean }) {
  const [name, setName] = useState(client.name ?? '')
  const [uri, setUri] = useState(client.uri ?? '')
  const [icon, setIcon] = useState(client.icon ?? '')
  const [redirects, setRedirects] = useState(client.redirectUris.join('\n'))
  const [logout, setLogout] = useState(client.postLogoutRedirectUris.join('\n'))
  const [backchannel, setBackchannel] = useState(client.backchannelLogoutUri ?? '')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSave({ name: name.trim(), uri: uri.trim(), icon: icon.trim(), redirectUris: lines(redirects), postLogoutRedirectUris: lines(logout), backchannelLogoutUri: backchannel.trim() })
  }
  return (
    <Card>
      <CardHead label="Adresses" title="Présentation et retours" />
      <form onSubmit={submit} className="grid gap-4">
        <Field label="Nom" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
        <Field label="Adresse de l’app" type="url" value={uri} onChange={(e) => setUri(e.target.value)} />
        <Field label="Icône (https)" value={icon} onChange={(e) => setIcon(e.target.value)} placeholder="https://…/icon.png" />
        <label className="block">
          <span className="label-section mb-2 block">Adresses de retour</span>
          <textarea className="field min-h-[80px] font-mono text-[13px]!" value={redirects} onChange={(e) => setRedirects(e.target.value)} required />
        </label>
        <label className="block">
          <span className="label-section mb-2 block">Retours après déconnexion</span>
          <textarea className="field min-h-[60px] font-mono text-[13px]!" value={logout} onChange={(e) => setLogout(e.target.value)} />
        </label>
        <Field label="Déconnexion back-channel (facultatif)" type="url" value={backchannel} onChange={(e) => setBackchannel(e.target.value)} hint="Appelée par CONNECT. quand la session se ferme." />
        <Button primary type="submit" busy={busy}>
          Enregistrer
        </Button>
      </form>
    </Card>
  )
}

// ---------------------------------------------------------------- invitations et journal

interface AdminInvite {
  id: number
  email: string | null
  note: string | null
  createdAt: number
  expiresAt: number
  usedBy: number | null
  usedAt: number | null
  revokedAt: number | null
  createdBy: number
  by: { name: string; email: string } | null
  usedByUser: { name: string; email: string } | null
  appNames: string[]
  group: string | null
  maxUses: number
  uses: number
}

export function AdminInvitesPage() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['admin-invites'], queryFn: () => api<AdminInvite[]>('/admin/invites') })
  const revoke = useMutation({ mutationFn: (id: number) => api(`/me/invites/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-invites'] }) })
  return (
    <>
      <PageTitle label="Administration" title="Invitations">
        Toutes les invitations émises, avec les apps qu’elles ouvrent. Pour en créer une, passe par « Invitations » de ton compte (sans limite pour les admins).
      </PageTitle>
      <Card>
        {!list.data ? (
          <Spinner />
        ) : list.data.length ? (
          list.data.map((i) => {
            const st = inviteState(i)
            return (
              <Row key={i.id}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium">{i.email ?? i.note ?? `Invitation n° ${i.id}`}</p>
                  <p className="text-[12px] text-faint">
                    {i.appNames.length ? `${i.appNames.join(', ')} · ` : 'Compte seul · '}
                    Par {i.by?.name ?? `#${i.createdBy}`} le {date(i.createdAt)}
                    {i.group ? ` · groupe ${i.group}` : ''}
                    {i.maxUses > 1 ? ` · ${i.uses}/${i.maxUses} utilisations` : ''}
                    {i.usedByUser ? ` · utilisée par ${i.usedByUser.email}` : ''}
                  </p>
                </div>
                <Pill tone={st.tone}>{st.label}</Pill>
                {st.label === 'En attente' && (
                  <Button small disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}>
                    Annuler
                  </Button>
                )}
              </Row>
            )
          })
        ) : (
          <Empty>Aucune invitation.</Empty>
        )}
      </Card>
    </>
  )
}

export function AdminAuditPage() {
  const [kind, setKind] = useState('')
  const [pages, setPages] = useState<AuditRow[][]>([])
  const first = useQuery({ queryKey: ['admin-audit', kind], queryFn: () => api<AuditRow[]>(`/admin/audit?limit=100${kind ? `&kind=${kind}` : ''}`) })
  const rows = [...(first.data ?? []), ...pages.flat()]
  const more = useMutation({
    mutationFn: () => api<AuditRow[]>(`/admin/audit?limit=100&before=${rows[rows.length - 1]?.at ?? Date.now()}${kind ? `&kind=${kind}` : ''}`),
    onSuccess: (r) => setPages((p) => [...p, r]),
  })
  return (
    <>
      <PageTitle label="Administration" title="Journal">
        Connexions, sécurité des comptes et actions d’administration, gardés un an.
      </PageTitle>
      <div className="mb-4">
        <select
          className="field max-w-[320px]"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value)
            setPages([])
          }}
          aria-label="Type d’événement"
        >
          <option value="">Tous les événements</option>
          {Object.entries(AUDIT_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <Card>
        {first.data ? <AuditList rows={rows} showUser /> : <Spinner />}
        {first.data && first.data.length === 100 && (
          <Button small className="mt-5" busy={more.isPending} onClick={() => more.mutate()}>
            Plus ancien
          </Button>
        )}
      </Card>
    </>
  )
}
