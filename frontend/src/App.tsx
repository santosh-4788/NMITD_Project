import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { MotionConfig } from 'motion/react'
import { AuthProvider, HomeRedirect, RedirectIfAuthenticated, RequireAuth, RequirePermission } from './auth/AuthContext'
import { ToastProvider } from './components/ui/Toast'
import { AuthLayout } from './layouts/AuthLayout'
import { AppLayout } from './layouts/AppLayout'
import { allNavItems } from './layouts/navigation'
import { LoginPage } from './pages/auth/LoginPage'
import { MfaPage } from './pages/auth/MfaPage'
import { ChangePasswordPage, ForgotPasswordPage, ResetPasswordPage } from './pages/auth/PasswordPages'
import { AccessDeniedPage, AccountLockedPage, SessionExpiredPage } from './pages/auth/StatusPages'
import { DashboardPage } from './pages/DashboardPage'
import { PlannedModulePage } from './pages/PlannedModulePage'
import { AdminPage } from './pages/admin/AdminPage'
import { AuditLogPage } from './pages/admin/AuditLogPage'
import { ApiDocsPage } from './pages/admin/ApiDocsPage'
import { MeetingFeaturesPage } from './pages/admin/MeetingFeaturesPage'
import { RecordingsRoutes } from './pages/recordings/RecordingsPage'
import { EmployeesPage } from './pages/employees/EmployeesPage'
import { OrganisationPage } from './pages/org/OrganisationPage'
import { SettingsPage } from './pages/settings/SettingsPage'
import { CalendarPage } from './pages/calendar/CalendarPage'
import { JoinPage } from './pages/JoinPage'
import { LinkJoinPage } from './pages/LinkJoinPage'
import { AppDownloadPage } from './pages/AppDownloadPage'
import { ScheduleMeetingPage } from './pages/meetings/MeetingForm'
import { InternalMeetingsPage, MeetingsRoutes } from './pages/meetings/MeetingsPages'
import { NotificationsPage } from './pages/notifications/NotificationsPage'
import { ReportsPage } from './pages/reports/ReportsPage'
import { RoomLoading } from './pages/room/RoomScreens'
import { ErrorBoundary, PageErrorCard } from './components/ErrorBoundary'
import { MyTimetablePage } from './pages/academic/MyTimetablePage'
import { TimetableBuilderPage } from './pages/academic/TimetableBuilderPage'
import { RoomsPage } from './pages/academic/RoomsPage'
import { ModerationPage, OnlineClassesPage, SubstitutionsPage } from './pages/academic/OpsPages'
import { AnalyticsPage, ExamsPage, MaintenancePage, NoticesPage, ResourcesPage } from './pages/academic/CampusPages'
import { AcademicSetupPage } from './pages/academic/AcademicSetupPage'
import AttendancePage from './pages/academic/AttendancePage'
import ResultsPage from './pages/academic/ResultsPage'
import VisitorsPage from './pages/academic/VisitorsPage'
import EventsPage from './pages/academic/EventsPage'
import PlacementsPage from './pages/academic/PlacementsPage'

// Phase 4: the video room (LiveKit client + components) is a separate chunk, downloaded only when someone joins.
const EmployeeRoomPage = lazy(() => import('./pages/room/EmployeeRoomPage'))
// Chat workspace (20 Nov 2026): its own chunk, downloaded only when someone opens Chat.
const ChatPage = lazy(() => import('./pages/chat/ChatPage'))

function LegacyRoomRedirect() {
  const { id = '' } = useParams()
  return <Navigate to={`/meetings/${id}/room`} replace />
}

// Phase 2 and 3 modules. Every other navigation item still renders the honest PlannedModulePage.
// The Chat workspace; /my-day, /tasks and /notes open it on that section (menu items below Chat).
const chatWorkspace = (
  <ErrorBoundary fallback={() => <PageErrorCard onRetry={() => window.location.reload()} />}>
    <Suspense fallback={<div className="oic-chat animate-pulse rounded-xl border border-line bg-surface" aria-busy="true" aria-label="Loading Chat" />}>
      <ChatPage />
    </Suspense>
  </ErrorBoundary>
)

const builtPages: Record<string, ReactNode> = {
  '/meetings': <MeetingsRoutes />,
  '/calendar': <CalendarPage />,
  '/schedule': <ScheduleMeetingPage />,
  '/internal': <InternalMeetingsPage />,
  '/notifications': <NotificationsPage />,
  '/employees': <EmployeesPage />,
  '/organisation': <OrganisationPage />,
  '/admin': <AdminPage />,
  '/audit-log': <AuditLogPage />,
  '/api-docs': <ApiDocsPage />,
  '/meeting-features': <MeetingFeaturesPage />,
  '/recordings': <RecordingsRoutes />,
  '/reports': <ReportsPage />,
  '/settings': <SettingsPage />,
  '/chat': chatWorkspace,
  '/my-day': chatWorkspace,
  '/tasks': chatWorkspace,
  '/notes': chatWorkspace,
  '/my-timetable': <MyTimetablePage />,
  '/academic/online-classes': <OnlineClassesPage />,
  '/academic/attendance': <AttendancePage />,
  '/academic/results': <ResultsPage />,
  '/academic/visitors': <VisitorsPage />,
  '/academic/events': <EventsPage />,
  '/academic/placements': <PlacementsPage />,
  '/academic/rooms': <RoomsPage />,
  '/academic/substitutions': <SubstitutionsPage />,
  '/academic/timetable': <TimetableBuilderPage />,
  '/academic/exams': <ExamsPage />,
  '/academic/analytics': <AnalyticsPage />,
  '/academic/setup': <AcademicSetupPage />,
  '/notices': <NoticesPage />,
  '/academic/resources': <ResourcesPage />,
  '/academic/maintenance': <MaintenancePage />,
  '/academic/moderation': <ModerationPage />,
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
        <ToastProvider>
          <Routes>
            <Route element={<AuthLayout />}>
              <Route element={<RedirectIfAuthenticated />}>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                <Route path="/reset-password" element={<ResetPasswordPage />} />
                <Route path="/mfa" element={<MfaPage />} />
                <Route path="/account-locked" element={<AccountLockedPage />} />
                <Route path="/session-expired" element={<SessionExpiredPage />} />
              </Route>
              <Route path="/change-password" element={<ChangePasswordPage />} />
              <Route path="/access-denied" element={<AccessDeniedPage />} />
              {/* Public: customers and guests open their e-mailed invitation link without signing in. */}
              <Route path="/join/:token" element={<JoinPage />} />
              {/* Public: the shareable meeting link (anyone can ask to join; a host admits them). */}
              <Route path="/m/:token" element={<LinkJoinPage />} />
              {/* Public: the Android app download (APK from our own server). */}
              <Route path="/get-app" element={<AppDownloadPage />} />
            </Route>

            <Route element={<RequireAuth />}>
              {/* Full-screen meeting room, outside the app shell. The API decides who may join. */}
              <Route
                path="/meetings/:id/room"
                element={
                  <ErrorBoundary fallback={() => <div className="oic-room-canvas fixed inset-0 z-40 flex items-center justify-center bg-[#081525]"><PageErrorCard dark onRetry={() => window.location.reload()} /></div>}>
                    <Suspense fallback={<RoomLoading />}>
                      <EmployeeRoomPage />
                    </Suspense>
                  </ErrorBoundary>
                }
              />
              <Route path="/room/:id" element={<LegacyRoomRedirect />} />
              <Route element={<AppLayout />}>
                <Route path="/dashboard" element={<RequirePermission permission="dashboard.view"><DashboardPage /></RequirePermission>} />
                {allNavItems
                  .filter((i) => i.to !== '/dashboard')
                  .map((i) => (
                    <Route key={i.to} path={`${i.to}/*`} element={<RequirePermission permission={i.permission}>{builtPages[i.to] ?? <PlannedModulePage />}</RequirePermission>} />
                  ))}
                <Route path="*" element={<PlannedModulePage />} />
              </Route>
            </Route>
            <Route path="/" element={<HomeRedirect />} />
          </Routes>
        </ToastProvider>
      </AuthProvider>
    </MotionConfig>
  )
}
