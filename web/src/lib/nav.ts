// Pages de l'espace connecté : une seule liste pour le menu, la recherche et le volet du compte
import { Activity, AppWindow, LayoutGrid, Mail, MonitorSmartphone, ShieldCheck } from 'lucide-react'

export const ACCOUNT = [
  { to: '/', label: 'Vue d’ensemble', icon: LayoutGrid },
  { to: '/securite', label: 'Sécurité', icon: ShieldCheck },
  { to: '/appareils', label: 'Appareils', icon: MonitorSmartphone },
  { to: '/apps', label: 'Apps', icon: AppWindow },
  { to: '/activite', label: 'Activité', icon: Activity },
  { to: '/invitations', label: 'Invitations', icon: Mail },
]
export const ADMIN = [
  { to: '/admin', label: 'Tableau de bord' },
  { to: '/admin/comptes', label: 'Comptes' },
  { to: '/admin/apps', label: 'Apps clientes' },
  { to: '/admin/canaux', label: 'Canaux sociaux' },
  { to: '/admin/groupes', label: 'Groupes' },
  { to: '/admin/demandes', label: 'Demandes' },
  { to: '/admin/invitations', label: 'Invitations' },
  { to: '/admin/activite', label: 'Activité des apps' },
  { to: '/admin/journal', label: 'Journal' },
]
/** Une entrée est active sur sa page et ses sous-pages ; « / » et « /admin » seulement sur elles-mêmes */
export const isOn = (path: string, to: string) => path === to || (to !== '/' && to !== '/admin' && path.startsWith(to + '/'))
