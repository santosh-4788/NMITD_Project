import { useEffect, useState, type FocusEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { NavLink } from 'react-router-dom'
import { motion } from 'motion/react'
import { LogOut, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react'
import { ConnectLogo, ConnectMark } from '../components/brand/ConnectLogo'
import { OneInsureLogo } from '../components/brand/OneInsureLogo'
import { useAuth } from '../auth/AuthContext'
import { cn } from '../lib/cn'
import { navigation } from './navigation'
import { useChat } from '../pages/chat/ChatProvider'

type Props = { collapsed: boolean; onToggle: () => void; mobile?: boolean; onClose?: () => void }

export function Sidebar({ collapsed, onToggle, mobile, onClose }: Props) {
  const { can, signOut } = useAuth()
  const chat = useChat()
  const narrow = collapsed && !mobile
  // Collapsed sidebar labels (30 Nov 2026): ONE label at a time, drawn on <body> next to the item, so the page beside the sidebar
  // can never cover it (it was cut to "Lo…"/"Ex…") and a focused button plus a hovered one no longer show two labels at once.
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null)
  const tipProps = (label: string) =>
    narrow
      ? {
          onMouseEnter: (e: MouseEvent<HTMLElement>) => showTip(label, e.currentTarget),
          onMouseLeave: () => setTip(null),
          // Keyboard focus only - a mouse click also focuses the button, and the label must not stay behind after the click.
          onFocus: (e: FocusEvent<HTMLElement>) => e.currentTarget.matches(':focus-visible') && showTip(label, e.currentTarget),
          onBlur: () => setTip(null),
        }
      : {}
  function showTip(label: string, el: HTMLElement) {
    const r = el.getBoundingClientRect()
    setTip({ label, top: r.top + r.height / 2, left: r.right + 12 })
  }
  useEffect(() => {
    if (!narrow) setTip(null)
  }, [narrow])
  return (
    <div className="flex h-full flex-col bg-navy-900 text-white">
      <div className={cn('flex h-16 shrink-0 items-center border-b border-white/8', narrow ? 'justify-center px-2' : 'justify-between px-5')}>
        {narrow ? <ConnectMark size={36} /> : <ConnectLogo tone="light" size={34} />}
        {mobile && (
          <button onClick={onClose} aria-label="Close menu" className="flex size-9 items-center justify-center rounded-md text-white/70 hover:bg-white/10 hover:text-white">
            <X className="size-5" />
          </button>
        )}
      </div>

      <nav aria-label="Main" className="scrollbar-thin flex-1 overflow-x-hidden overflow-y-auto px-3 py-3 [scrollbar-color:rgb(255_255_255/0.15)_transparent]">
        {navigation.map((section) => {
          const tasksOn = chat.enabled && !!(chat.status?.enabled && chat.status.tasks)
          const items = section.items.filter((i) => (!i.permission || can(i.permission)) && (!i.feature || (i.feature === 'tasks' ? tasksOn : chat.enabled)))
          if (!items.length) return null
          return (
            <div key={section.title} className="mb-3">
              {narrow ? (
                <div className="mx-auto mb-2 h-px w-6 bg-white/10" />
              ) : (
                <p className="eyebrow mb-1.5 px-3 text-white/38">{section.title}</p>
              )}
              <ul className="flex flex-col gap-0.5">
                {items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      onClick={() => (setTip(null), mobile && onClose?.())}
                      aria-label={narrow ? item.label : undefined}
                      {...tipProps(item.label)}
                      className={({ isActive }) =>
                        cn(
                          'group/nav relative flex h-9 items-center gap-3 rounded-md text-[13.5px] font-medium transition-colors duration-150',
                          narrow ? 'justify-center' : 'px-3',
                          isActive ? 'text-white' : 'text-white/65 hover:bg-white/6 hover:text-white',
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <motion.span
                              layoutId={mobile ? 'nav-active-m' : 'nav-active'}
                              className="absolute inset-0 rounded-md bg-gradient-to-r from-brand-500/35 to-brand-500/10 ring-1 ring-white/10"
                              transition={{ type: 'spring', stiffness: 500, damping: 40 }}
                            />
                          )}
                          {isActive && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full bg-cyan-400" />}
                          <item.icon className={cn('relative size-[18px] shrink-0', isActive ? 'text-cyan-400' : '')} />
                          {!narrow && <span className="relative truncate">{item.label}</span>}
                          {item.feature === 'chat' && chat.unread > 0 && (
                            <span
                              className={cn(
                                'relative flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-cyan-400 px-1 text-[10.5px] font-bold text-navy-950',
                                narrow ? 'absolute top-0.5 right-1.5 h-4 min-w-4 text-[9.5px]' : 'ml-auto',
                              )}
                              aria-label={`${chat.unread} unread chat${chat.unread === 1 ? '' : 's'}`}
                              data-testid="nav-chat-badge"
                            >
                              {chat.unread > 99 ? '99+' : chat.unread}
                            </span>
                          )}
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </nav>

      <div className="shrink-0 border-t border-white/8 p-3">
        <button
          onClick={() => void signOut('user')}
          aria-label={narrow ? 'Logout' : undefined}
          className={cn('group/nav relative flex h-10 w-full items-center gap-3 rounded-md text-[13.5px] font-medium text-white/65 transition-colors hover:bg-white/6 hover:text-white', narrow ? 'justify-center' : 'px-3')}
          {...tipProps('Logout')}
        >
          <LogOut className="size-[18px]" />
          {!narrow && 'Logout'}
        </button>
        {!mobile && (
          <button
            onClick={() => (setTip(null), onToggle())}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cn('group/nav relative mt-1 flex h-10 w-full items-center gap-3 rounded-md text-[13px] text-white/45 transition-colors hover:bg-white/6 hover:text-white', narrow ? 'justify-center' : 'px-3')}
            {...tipProps('Expand sidebar')}
          >
            {collapsed ? <PanelLeftOpen className="size-[18px]" /> : <PanelLeftClose className="size-[18px]" />}
            {!narrow && 'Collapse'}
          </button>
        )}
        {!narrow && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-md bg-white/4 px-3 py-2">
            <span className="text-[10.5px] leading-tight text-white/45">A platform by</span>
            <OneInsureLogo height={18} />
          </div>
        )}
      </div>
      {tip &&
        createPortal(
          <span
            role="tooltip"
            style={{ top: tip.top, left: tip.left }}
            className="pointer-events-none fixed z-[1000] -translate-y-1/2 rounded-sm bg-navy-950 px-2.5 py-1.5 text-[12px] font-medium whitespace-nowrap text-white shadow-overlay ring-1 ring-white/10"
            data-testid="sidebar-tooltip"
          >
            {tip.label}
          </span>,
          document.body,
        )}
    </div>
  )
}
