// Coque de l'espace connecté : panneau vertical (comme DISTRACT), groupes Compte et Administration, carte du profil.
import { useQuery } from '@tanstack/react-query'
import { Activity, AppWindow, Gauge, Inbox, KeyRound, LayoutGrid, LogOut, Mail, Menu, MonitorSmartphone, ScrollText, ShieldCheck, UsersRound, Users, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { Centered } from '@/pages/Public'
import { api } from '@/lib/api'
import { authClient } from '@/lib/auth'
import { dateTime } from '@/lib/format'
import { cx, Dot, Symbol, Wordmark } from './ui'

export interface Me {
  user: { id: number; name: string; email: string; emailVerified: boolean; image: string | null; role: string | null; twoFactorEnabled: boolean; createdAt: string }
  session: { id: string; fixedUntil: number | null; expiresAt: string; fresh: boolean }
  hasPassword: boolean
  providers: { id: string; providerId: string; since: string }[]
  passkeys: { id: string; name: string | null; deviceType: string; backedUp: number; createdAt: string }[]
  mailOtp: boolean
  invites: { limit: number | null; used: number; left: number | null }
}
export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), retry: false })

const ACCOUNT = [
  { to: '/', label: 'Vue d’ensemble', icon: LayoutGrid, end: true },
  { to: '/securite', label: 'Sécurité', icon: ShieldCheck },
  { to: '/appareils', label: 'Appareils', icon: MonitorSmartphone },
  { to: '/apps', label: 'Apps', icon: AppWindow },
  { to: '/activite', label: 'Activité', icon: Activity },
  { to: "/social", label: "Amis et messages", icon: UsersRound },
  { to: '/invitations', label: 'Invitations', icon: Mail },
]
const ADMIN = [
  { to: '/admin', label: 'Tableau de bord', icon: Gauge, end: true },
  { to: '/admin/comptes', label: 'Comptes', icon: Users },
  { to: '/admin/apps', label: 'Apps clientes', icon: KeyRound },
  { to: "/admin/canaux", label: "Canaux sociaux", icon: UsersRound },
  { to: '/admin/groupes', label: 'Groupes', icon: UsersRound },
  { to: '/admin/demandes', label: 'Demandes', icon: Inbox },
  { to: '/admin/invitations', label: 'Invitations', icon: Mail },
  { to: '/admin/activite', label: 'Activité des apps', icon: Activity },
  { to: '/admin/journal', label: 'Journal', icon: ScrollText },
]

function Item({ to, label, icon: Icon, end, onClick }: { to: string; label: string; icon: typeof Gauge; end?: boolean; onClick?: () => void }) {
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onClick}
      className={({ isActive }) =>
        cx('flex h-11 items-center gap-3 rounded-full px-4 text-[14px] font-medium transition-colors', isActive ? 'bg-white text-black' : 'text-muted hover:bg-glass-strong hover:text-text')
      }
    >
      {({ isActive }) => (
        <>
          <Icon size={18} aria-hidden />
          <span className="flex-1 truncate">{label}</span>
          {isActive && <Dot />}
        </>
      )}
    </NavLink>
  )
}

function Avatar({ name, image, size = 40 }: { name: string; image?: string | null; size?: number }) {
  if (image?.startsWith('https://')) return <img src={image} alt="" className="rounded-full object-cover" style={{ width: size, height: size }} />
  return (
    <span className="grid shrink-0 place-items-center rounded-full bg-white font-semibold text-black" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {name.charAt(0).toUpperCase()}
    </span>
  )
}

function Panel({ me, onNav }: { me: Me; onNav?: () => void }) {
  const isAdmin = me.user.role === 'admin'
  return (
    <div className="flex h-full flex-col">
      <NavLink to="/" onClick={onNav} className="flex items-center gap-3 px-3 pt-2 pb-7" aria-label="CONNECT.">
        <Symbol className="h-9 w-9" />
        <Wordmark className="h-[15px] w-auto" />
      </NavLink>
      <nav className="flex-1 overflow-y-auto">
        <p className="label-section mb-2 px-4">Compte</p>
        <div className="grid gap-1">
          {ACCOUNT.map((i) => (
            <Item key={i.to} {...i} onClick={onNav} />
          ))}
        </div>
        {isAdmin && (
          <>
            <p className="label-section mt-7 mb-2 px-4">Administration</p>
            <div className="grid gap-1">
              {ADMIN.map((i) => (
                <Item key={i.to} {...i} onClick={onNav} />
              ))}
            </div>
          </>
        )}
      </nav>
      <div className="mt-4 flex items-center gap-3 rounded-[10px] border border-line p-3">
        <Avatar name={me.user.name} image={me.user.image} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold">{me.user.name}</p>
          <p className="truncate text-[12px] text-muted">{me.user.email}</p>
        </div>
        <button
          type="button"
          title="Se déconnecter"
          aria-label="Se déconnecter"
          className="grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-glass-strong hover:text-text"
          onClick={async () => {
            await authClient.signOut()
            // Rechargement complet : plus rien de la session (cache des requêtes, état du client) ne survit
            location.replace('/login')
          }}
        >
          <LogOut size={17} />
        </button>
      </div>
    </div>
  )
}

export function Shell() {
  const me = useMe()
  const navigate = useNavigate()
  const loc = useLocation()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (me.isError) navigate(`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`, { replace: true })
  }, [me.isError, navigate, loc.pathname, loc.search])

  if (!me.data) return <Centered />
  const fixed = me.data.session.fixedUntil
  return (
    <div className="min-h-dvh">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[var(--nav-w)] border-r border-line bg-black/80 p-4 backdrop-blur md:block">
        <Panel me={me.data} />
      </aside>
      {/* Téléphone : barre du haut + même panneau en tiroir */}
      <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-line bg-black/85 px-[var(--page-x)] backdrop-blur md:hidden">
        <NavLink to="/" className="flex items-center gap-2.5">
          <Symbol className="h-8 w-8" />
          <Wordmark className="h-[13px] w-auto" />
        </NavLink>
        <button type="button" onClick={() => setOpen(true)} aria-label="Menu" className="grid h-10 w-10 place-items-center rounded-full border border-line">
          <Menu size={19} />
        </button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 bg-[var(--overlay)] md:hidden" onClick={() => setOpen(false)}>
          <div className="h-full w-[290px] max-w-[85vw] border-r border-line bg-black p-4" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setOpen(false)} aria-label="Fermer" className="absolute top-4 right-4 grid h-10 w-10 place-items-center rounded-full border border-line bg-black">
              <X size={18} />
            </button>
            <Panel me={me.data} onNav={() => setOpen(false)} />
          </div>
        </div>
      )}
      <main className="md:pl-[var(--nav-w)]">
        <div className="mx-auto max-w-[1080px] px-[var(--page-x)] pt-10 pb-20 max-md:pt-7">
          {fixed && (
            <p className="mb-6 rounded-[10px] border border-line px-4 py-3 text-[14px] text-muted">
              Session ouverte par QR code, jusqu’au {dateTime(fixed)}. Les réglages de sécurité sont en lecture seule.
            </p>
          )}
          <Outlet context={me.data} />
        </div>
      </main>
    </div>
  )
}

export const AdminOnly = ({ me, children }: { me: Me; children: ReactNode }) =>
  me.user.role === 'admin' ? <>{children}</> : <p className="text-muted">Réservé aux administrateurs.</p>
export { Avatar }
