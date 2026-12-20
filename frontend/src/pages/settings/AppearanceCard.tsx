import { useEffect, useRef, type ReactNode } from 'react'
import { Check, Monitor, Moon, RotateCcw, Sun } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { Card, CardHeader } from '../../components/ui/Card'
import { cn } from '../../lib/cn'
import {
  DEFAULT_APPEARANCE, resetAppearance, setAppearance, useAppearance, useDarkMode,
  type Accent, type ChatBubble, type ChatText, type ChatWallpaper, type PortalMode,
} from '../../lib/appearance'

/* Settings → Appearance (25 Nov 2026): portal theme (light / dark / match device, accent colour) and chat theme
   (wallpaper, bubble colour, text size). Changes apply at once and are saved to the account (lib/appearance.ts). */

const modes: { key: PortalMode; label: string; icon: ReactNode }[] = [
  { key: 'light', label: 'Light', icon: <Sun className="size-4" /> },
  { key: 'dark', label: 'Dark', icon: <Moon className="size-4" /> },
  { key: 'system', label: 'Auto', icon: <Monitor className="size-4" /> },
]
const accents: { key: Accent; label: string; color: string }[] = [
  { key: 'blue', label: 'Blue', color: '#3B82F6' },
  { key: 'teal', label: 'Teal', color: '#0D9488' },
  { key: 'purple', label: 'Purple', color: '#7C3AED' },
  { key: 'green', label: 'Green', color: '#16A34A' },
  { key: 'rose', label: 'Rose', color: '#E11D48' },
  { key: 'orange', label: 'Orange', color: '#EA580C' },
]
const walls: { key: ChatWallpaper; label: string; light: string; dark: string }[] = [
  { key: 'plain', label: 'Plain', light: '#FFFFFF', dark: '#0B141A' },
  { key: 'doodle', label: 'Doodle', light: '#EFE7DD', dark: '#0B141A' },
  { key: 'sky', label: 'Sky', light: '#E8F1FB', dark: '#0E1C2B' },
  { key: 'mint', label: 'Mint', light: '#E5F5EC', dark: '#0C1F18' },
  { key: 'sand', label: 'Sand', light: '#F6EFE2', dark: '#1F1A12' },
  { key: 'lavender', label: 'Lavender', light: '#EFEAFB', dark: '#1A1628' },
  { key: 'night', label: 'Night', light: '#1B2433', dark: '#070B12' },
]
const bubbles: { key: ChatBubble; label: string; color: string }[] = [
  { key: 'blue', label: 'Blue', color: '#007AFF' },
  { key: 'green', label: 'Green', color: '#1DA851' },
  { key: 'teal', label: 'Teal', color: '#00897B' },
  { key: 'purple', label: 'Purple', color: '#8E44EC' },
  { key: 'pink', label: 'Pink', color: '#E4407D' },
  { key: 'graphite', label: 'Graphite', color: '#4B5563' },
]
const sizes: { key: ChatText; label: string }[] = [
  { key: 'small', label: 'Small' },
  { key: 'medium', label: 'Medium' },
  { key: 'large', label: 'Large' },
]

export function AppearanceCard() {
  const a = useAppearance()
  const dark = useDarkMode()
  const ref = useRef<HTMLElement>(null)
  const { hash } = useLocation()
  useEffect(() => {
    if (hash === '#appearance') ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [hash])
  const changed = JSON.stringify(a) !== JSON.stringify(DEFAULT_APPEARANCE)

  return (
    <section ref={ref} id="appearance" className="scroll-mt-20" data-testid="appearance-card">
      <Card>
        <CardHeader
          title="Appearance"
          subtitle="Portal and chat theme. Changes apply straight away and are saved to your account, so they follow you to every device."
          action={changed ? (
            <button type="button" onClick={resetAppearance} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] font-medium text-ink-secondary hover:bg-canvas hover:text-ink" data-testid="appearance-reset">
              <RotateCcw className="size-3.5" /> Reset
            </button>
          ) : undefined}
        />
        <div className="grid gap-6 px-5 pb-5 lg:grid-cols-2">
          {/* ---- Portal theme ---- */}
          <div className="flex flex-col gap-4">
            <h3 className="eyebrow text-ink-muted">Portal theme</h3>
            <div role="radiogroup" aria-label="Portal theme" className="grid grid-cols-3 gap-2.5">
              {modes.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  role="radio"
                  aria-checked={a.mode === m.key}
                  onClick={() => setAppearance({ mode: m.key })}
                  className={cn('group flex flex-col gap-2 rounded-lg border p-2 text-left transition-colors', a.mode === m.key ? 'border-brand-500 ring-2 ring-brand-500/25' : 'border-line hover:border-line-strong')}
                  data-testid={`theme-${m.key}`}
                >
                  <PortalPreview mode={m.key} />
                  <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">{m.icon} {m.label}</span>
                </button>
              ))}
            </div>
            <div>
              <p className="mb-2 text-[12.5px] font-medium text-ink-secondary">Accent colour</p>
              <div role="radiogroup" aria-label="Accent colour" className="flex flex-wrap gap-2.5">
                {accents.map((c) => (
                  <Swatch key={c.key} label={c.label} color={c.color} on={a.accent === c.key} onClick={() => setAppearance({ accent: c.key })} testId={`accent-${c.key}`} />
                ))}
              </div>
            </div>
          </div>

          {/* ---- Chat theme ---- */}
          <div className="flex flex-col gap-4">
            <h3 className="eyebrow text-ink-muted">Chat theme</h3>
            <ChatPreview wallpaper={a.wallpaper} dark={dark} bubble={bubbles.find((b) => b.key === a.bubble)!.color} text={a.text} />
            <div>
              <p className="mb-2 text-[12.5px] font-medium text-ink-secondary">Wallpaper</p>
              <div role="radiogroup" aria-label="Chat wallpaper" className="grid grid-cols-7 gap-1.5 sm:gap-2">
                {walls.map((w) => (
                  <button
                    key={w.key}
                    type="button"
                    role="radio"
                    aria-checked={a.wallpaper === w.key}
                    aria-label={w.label}
                    title={w.label}
                    onClick={() => setAppearance({ wallpaper: w.key })}
                    className={cn('relative flex h-12 min-w-0 items-center justify-center overflow-hidden rounded-md border transition-shadow', a.wallpaper === w.key ? 'border-brand-500 ring-2 ring-brand-500/30' : 'border-line hover:border-line-strong')}
                    style={{ background: dark ? w.dark : w.light }}
                    data-testid={`wall-${w.key}`}
                  >
                    {w.key === 'doodle' && <span className="oic-doodle-swatch absolute inset-0" style={{ backgroundImage: doodle(dark) }} />}
                    {a.wallpaper === w.key && <Check className={cn('relative size-4', w.key === 'night' || dark ? 'text-white' : 'text-ink')} />}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-2 text-[12.5px] font-medium text-ink-secondary">My message colour</p>
              <div role="radiogroup" aria-label="My message colour" className="flex flex-wrap gap-2.5">
                {bubbles.map((c) => (
                  <Swatch key={c.key} label={c.label} color={c.color} on={a.bubble === c.key} onClick={() => setAppearance({ bubble: c.key })} testId={`bubble-${c.key}`} />
                ))}
              </div>
            </div>
            <div>
              <p className="mb-2 text-[12.5px] font-medium text-ink-secondary">Message text size</p>
              <div role="radiogroup" aria-label="Message text size" className="inline-grid grid-cols-3 gap-1 rounded-lg bg-canvas p-1">
                {sizes.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    role="radio"
                    aria-checked={a.text === s.key}
                    onClick={() => setAppearance({ text: s.key })}
                    className={cn('h-8 rounded-md px-3.5 text-[13px] font-medium transition-colors', a.text === s.key ? 'bg-surface text-ink shadow-card' : 'text-ink-secondary hover:text-ink')}
                    data-testid={`text-${s.key}`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Card>
    </section>
  )
}

function Swatch({ label, color, on, onClick, testId }: { label: string; color: string; on: boolean; onClick: () => void; testId: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn('flex size-8 items-center justify-center rounded-full ring-offset-2 ring-offset-surface transition-shadow', on ? 'ring-2' : 'hover:ring-2 hover:ring-line-strong')}
      style={{ background: color, ...(on ? { ['--tw-ring-color' as string]: color } : {}) }}
      data-testid={testId}
    >
      {on && <Check className="size-4 text-white" strokeWidth={3} />}
    </button>
  )
}

/** A small drawing of the portal in light, dark or half-and-half (match device). */
function PortalPreview({ mode }: { mode: PortalMode }) {
  const pane = (dark: boolean) => (
    <div className={cn('flex h-full flex-1 overflow-hidden', dark ? 'bg-[#0F1722]' : 'bg-[#F4F7FB]')}>
      <div className="w-3 bg-[#0B1E31]" />
      <div className="flex flex-1 flex-col gap-1 p-1.5">
        <div className={cn('h-1.5 w-2/3 rounded-full', dark ? 'bg-[#36465C]' : 'bg-[#CBD5E1]')} />
        <div className={cn('flex-1 rounded-sm', dark ? 'bg-[#172130]' : 'bg-[#FFFFFF]')}>
          <div className="m-1 h-1.5 w-1/2 rounded-full bg-brand-500" />
        </div>
      </div>
    </div>
  )
  return (
    <div className="flex h-14 w-full overflow-hidden rounded-md ring-1 ring-black/10">
      {mode === 'system' ? (
        <>
          {pane(false)}
          {pane(true)}
        </>
      ) : (
        pane(mode === 'dark')
      )}
    </div>
  )
}

function doodle(dark: boolean) {
  const stroke = dark ? '%23fff' : '%23000'
  return `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='60' height='60' viewBox='0 0 60 60' fill='none' stroke='${stroke}' stroke-opacity='.12' stroke-width='1.4' stroke-linecap='round'%3E%3Cpath d='M8 10h16a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-9l-4 4v-4H8a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3z'/%3E%3Ccircle cx='44' cy='14' r='6'/%3E%3Cpath d='M30 38l2 4 4 .5-3 3 1 4-4-2-4 2 1-4-3-3 4-.5z'/%3E%3Cpath d='M52 46a4 4 0 0 0-7-3 4 4 0 0 0-7 3c0 4 7 8 7 8s7-4 7-8z'/%3E%3C/svg%3E")`
}

/** A live sample of the chat with the chosen wallpaper, bubble colour and text size. */
function ChatPreview({ wallpaper, dark, bubble, text }: { wallpaper: ChatWallpaper; dark: boolean; bubble: string; text: ChatText }) {
  const w = walls.find((x) => x.key === wallpaper)!
  const night = wallpaper === 'night'
  const incoming = dark ? '#202C33' : night ? '#2A3546' : wallpaper === 'plain' ? '#E9E9EB' : '#FFFFFF'
  const inkIn = dark || night ? '#E9EDEF' : '#000'
  const meta = dark || night ? 'rgb(233 237 239 / 0.6)' : 'rgb(60 60 67 / 0.6)'
  const outBg = dark && bubble === '#1DA851' ? '#005C4B' : bubble
  const size = text === 'small' ? 'text-[13px] leading-[17px]' : text === 'large' ? 'text-[16.5px] leading-[22px]' : 'text-[14.5px] leading-[19px]'
  return (
    <div className="relative overflow-hidden rounded-lg ring-1 ring-line" style={{ background: dark ? w.dark : w.light }} data-testid="chat-preview">
      {wallpaper === 'doodle' && <span className="absolute inset-0" style={{ backgroundImage: doodle(dark), backgroundSize: '60px 60px' }} />}
      <div className="relative flex flex-col gap-1.5 p-3" style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" }}>
        <span className="mx-auto mb-0.5 rounded-full px-2 py-px text-[10.5px] font-medium" style={{ background: dark ? 'rgb(32 44 51 / 0.94)' : 'rgb(255 255 255 / 0.9)', color: meta }}>Today</span>
        <div className={cn('max-w-[78%] self-start rounded-[16px] rounded-bl-[5px] px-3 py-1.5', size)} style={{ background: incoming, color: inkIn }}>
          Hi! Are we still on for the 3 pm review?
          <span className="ml-2 text-[10.5px]" style={{ color: meta }}>2:41 pm</span>
        </div>
        <div className={cn('max-w-[78%] self-end rounded-[16px] rounded-br-[5px] px-3 py-1.5 text-white', size)} style={{ background: outBg }}>
          Yes, see you there 👍
          <span className="ml-2 text-[10.5px] text-white/75">2:42 pm ✓✓</span>
        </div>
      </div>
    </div>
  )
}
