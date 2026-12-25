// Coque de l'espace connecté : le menu de la suite (socle), avec les pages du compte et de l'administration.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AppWindow, LifeBuoy, Mail, MonitorSmartphone, Shield, ShieldCheck } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router'
import { Centered } from '@/pages/Public'
import { api } from '@/lib/api'
import { authClient } from '@/lib/auth'
import { dateTime } from '@/lib/format'
import { ACCOUNT, ADMIN, isOn } from '@/lib/nav'
import { toast, useToast } from '@/lib/toast'
import { AccountSheet, AdminBadge, ContextMenuHost, generalMenu, NavGroup, NavItem, SheetActions, SheetIdentity, SheetShortcut, SheetShortcuts, SuiteNav, useSuiteKeys, type ActiveApp } from '../../../socle/web'
import { SearchOverlay } from './SearchOverlay'
import { Symbol, Wordmark } from './ui'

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

function Avatar({ name, image, size = 40 }: { name: string; image?: string | null; size?: number }) {
  if (image?.startsWith('https://')) return <img src={image} alt="" className="rounded-full object-cover" style={{ width: size, height: size }} />
  return (
    <span className="grid shrink-0 place-items-center rounded-full bg-white font-semibold text-black" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {name.charAt(0).toUpperCase()}
    </span>
  )
}

async function signOut() {
  await authClient.signOut()
  // Rechargement complet : plus rien de la session (cache des requêtes, état du client) ne survit
  location.replace('/login')
}

const FOLDED = 'connect.menu'

export function Shell() {
  const me = useMe()
  const navigate = useNavigate()
  const loc = useLocation()
  const qc = useQueryClient()
  const apps = useQuery({ queryKey: ['suite'], queryFn: () => api<{ apps: ActiveApp[] }>('/me/suite').then((r) => r.apps), staleTime: 5 * 60_000, retry: false, enabled: !!me.data })
  const [expanded, setExpanded] = useState(() => localStorage.getItem(FOLDED) !== '0')
  const [drawer, setDrawer] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [search, setSearch] = useState<string | null>(null)
  const message = useToast()
  const fold = (v: boolean) => {
    localStorage.setItem(FOLDED, v ? '1' : '0')
    setExpanded(v)
  }

  useEffect(() => {
    if (me.isError) navigate(`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`, { replace: true })
  }, [me.isError, navigate, loc.pathname, loc.search])
  useEffect(() => {
    setDrawer(false)
    setSheet(false)
  }, [loc.pathname])
  useSuiteKeys({
    search: () => setSearch((s) => (s === null ? '' : null)),
    menu: () => (matchMedia('(min-width: 768px)').matches ? fold(!expanded) : setDrawer((d) => !d)),
  })

  if (!me.data) return <Centered />
  const { user, session } = me.data
  const admin = user.role === 'admin'
  const close = () => setSheet(false)
  return (
    <div
      className="min-h-dvh"
      onContextMenu={(e) =>
        generalMenu(e, {
          navigate,
          back: (d) => navigate(d),
          search: (q = '') => setSearch(q),
          refresh: () => void qc.invalidateQueries(),
          settings: '/securite',
          toast,
        })
      }
    >
      <SuiteNav
        here="connect"
        apps={apps.data}
        name="CONNECT."
        symbol={(size) => (
          <span className="block shrink-0" style={{ width: size, height: size }}>
            <Symbol className="h-full w-full" />
          </span>
        )}
        wordmark={() => <Wordmark className="h-[15px] w-auto" />}
        Link={Link}
        expanded={expanded}
        onExpanded={fold}
        drawer={drawer}
        onDrawer={setDrawer}
        onSearch={() => setSearch('')}
        person={{
          name: user.name,
          avatar: (size) => <Avatar name={user.name} image={user.image} size={size} />,
          mark: admin && <AdminBadge />,
          line: 'Compte',
          badge: 0,
          open: sheet,
          onOpen: () => (setDrawer(false), setSheet(!sheet)),
        }}
      >
        <NavGroup label="Compte">
          {ACCOUNT.map((i) => (
            <NavItem key={i.to} {...i} active={isOn(loc.pathname, i.to)} />
          ))}
        </NavGroup>
        {admin && (
          <NavGroup label="Administration">
            <NavItem to="/admin" label="Administration" icon={Shield} active={loc.pathname.startsWith('/admin')} tabs={ADMIN.map((i) => ({ ...i, active: isOn(loc.pathname, i.to) }))} up />
          </NavGroup>
        )}
      </SuiteNav>
      <main className="pl-[var(--nav-w)] transition-[padding] duration-300 ease-smooth max-md:pt-[60px]">
        <div className="mx-auto max-w-[1080px] px-[var(--page-x)] pt-10 pb-20 max-md:pt-7">
          {session.fixedUntil && (
            <p className="mb-6 rounded-[10px] border border-line px-4 py-3 text-[14px] text-muted">
              Session ouverte par QR code, jusqu’au {dateTime(session.fixedUntil)}. Les réglages de sécurité sont en lecture seule.
            </p>
          )}
          <Outlet context={me.data} />
        </div>
      </main>
      <AccountSheet
        tab={sheet ? 'me' : null}
        onTab={(t) => setSheet(!!t)}
        social={false}
        me={
          <>
            <SheetIdentity avatar={<Avatar name={user.name} image={user.image} size={56} />} name={user.name} mark={admin && <AdminBadge />} line={user.email} />
            <div className="mt-5">
              <SheetShortcuts>
                <SheetShortcut Link={Link} to="/securite" icon={<ShieldCheck size={18} />} label="Sécurité" onClick={close} />
                <SheetShortcut Link={Link} to="/appareils" icon={<MonitorSmartphone size={18} />} label="Appareils" onClick={close} />
                <SheetShortcut Link={Link} to="/apps" icon={<AppWindow size={18} />} label="Apps" onClick={close} />
                <SheetShortcut Link={Link} to="/invitations" icon={<Mail size={18} />} label="Invitations" onClick={close} />
                <SheetShortcut Link={Link} to="/aide" icon={<LifeBuoy size={18} />} label="Aide" onClick={close} />
              </SheetShortcuts>
            </div>
            <SheetActions onSignOut={() => void signOut()} />
          </>
        }
      />
      {search !== null && <SearchOverlay initial={search} admin={admin} apps={apps.data} onClose={() => setSearch(null)} />}
      <ContextMenuHost onError={toast} />
      {message && (
        <p role="status" className="glass-float fixed bottom-6 left-1/2 z-[140] -translate-x-1/2 rounded-[10px] px-4 py-3 text-[14px]">
          {message}
        </p>
      )}
    </div>
  )
}

export const AdminOnly = ({ me, children }: { me: Me; children: ReactNode }) =>
  me.user.role === 'admin' ? <>{children}</> : <p className="text-muted">Réservé aux administrateurs.</p>
export { Avatar }
