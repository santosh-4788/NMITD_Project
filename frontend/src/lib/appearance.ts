import { useEffect, useSyncExternalStore } from 'react'
import { appearanceApi } from '../api/account'

/* Portal and chat appearance (25 Nov 2026), chosen in Settings → Appearance.
   Saved to the person's account (PUT /account/appearance, table auth.UserAppearance) so it follows them to every device,
   with a copy in this browser (localStorage) so the page opens in the right look straight away. Nothing goes to any outside service.
   Applied as data-* attributes on <html> while the signed-in portal (AppLayout) is on screen; styles/appearance.css
   maps them to colours. Sign-in pages and the meeting room keep their own look. */

export type PortalMode = 'light' | 'dark' | 'system'
export type Accent = 'blue' | 'teal' | 'purple' | 'green' | 'rose' | 'orange'
export type ChatWallpaper = 'plain' | 'doodle' | 'sky' | 'mint' | 'sand' | 'lavender' | 'night'
export type ChatBubble = 'blue' | 'green' | 'teal' | 'purple' | 'pink' | 'graphite'
export type ChatText = 'small' | 'medium' | 'large'

export interface Appearance {
  mode: PortalMode
  accent: Accent
  wallpaper: ChatWallpaper
  bubble: ChatBubble
  text: ChatText
}

export const DEFAULT_APPEARANCE: Appearance = { mode: 'light', accent: 'blue', wallpaper: 'plain', bubble: 'blue', text: 'medium' }

const KEY = 'oic.appearance'
const allowed: { [K in keyof Appearance]: readonly Appearance[K][] } = {
  mode: ['light', 'dark', 'system'],
  accent: ['blue', 'teal', 'purple', 'green', 'rose', 'orange'],
  wallpaper: ['plain', 'doodle', 'sky', 'mint', 'sand', 'lavender', 'night'],
  bubble: ['blue', 'green', 'teal', 'purple', 'pink', 'graphite'],
  text: ['small', 'medium', 'large'],
}

function clean(raw: Partial<Record<keyof Appearance, string>> | null | undefined): Appearance {
  const out = { ...DEFAULT_APPEARANCE }
  for (const k of Object.keys(allowed) as (keyof Appearance)[]) {
    const v = raw?.[k]
    if (v && (allowed[k] as readonly string[]).includes(v)) (out as Record<string, string>)[k] = v
  }
  return out
}

function read(): Appearance {
  try {
    return clean(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
  } catch {
    return { ...DEFAULT_APPEARANCE }
  }
}
let current = read()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

function keep(next: Appearance) {
  current = next
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    /* private mode / storage blocked: the account copy still brings it back */
  }
  emit()
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
let saving = false
let changes = 0 // bumped on every local change; an account read that started before a change is ignored
// Set until the account has the latest choice, so a change made just before leaving the page is sent on the next visit.
const DIRTY = 'oic.appearance.unsaved'
const mark = (on: boolean) => {
  try {
    if (on) localStorage.setItem(DIRTY, '1')
    else localStorage.removeItem(DIRTY)
  } catch {
    /* storage blocked */
  }
}
const isDirty = () => {
  try {
    return localStorage.getItem(DIRTY) === '1'
  } catch {
    return false
  }
}
function saveNow() {
  saving = true
  return appearanceApi.save(current).then(() => mark(false), () => { /* offline: sent again on the next visit */ }).finally(() => { saving = false })
}
/** Changes the look at once and saves it to the account (a quick run of clicks is sent as one save). */
export function setAppearance(patch: Partial<Appearance>) {
  keep({ ...current, ...patch })
  changes++
  mark(true)
  saving = true
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void saveNow(), 300)
}

/** Takes the look saved to the account (on sign-in, and when the portal comes back to the front). */
export async function loadAppearanceFromAccount() {
  if (saving) return
  if (isDirty()) {
    await saveNow() // this browser has a newer choice than the account
    return
  }
  const before = changes
  try {
    const saved = await appearanceApi.get()
    if (saving || changes !== before || isDirty()) return
    const next = clean(saved as Partial<Record<keyof Appearance, string>> | undefined) // never changed it: the standard look
    if (JSON.stringify(next) !== JSON.stringify(current)) keep(next)
  } catch {
    /* offline or signed out: keep this browser's copy */
  }
}

export function resetAppearance() {
  setAppearance({ ...DEFAULT_APPEARANCE })
}

// Another tab changed it: follow.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      current = read()
      emit()
    }
  })
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, () => current, () => current)
}

const darkQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null)

function subscribeSystem(l: () => void) {
  const q = darkQuery()
  q?.addEventListener?.('change', l)
  return () => q?.removeEventListener?.('change', l)
}

/** True when the portal is showing its dark look (dark, or "match device" on a device set to dark). */
export function useDarkMode(): boolean {
  const a = useAppearance()
  const systemDark = useSyncExternalStore(subscribeSystem, () => !!darkQuery()?.matches, () => false)
  return a.mode === 'dark' || (a.mode === 'system' && systemDark)
}

/** Puts the chosen look on <html> while the calling component (the signed-in app shell) is mounted. */
export function useApplyAppearance() {
  const a = useAppearance()
  const dark = useDarkMode()
  useEffect(() => {
    const el = document.documentElement
    el.dataset.theme = dark ? 'dark' : 'light'
    el.dataset.accent = a.accent
    el.dataset.chatWall = a.wallpaper
    el.dataset.chatBubble = a.bubble
    el.dataset.chatText = a.text
    const meta = document.querySelector('meta[name="theme-color"]')
    const before = meta?.getAttribute('content') ?? null
    if (meta && dark) meta.setAttribute('content', '#0F1722')
    return () => {
      delete el.dataset.theme
      delete el.dataset.accent
      delete el.dataset.chatWall
      delete el.dataset.chatBubble
      delete el.dataset.chatText
      if (meta && before !== null) meta.setAttribute('content', before)
    }
  }, [dark, a.accent, a.wallpaper, a.bubble, a.text])
  // The account's copy wins: on opening the portal, and when it comes back to the front (changed on another device).
  useEffect(() => {
    void loadAppearanceFromAccount()
    let last = Date.now()
    const onShow = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 30_000) return
      last = Date.now()
      void loadAppearanceFromAccount()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [])
}
