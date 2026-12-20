import type { LucideIcon } from 'lucide-react'
import {
  Award, BadgeCheck, Briefcase, PartyPopper, UserCheck, Bell, Building, CalendarRange, ClipboardCheck, DoorOpen, FolderOpen, GraduationCap, LineChart, Megaphone, MonitorPlay, School, ShieldAlert, UserRoundCog, Wrench, CalendarDays, CalendarPlus, ChartColumn, Clapperboard, FileCode2, IdCard, LayoutDashboard, ListTodo, MessagesSquare, ScrollText, Settings, ShieldCheck, Sparkles, StickyNote, Sun, Users, Video,
} from 'lucide-react'

export type NavItem = {
  to: string
  label: string
  icon: LucideIcon
  /** One permission, or several separated by | (any of them grants access). */
  permission?: string
  /** Delivery phase for modules not yet built; drives the honest "planned" page (and the planned areas on /admin). */
  phase?: number
  planned?: string[]
  /** Shown only while this optional module is switched on (chat: CHAT; tasks: CHAT + CHAT_TASKS). */
  feature?: 'chat' | 'tasks'
}

export type NavSection = { title: string; items: NavItem[] }

export const navigation: NavSection[] = [
  {
    title: 'Overview',
    items: [{ to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, permission: 'dashboard.view' }],
  },
  {
    // SmartClass academic module (V038, Dec 2026).
    title: 'Academics',
    items: [
      { to: '/my-timetable', label: 'My Timetable', icon: CalendarRange, permission: 'academic.view' },
      { to: '/academic/attendance', label: 'Attendance', icon: UserCheck, permission: 'academic.view|attendance.mark' },
      { to: '/academic/results', label: 'Marks & Results', icon: Award, permission: 'academic.view|marks.enter' },
      { to: '/academic/placements', label: 'Placements', icon: Briefcase, permission: 'placements.apply|placements.manage|placements.view' },
      { to: '/academic/online-classes', label: 'Online Classes', icon: MonitorPlay, permission: 'academic.view' },
      { to: '/academic/rooms', label: 'Rooms & Booking', icon: DoorOpen, permission: 'rooms.book' },
      { to: '/academic/substitutions', label: 'Substitutions', icon: UserRoundCog, permission: 'substitution.request' },
      { to: '/academic/timetable', label: 'Timetable Builder', icon: GraduationCap, permission: 'timetable.edit' },
      { to: '/academic/exams', label: 'Exams & Events', icon: ClipboardCheck, permission: 'exams.manage' },
      { to: '/academic/analytics', label: 'Academic Analytics', icon: LineChart, permission: 'analytics.view' },
      { to: '/academic/setup', label: 'Academic Set-up', icon: School, permission: 'academic.manage' },
    ],
  },
  {
    title: 'Campus',
    items: [
      { to: '/notices', label: 'Notice Board', icon: Megaphone },
      { to: '/academic/visitors', label: 'Visitors & Gate Pass', icon: BadgeCheck, permission: 'visitors.invite|visitors.desk' },
      { to: '/academic/events', label: 'Events & Venues', icon: PartyPopper, permission: 'academic.view|events.request' },
      { to: '/academic/resources', label: 'Resource Library', icon: FolderOpen, permission: 'resources.view' },
      { to: '/academic/maintenance', label: 'Maintenance', icon: Wrench, permission: 'maintenance.report' },
      { to: '/academic/moderation', label: 'Chat Moderation', icon: ShieldAlert, permission: 'chat.moderate' },
    ],
  },
  {
    title: 'Meetings',
    items: [
      { to: '/meetings', label: 'My Meetings', icon: Video, permission: 'meetings.view.own' },
      { to: '/calendar', label: 'Meeting Calendar', icon: CalendarDays, permission: 'calendar.view' },
      { to: '/schedule', label: 'Schedule Meeting', icon: CalendarPlus, permission: 'meetings.create' },
      { to: '/internal', label: 'Internal Meetings', icon: Users, permission: 'meetings.view.own' },
    ],
  },
  {
    // 20 Nov 2026: Chat, directly below Meetings (documentation/CHAT_MODULE_PHASE1.md).
    title: 'Communication',
    items: [
      { to: '/chat', label: 'Chat', icon: MessagesSquare, permission: 'chat.use', feature: 'chat' },
      // 20 Nov 2026: Phase 4 sections also in the menu (the same Chat workspace, opened on that section).
      { to: '/my-day', label: 'My Day', icon: Sun, permission: 'chat.tasks', feature: 'tasks' },
      { to: '/tasks', label: 'Tasks', icon: ListTodo, permission: 'chat.tasks', feature: 'tasks' },
      { to: '/notes', label: 'Notes', icon: StickyNote, permission: 'chat.tasks', feature: 'tasks' },
    ],
  },
  {
    title: 'Library',
    items: [
      { to: '/recordings', label: 'Recording Library', icon: Clapperboard, permission: 'recordings.view.own' },
      { to: '/notifications', label: 'Notifications', icon: Bell, permission: 'notifications.view' },
      { to: '/reports', label: 'Reports', icon: ChartColumn, permission: 'reports.view' },
    ],
  },
  {
    title: 'Organisation',
    items: [
      { to: '/employees', label: 'Employee Management', icon: IdCard, permission: 'employees.manage' },
      { to: '/organisation', label: 'Department Management', icon: Building, permission: 'org.manage' },
    ],
  },
  {
    title: 'System',
    items: [
      { to: '/admin', label: 'Administration', icon: ShieldCheck, permission: 'admin.settings', phase: 5,
        planned: ['Users, roles and permission matrix', 'SMTP, meeting, recording, security and retention settings', 'System health and background service status'] },
      { to: '/audit-log', label: 'Audit Log', icon: ScrollText, permission: 'audit.view' },
      { to: '/api-docs', label: 'API Documentation', icon: FileCode2, permission: 'api.docs.view' },
      { to: '/meeting-features', label: 'Meeting Features', icon: Sparkles, permission: 'features.manage' },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
]

export const allNavItems = navigation.flatMap((s) => s.items)
