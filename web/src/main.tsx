import { ChannelsPage } from "@/pages/Social"
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider, redirect } from 'react-router'
import { Shell } from '@/components/Shell'
import { ActivityPage, AppsPage, DevicesPage, InvitesPage, OverviewPage, SecurityPage } from '@/pages/Account'
import { AdminActivityPage, AdminGroupPage, AdminGroupsPage, AdminRequestsPage, InvitePage } from '@/pages/Access'
import { AdminAuditPage, AdminClientPage, AdminClientsPage, AdminInvitesPage, AdminOverviewPage, AdminUserPage, AdminUsersPage } from '@/pages/Admin'
import { LoginPage } from '@/pages/Login'
import { AccessDeniedPage, ConsentPage, DevicePage, ForgotPasswordPage, HelpPage, LinkPage, NotFound, RegisterPage, ResetPasswordPage } from '@/pages/Public'
import { appUrl } from '../../socle/web/apps'
import './index.css'

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 1 } } })

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  { path: '/invite/:key', element: <InvitePage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/consent', element: <ConsentPage /> },
  { path: '/device', element: <DevicePage /> },
  { path: '/link', element: <LinkPage /> },
  { path: '/acces-refuse', element: <AccessDeniedPage /> },
  { path: '/aide', element: <HelpPage /> },
  {
    element: <Shell />,
    children: [
      { path: '/', element: <OverviewPage /> },
      { path: '/securite', element: <SecurityPage /> },
      { path: '/appareils', element: <DevicesPage /> },
      { path: '/apps', element: <AppsPage /> },
      { path: '/activite', element: <ActivityPage /> },
      { path: "/social", loader: ({ request }) => redirect(new URL(request.url).searchParams.get("app") === "organize" ? appUrl('organize', '/messages') : "/") },
      { path: "/admin/canaux", element: <ChannelsPage /> },
      { path: '/invitations', element: <InvitesPage /> },
      { path: '/admin', element: <AdminOverviewPage /> },
      { path: '/admin/comptes', element: <AdminUsersPage /> },
      { path: '/admin/comptes/:id', element: <AdminUserPage /> },
      { path: '/admin/apps', element: <AdminClientsPage /> },
      { path: '/admin/apps/:id', element: <AdminClientPage /> },
      { path: '/admin/invitations', element: <AdminInvitesPage /> },
      { path: '/admin/groupes', element: <AdminGroupsPage /> },
      { path: '/admin/groupes/:id', element: <AdminGroupPage /> },
      { path: '/admin/demandes', element: <AdminRequestsPage /> },
      { path: '/admin/activite', element: <AdminActivityPage /> },
      { path: '/admin/journal', element: <AdminAuditPage /> },
    ],
  },
  { path: '*', element: <NotFound /> },
])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
