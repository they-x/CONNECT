// Espace du compte : vue d'ensemble, sécurité (mot de passe, 2FA, passkeys, comptes reliés), appareils et sessions,
// apps autorisées, activité, invitations.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, KeyRound, Plus, Trash2, X } from 'lucide-react'
import QRCode from 'qrcode'
import { useState, type FormEvent } from 'react'
import { Link, useOutletContext } from 'react-router'
import type { Me } from '@/components/Shell'
import { Button, Card, CardHead, Copy, Dot, Empty, ErrorLine, Field, Modal, PageTitle, Pill, Row, Spinner, Stat, Toggle } from '@/components/ui'
import { api, getFeatures } from '@/lib/api'
import { authClient, authErrorMessage } from '@/lib/auth'
import { ago, auditText, date, dateTime, device } from '@/lib/format'

const useMeCtx = () => useOutletContext<Me>()
const useRefreshMe = () => {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['me'] })
}

interface DeviceRow {
  key: string
  clientId: string
  app: string
  icon: string | null
  name: string | null
  since: number
  lastSeen: number
  expiresAt: number | null
}
interface SessionRow {
  id: string
  createdAt: string
  updatedAt: string
  expiresAt: string
  ipAddress: string | null
  userAgent: string | null
  fixedUntil: number | null
  current: boolean
}
interface AppRow {
  clientId: string
  name: string
  icon: string | null
  uri: string | null
  scopes: string[]
  since: string
  devices: number
}
export interface AuditRow {
  id: number
  at: number
  kind: string
  ip: string | null
  ua: string | null
  detail: Record<string, unknown> | null
  user?: string | null
  actor?: string | null
}

// ---------------------------------------------------------------- vue d'ensemble

export function OverviewPage() {
  const me = useMeCtx()
  const devices = useQuery({ queryKey: ['devices'], queryFn: () => api<DeviceRow[]>('/me/devices') })
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppRow[]>('/me/apps') })
  const activity = useQuery({ queryKey: ['activity'], queryFn: () => api<AuditRow[]>('/me/activity') })
  const checks = [
    { ok: me.hasPassword, label: 'Mot de passe défini' },
    { ok: me.user.twoFactorEnabled, label: 'Double authentification' },
    { ok: me.passkeys.length > 0, label: 'Au moins une passkey' },
    { ok: me.user.emailVerified, label: 'Adresse e-mail confirmée' },
  ]
  const score = checks.filter((c) => c.ok).length
  return (
    <>
      <PageTitle label="Compte" title={`Salut ${me.user.name.split(' ')[0]}`}>
        Ton compte unique pour les apps inferi.fr. Tout ce qui touche à ta connexion se règle ici.
      </PageTitle>
      <div className="grid grid-cols-3 gap-4 max-md:grid-cols-1">
        <Stat label="Apps autorisées" value={apps.data?.length ?? '–'} />
        <Stat label="Appareils connectés" value={devices.data?.length ?? '–'} />
        <Stat label="Sécurité" value={`${score}/4`} tone={score < 2 ? 'red' : undefined} />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-4 max-lg:grid-cols-1">
        <Card>
          <CardHead label="Sécurité" title="Protection du compte" right={<Link to="/securite"><Button small>Régler</Button></Link>} />
          <ul className="grid gap-3">
            {checks.map((c) => (
              <li key={c.label} className="flex items-center gap-3 text-[15px]">
                {c.ok ? <Check size={18} className="text-ok" /> : <X size={18} className="text-accent" />}
                <span className={c.ok ? '' : 'text-muted'}>{c.label}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardHead label="Activité" title="Dernières actions" right={<Link to="/activite"><Button small>Tout voir</Button></Link>} />
          {activity.data ? <AuditList rows={activity.data.slice(0, 5)} /> : <Spinner />}
        </Card>
      </div>
    </>
  )
}

export function AuditList({ rows, showUser }: { rows: AuditRow[]; showUser?: boolean }) {
  if (!rows.length) return <Empty>Rien pour l’instant.</Empty>
  return (
    <ul>
      {rows.map((r) => (
        <Row key={r.id} className="gap-3 py-3!">
          <span className={r.kind.includes('failed') || r.kind.includes('banned') || r.kind.includes('removed') ? 'h-2 w-2 rounded-full bg-accent' : 'h-2 w-2 rounded-full bg-white/40'} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium">
              {auditText(r)}
              {showUser && r.user && <span className="text-muted"> · {r.user}</span>}
              {r.actor && <span className="text-muted"> · par {r.actor}</span>}
            </p>
            <p className="truncate text-[12px] text-faint">
              {[r.ip, r.ua ? device(r.ua) : null].filter(Boolean).join(' · ') || '—'}
            </p>
          </div>
          <time className="mono-label text-[10px] text-faint" title={dateTime(r.at)}>
            {ago(r.at)}
          </time>
        </Row>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------- sécurité

export function SecurityPage() {
  const me = useMeCtx()
  const refresh = useRefreshMe()
  const cfg = useQuery({ queryKey: ['features'], queryFn: getFeatures, staleTime: Infinity })
  const ro = !!me.session.fixedUntil
  return (
    <>
      <PageTitle label="Compte" title="Sécurité">
        Mot de passe, double authentification, passkeys et comptes reliés.
      </PageTitle>
      <div className="grid gap-4">
        <ProfileCard me={me} ro={ro} onDone={refresh} mail={!!cfg.data?.mail} />
        <PasswordCard ro={ro} />
        <TwoFactorCard me={me} ro={ro} onDone={refresh} mail={!!cfg.data?.mail} />
        <PasskeysCard me={me} ro={ro} onDone={refresh} />
        {(cfg.data?.discord || cfg.data?.google || me.providers.length > 0) && <LinkedCard me={me} ro={ro} onDone={refresh} discord={!!cfg.data?.discord} google={!!cfg.data?.google} />}
      </div>
    </>
  )
}

function ProfileCard({ me, ro, onDone, mail }: { me: Me; ro: boolean; onDone: () => void; mail: boolean }) {
  const [name, setName] = useState(me.user.name)
  const [msg, setMsg] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.updateUser({ name: name.trim() })
      if (error) throw new Error(authErrorMessage(error))
    },
    onSuccess: () => (setMsg('Enregistré.'), onDone()),
    onError: (e) => setMsg((e as Error).message),
  })
  const verify = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.sendVerificationEmail({ email: me.user.email, callbackURL: '/securite' })
      if (error) throw new Error(authErrorMessage(error))
    },
    onSuccess: () => setMsg('Lien de confirmation envoyé.'),
    onError: (e) => setMsg((e as Error).message),
  })
  return (
    <Card>
      <CardHead label="Profil" title="Identité" />
      <form onSubmit={(e) => (e.preventDefault(), save.mutate())} className="grid grid-cols-[1fr_auto] items-end gap-3 max-md:grid-cols-1">
        <Field label="Nom affiché" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} disabled={ro} />
        <Button type="submit" busy={save.isPending} disabled={ro || !name.trim() || name === me.user.name}>
          Enregistrer
        </Button>
      </form>
      <div className="mt-5 flex flex-wrap items-center gap-3 text-[15px]">
        <span className="label-section">Adresse</span>
        <span>{me.user.email}</span>
        {me.user.emailVerified ? <Pill tone="ok">Confirmée</Pill> : <Pill tone="red">Non confirmée</Pill>}
        {!me.user.emailVerified && mail && (
          <Button small busy={verify.isPending} onClick={() => verify.mutate()}>
            Recevoir le lien
          </Button>
        )}
      </div>
      {msg && <p className="mt-3 text-[14px] text-muted">{msg}</p>}
    </Card>
  )
}

function PasswordCard({ ro }: { ro: boolean }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const change = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true })
      if (error) throw new Error(authErrorMessage(error))
    },
    onSuccess: () => {
      setCurrent('')
      setNext('')
      setMsg({ ok: true, text: 'Mot de passe changé. Tes autres sessions et tes apps ont été déconnectées.' })
    },
    onError: (e) => setMsg({ ok: false, text: (e as Error).message }),
  })
  return (
    <Card>
      <CardHead label="Connexion" title="Mot de passe">
        Changer de mot de passe déconnecte tes autres sessions et toutes tes apps.
      </CardHead>
      <form onSubmit={(e) => (e.preventDefault(), change.mutate())} className="grid grid-cols-[1fr_1fr_auto] items-end gap-3 max-lg:grid-cols-1">
        <Field label="Actuel" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required disabled={ro} />
        <Field label="Nouveau" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={10} maxLength={128} required disabled={ro} />
        <Button type="submit" busy={change.isPending} disabled={ro}>
          Changer
        </Button>
      </form>
      {msg && <p className={`mt-3 text-[14px] ${msg.ok ? 'text-muted' : 'font-semibold text-accent'}`}>{msg.text}</p>}
    </Card>
  )
}

function TwoFactorCard({ me, ro, onDone, mail }: { me: Me; ro: boolean; onDone: () => void; mail: boolean }) {
  const [modal, setModal] = useState<'enable' | 'disable' | 'codes' | null>(null)
  const otp = useMutation({ mutationFn: (on: boolean) => api('/me/mail-otp', { method: 'PUT', json: { on } }), onSuccess: onDone })
  return (
    <Card>
      <CardHead
        label="Double authentification"
        title={
          <span className="flex items-center gap-3">
            Application d’authentification {me.user.twoFactorEnabled ? <Pill tone="ok">Active</Pill> : <Pill>Inactive</Pill>}
          </span>
        }
        right={
          me.user.twoFactorEnabled ? (
            <div className="flex flex-wrap gap-2">
              <Button small disabled={ro} onClick={() => setModal('codes')}>
                Nouveaux codes de secours
              </Button>
              <Button small disabled={ro} onClick={() => setModal('disable')}>
                Désactiver
              </Button>
            </div>
          ) : (
            <Button small primary disabled={ro || !me.hasPassword} onClick={() => setModal('enable')}>
              Activer
            </Button>
          )
        }
      >
        Un code à 6 chiffres demandé après le mot de passe (et après Discord ou Google). Les passkeys n’en ont pas besoin.
      </CardHead>
      {mail && me.user.twoFactorEnabled && (
        <div className="flex items-center justify-between gap-4 border-t border-line pt-4">
          <div>
            <p className="text-[15px] font-medium">Code par e-mail en secours</p>
            <p className="text-[13px] text-muted">Recevoir le code par e-mail si ton application n’est pas sous la main.</p>
          </div>
          <Toggle label="Code par e-mail" on={me.mailOtp} disabled={ro || otp.isPending || !me.user.emailVerified} onChange={(v) => otp.mutate(v)} />
        </div>
      )}
      {modal === 'enable' && <EnableTwoFactor onClose={() => setModal(null)} onDone={onDone} />}
      {(modal === 'disable' || modal === 'codes') && <PasswordAction kind={modal} onClose={() => setModal(null)} onDone={onDone} />}
    </Card>
  )
}

function EnableTwoFactor({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [setup, setSetup] = useState<{ qr: string; secret: string; codes: string[] } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [finished, setFinished] = useState(false)
  const start = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { data, error } = await authClient.twoFactor.enable({ password, method: 'totp' })
    setBusy(false)
    if (error || !data || data.method !== 'totp') return setError(authErrorMessage(error))
    const secret = new URL(data.totpURI).searchParams.get('secret') ?? ''
    setSetup({ qr: await QRCode.toDataURL(data.totpURI, { margin: 1, width: 220 }), secret, codes: data.backupCodes })
  }
  const verify = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, '') })
    setBusy(false)
    if (error) return setError(authErrorMessage(error))
    setFinished(true)
    onDone()
  }
  return (
    <Modal title="Activer la double authentification" onClose={onClose}>
      {!setup ? (
        <form onSubmit={start} className="grid gap-4">
          <Field label="Mot de passe" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus />
          <ErrorLine>{error}</ErrorLine>
          <Button primary type="submit" busy={busy}>
            Continuer
          </Button>
        </form>
      ) : finished ? (
        <div>
          <p className="text-[15px]">C’est activé. Garde ces codes de secours en lieu sûr : chacun sert une fois si tu perds ton téléphone.</p>
          <BackupCodes codes={setup.codes} />
          <Button primary className="mt-5" onClick={onClose}>
            Terminé
          </Button>
        </div>
      ) : (
        <form onSubmit={verify} className="grid gap-4">
          <p className="text-[14px] text-muted">Scanne ce QR code avec ton application (Aegis, 2FAS, Google Authenticator…), puis entre le code affiché.</p>
          <div className="grid place-items-center">
            <img src={setup.qr} alt="QR code de l’application d’authentification" className="h-[220px] w-[220px] rounded-[10px] bg-white p-2" />
          </div>
          <Copy value={setup.secret} />
          <Field label="Code à 6 chiffres" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required maxLength={7} />
          <ErrorLine>{error}</ErrorLine>
          <Button primary type="submit" busy={busy}>
            Vérifier et activer
          </Button>
        </form>
      )}
    </Modal>
  )
}

function BackupCodes({ codes }: { codes: string[] }) {
  return (
    <>
      <ul className="mt-4 grid grid-cols-2 gap-2 rounded-[10px] border border-line bg-sunk p-4 font-mono text-[14px]">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="mt-3">
        <Copy value={codes.join(' ')} />
      </div>
    </>
  )
}

function PasswordAction({ kind, onClose, onDone }: { kind: 'disable' | 'codes'; onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    if (kind === 'disable') {
      const { error } = await authClient.twoFactor.disable({ password })
      setBusy(false)
      if (error) return setError(authErrorMessage(error))
      onDone()
      return onClose()
    }
    const { data, error } = await authClient.twoFactor.generateBackupCodes({ password })
    setBusy(false)
    if (error || !data) return setError(authErrorMessage(error))
    setCodes(data.backupCodes)
  }
  return (
    <Modal title={kind === 'disable' ? 'Désactiver la double authentification' : 'Nouveaux codes de secours'} onClose={onClose}>
      {codes ? (
        <>
          <p className="text-[15px]">Les anciens codes ne marchent plus. Voici les nouveaux :</p>
          <BackupCodes codes={codes} />
          <Button primary className="mt-5" onClick={onClose}>
            Terminé
          </Button>
        </>
      ) : (
        <form onSubmit={submit} className="grid gap-4">
          <Field label="Mot de passe" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus />
          <ErrorLine>{error}</ErrorLine>
          <Button primary={kind === 'codes'} danger={kind === 'disable'} type="submit" busy={busy}>
            {kind === 'disable' ? 'Désactiver' : 'Générer'}
          </Button>
        </form>
      )}
    </Modal>
  )
}

function PasskeysCard({ me, ro, onDone }: { me: Me; ro: boolean; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const add = useMutation({
    mutationFn: async () => {
      const r = await authClient.passkey.addPasskey({ name: device(navigator.userAgent) })
      if (r?.error) throw Object.assign(new Error(authErrorMessage(r.error, 'La passkey n’a pas été créée.')), { code: (r.error as { code?: string }).code })
    },
    onSuccess: () => (setError(null), onDone()),
    onError: (e) => setError((e as { code?: string }).code === 'AUTH_CANCELLED' ? null : (e as Error).message),
  })
  const del = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await authClient.passkey.deletePasskey({ id })
      if (error) throw new Error(authErrorMessage(error))
    },
    onSuccess: onDone,
    onError: (e) => setError((e as Error).message),
  })
  return (
    <Card>
      <CardHead
        label="Sans mot de passe"
        title="Passkeys"
        right={
          <Button small primary busy={add.isPending} disabled={ro} onClick={() => add.mutate()}>
            <Plus size={15} /> Ajouter
          </Button>
        }
      >
        Connexion par empreinte, visage ou code de l’appareil. Plus sûr qu’un mot de passe, et sans code 2FA.
      </CardHead>
      {me.passkeys.length ? (
        me.passkeys.map((p) => (
          <Row key={p.id}>
            <KeyRound size={18} className="text-muted" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-medium">{p.name || 'Passkey'}</p>
              <p className="text-[12px] text-faint">
                Ajoutée {ago(p.createdAt)} · {p.backedUp ? 'synchronisée' : 'sur cet appareil'}
              </p>
            </div>
            <Button small disabled={ro || del.isPending} onClick={() => confirm('Retirer cette passkey ?') && del.mutate(p.id)} aria-label="Retirer">
              <Trash2 size={15} />
            </Button>
          </Row>
        ))
      ) : (
        <Empty>Aucune passkey.</Empty>
      )}
      {error && (
        <div className="mt-3">
          <ErrorLine>{error}</ErrorLine>
        </div>
      )}
    </Card>
  )
}

const PROVIDERS = { discord: 'Discord', google: 'Google' } as const

function LinkedCard({ me, ro, onDone, discord, google }: { me: Me; ro: boolean; onDone: () => void; discord: boolean; google: boolean }) {
  const [error, setError] = useState<string | null>(null)
  const unlink = useMutation({
    mutationFn: async (accountId: string) => {
      const { error } = await authClient.unlinkAccount({ accountId })
      if (error) throw new Error(authErrorMessage(error))
    },
    onSuccess: onDone,
    onError: (e) => setError((e as Error).message),
  })
  const available = (Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[]).filter((p) => (p === 'discord' ? discord : google))
  return (
    <Card>
      <CardHead label="Comptes reliés" title="Discord et Google">
        Se connecter avec un compte déjà relié. Aucun compte n’est créé par ce biais.
      </CardHead>
      {[...new Set([...available, ...me.providers.map((p) => p.providerId)])].map((p) => {
        const linked = me.providers.find((x) => x.providerId === p)
        return (
          <Row key={p}>
            <p className="flex-1 text-[15px] font-medium">
              {PROVIDERS[p as keyof typeof PROVIDERS] ?? p} {linked && <span className="text-[13px] text-faint">· relié {ago(linked.since)}</span>}
            </p>
            {linked ? (
              <Button small disabled={ro || unlink.isPending} onClick={() => unlink.mutate(linked.id)}>
                Délier
              </Button>
            ) : (
              <Button small disabled={ro} onClick={() => void authClient.linkSocial({ provider: p as 'discord' | 'google', callbackURL: '/securite', errorCallbackURL: '/securite' })}>
                Relier
              </Button>
            )}
          </Row>
        )
      })}
      {error && <ErrorLine>{error}</ErrorLine>}
    </Card>
  )
}

// ---------------------------------------------------------------- appareils et sessions

export function DevicesPage() {
  const me = useMeCtx()
  const qc = useQueryClient()
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<SessionRow[]>('/me/sessions') })
  const devices = useQuery({ queryKey: ['devices'], queryFn: () => api<DeviceRow[]>('/me/devices') })
  const ro = !!me.session.fixedUntil
  const endSession = useMutation({ mutationFn: (id: string) => api(`/me/sessions/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }) })
  const endDevice = useMutation({ mutationFn: (key: string) => api(`/me/devices/${key}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['devices'] }) })
  return (
    <>
      <PageTitle label="Compte" title="Appareils">
        Navigateurs connectés à CONNECT. et appareils connectés à tes apps. Déconnecter un appareil lui retire l’accès tout de suite.
      </PageTitle>
      <div className="grid gap-4">
        <Card>
          <CardHead label="Apps" title="Appareils connectés" right={<Link to="/device"><Button small>Connecter une TV</Button></Link>} />
          {!devices.data ? (
            <Spinner />
          ) : devices.data.length ? (
            devices.data.map((d) => (
              <Row key={d.key}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium">
                    {d.name ?? 'Appareil'} <span className="text-muted">· {d.app}</span>
                  </p>
                  <p className="text-[12px] text-faint">
                    Connecté {ago(d.since)} · actif {ago(d.lastSeen)}
                    {d.expiresAt ? ` · accès jusqu’au ${dateTime(d.expiresAt)}` : ''}
                  </p>
                </div>
                <Button small disabled={ro || endDevice.isPending} onClick={() => endDevice.mutate(d.key)}>
                  Déconnecter
                </Button>
              </Row>
            ))
          ) : (
            <Empty>Aucun appareil connecté à une app.</Empty>
          )}
        </Card>
        <Card>
          <CardHead label="Navigateurs" title="Sessions CONNECT." />
          {!sessions.data ? (
            <Spinner />
          ) : (
            sessions.data.map((s) => (
              <Row key={s.id}>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 truncate text-[15px] font-medium">
                    {device(s.userAgent)} {s.current && <Pill tone="white">Celle-ci</Pill>} {s.fixedUntil && <Pill>QR</Pill>}
                  </p>
                  <p className="text-[12px] text-faint">
                    {s.ipAddress ?? '—'} · ouverte {ago(s.createdAt)} · active {ago(s.updatedAt)}
                  </p>
                </div>
                {!s.current && (
                  <Button small disabled={ro || endSession.isPending} onClick={() => endSession.mutate(s.id)}>
                    Fermer
                  </Button>
                )}
              </Row>
            ))
          )}
        </Card>
      </div>
    </>
  )
}

// ---------------------------------------------------------------- apps autorisées

export function AppsPage() {
  const me = useMeCtx()
  const qc = useQueryClient()
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppRow[]>('/me/apps') })
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/me/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['apps'] })
      void qc.invalidateQueries({ queryKey: ['devices'] })
    },
  })
  return (
    <>
      <PageTitle label="Compte" title="Apps">
        Les applications que tu as autorisées à utiliser ton compte. Retirer l’accès déconnecte tous leurs appareils ; elles redemanderont ton accord.
      </PageTitle>
      <Card>
        {!apps.data ? (
          <Spinner />
        ) : apps.data.length ? (
          apps.data.map((a) => (
            <Row key={a.clientId}>
              {a.icon ? (
                <img src={a.icon} alt="" className="h-11 w-11 rounded-[10px] object-cover" />
              ) : (
                <span className="grid h-11 w-11 place-items-center rounded-[10px] border border-line font-display text-[20px] text-accent">{a.name.charAt(0)}</span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold">{a.name}</p>
                <p className="text-[12px] text-faint">
                  Autorisée {ago(a.since)} · {a.devices} appareil{a.devices > 1 ? 's' : ''} · {a.scopes.join(', ')}
                </p>
              </div>
              <Button small disabled={!!me.session.fixedUntil || revoke.isPending} onClick={() => confirm(`Retirer l’accès de ${a.name} ?`) && revoke.mutate(a.clientId)}>
                Retirer l’accès
              </Button>
            </Row>
          ))
        ) : (
          <Empty>Aucune app autorisée pour l’instant.</Empty>
        )}
      </Card>
    </>
  )
}

// ---------------------------------------------------------------- activité

export function ActivityPage() {
  const activity = useQuery({ queryKey: ['activity'], queryFn: () => api<AuditRow[]>('/me/activity') })
  return (
    <>
      <PageTitle label="Compte" title="Activité">
        Connexions et changements de sécurité de ton compte (un an d’historique). Une ligne que tu ne reconnais pas ? Change ton mot de passe et ferme les sessions inconnues.
      </PageTitle>
      <Card>{activity.data ? <AuditList rows={activity.data} /> : <Spinner />}</Card>
    </>
  )
}

// ---------------------------------------------------------------- invitations

interface Invite {
  id: number
  email: string | null
  note: string | null
  createdAt: number
  expiresAt: number
  usedBy: number | null
  usedAt: number | null
  revokedAt: number | null
}

export function inviteState(i: Invite) {
  if (i.usedAt) return { label: 'Utilisée', tone: 'ok' as const }
  if (i.revokedAt) return { label: 'Annulée', tone: 'neutral' as const }
  if (i.expiresAt < Date.now()) return { label: 'Expirée', tone: 'neutral' as const }
  return { label: 'En attente', tone: 'white' as const }
}

export function InvitesPage() {
  const me = useMeCtx()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['invites'], queryFn: () => api<{ quota: Me['invites']; invites: Invite[] }>('/me/invites') })
  const [email, setEmail] = useState('')
  const [note, setNote] = useState('')
  const [created, setCreated] = useState<{ url: string; emailSent: boolean } | null>(null)
  const create = useMutation({
    mutationFn: () => api<{ url: string; emailSent: boolean }>('/me/invites', { json: { email: email.trim(), note: note.trim() || undefined } }),
    onSuccess: (r) => {
      setCreated(r)
      setEmail('')
      setNote('')
      void qc.invalidateQueries({ queryKey: ['invites'] })
    },
  })
  const revoke = useMutation({ mutationFn: (id: number) => api(`/me/invites/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['invites'] }) })
  const q = list.data?.quota ?? me.invites
  return (
    <>
      <PageTitle label="Compte" title="Invitations">
        L’inscription se fait sur invitation. Une invitation sert une fois et reste valable 7 jours.
      </PageTitle>
      <div className="grid gap-4">
        <Card>
          <CardHead label="Nouvelle invitation" title="Inviter quelqu’un" right={q.left == null ? <Pill tone="white">Illimité</Pill> : <Pill>{q.left} restante{q.left > 1 ? 's' : ''} cette semaine</Pill>} />
          <form onSubmit={(e) => (e.preventDefault(), create.mutate())} className="grid grid-cols-[1fr_1fr_auto] items-end gap-3 max-lg:grid-cols-1">
            <Field label="Adresse (facultatif)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} hint="L’invitation lui sera réservée." />
            <Field label="Note (facultatif)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} hint="Pour t’en souvenir." />
            <Button primary type="submit" busy={create.isPending} disabled={!!me.session.fixedUntil || q.left === 0}>
              Créer
            </Button>
          </form>
          {create.error && (
            <div className="mt-3">
              <ErrorLine>{(create.error as Error).message}</ErrorLine>
            </div>
          )}
          {created && (
            <div className="mt-5 rounded-[10px] border border-line p-4">
              <p className="mb-3 flex items-center gap-2 text-[14px]">
                <Dot /> {created.emailSent ? 'Envoyée par e-mail. Le lien, si tu veux le partager toi-même :' : 'Lien à partager (affiché une seule fois) :'}
              </p>
              <Copy value={created.url} />
            </div>
          )}
        </Card>
        <Card>
          <CardHead label="Historique" title="Mes invitations" />
          {!list.data ? (
            <Spinner />
          ) : list.data.invites.length ? (
            list.data.invites.map((i) => {
              const st = inviteState(i)
              return (
                <Row key={i.id}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium">{i.email ?? i.note ?? `Invitation n° ${i.id}`}</p>
                    <p className="text-[12px] text-faint">
                      Créée le {date(i.createdAt)} · expire {ago(i.expiresAt)}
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
      </div>
    </>
  )
}

