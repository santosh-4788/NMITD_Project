import { useEffect, useRef, useState } from 'react'
import { NavLink } from 'react-router-dom'
import { Bell, CalendarDays, LayoutDashboard, MessagesSquare, Plus, Sun } from 'lucide-react'
import { useAuth } from '../auth/AuthContext'
import { cn } from '../lib/cn'
import { NewMeetingDialog } from '../pages/meetings/QuickMeetingDialogs'
import { useChat } from '../pages/chat/ChatProvider'

/**
 * Phones (Android / iOS): bottom tab bar with the most used places and a central "New meeting" button, like a native app.
 * Only destinations the user may open are shown; everything else stays in the menu (top left).
 * While Chat is switched on it takes Calendar's place (approved decision D2; Calendar stays in the menu).
 */
export function MobileTabBar() {
  const { can } = useAuth()
  const chat = useChat()
  const [starting, setStarting] = useState(false)
  const tabs = [
    can('dashboard.view') && { to: '/dashboard', label: 'Home', icon: LayoutDashboard },
    chat.enabled
      ? { to: '/chat', label: 'Chat', icon: MessagesSquare, badge: chat.unread }
      : can('calendar.view') && { to: '/calendar', label: 'Calendar', icon: CalendarDays },
    // 21 Nov 2026: Meetings left the bar (it stays in the menu); the + sits in the middle of the four tabs.
    can('meetings.create') && { to: '', label: 'New', icon: Plus },
    // V033: My Day (tasks, Top 3, reviews) one tap away on phones when Notes & tasks is on for this person.
    chat.status?.enabled && chat.status.tasks && { to: '/my-day', label: 'My Day', icon: Sun },
    can('notifications.view') && { to: '/notifications', label: 'Alerts', icon: Bell },
  ].filter((t): t is { to: string; label: string; icon: typeof Plus; badge?: number } => !!t)
  // 25 Nov 2026: the bar's real height (it differs by phone and browser) for pages that fill the screen above it (Chat).
  const bar = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = bar.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const set = () => root.style.setProperty('--oic-tabbar-h', `${Math.round(el.getBoundingClientRect().height)}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => {
      ro.disconnect()
      root.style.removeProperty('--oic-tabbar-h')
    }
  }, [tabs.length])
  if (tabs.length < 2) return null

  return (
    <>
      <nav ref={bar} aria-label="Quick navigation" className="oic-tabbar fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur md:hidden" data-testid="mobile-tabbar">
        <ul className="mx-auto flex max-w-[560px] items-stretch justify-around">
          {tabs.map(({ to, label, icon: Icon, badge }) =>
            to ? (
              <li key={to} className="flex-1">
                <NavLink
                  to={to}
                  className={({ isActive }) =>
                    cn('flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors', isActive ? 'text-brand-600' : 'text-ink-muted')
                  }
                  data-testid={to === '/chat' ? 'tab-chat' : undefined}
                >
                  <span className="relative">
                    <Icon className="size-[22px]" aria-hidden />
                    {!!badge && badge > 0 && (
                      <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9.5px] font-bold text-white ring-2 ring-surface">
                        {badge > 99 ? '99+' : badge}
                      </span>
                    )}
                  </span>
                  {label}
                </NavLink>
              </li>
            ) : (
              <li key="new" className="flex flex-1 justify-center">
                <button
                  type="button"
                  onClick={() => setStarting(true)}
                  className="-mt-4 flex size-14 items-center justify-center rounded-full bg-brand-500 text-white shadow-[0_8px_20px_rgb(40_120_229/0.45)] active:scale-95"
                  aria-label="Start an instant meeting"
                  data-testid="tab-new-meeting"
                >
                  <Plus className="size-7" />
                </button>
              </li>
            ),
          )}
        </ul>
      </nav>
      <NewMeetingDialog open={starting} onClose={() => setStarting(false)} />
    </>
  )
}
