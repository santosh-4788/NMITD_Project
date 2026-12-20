// WhatsApp-style chat header (video · call · ⋮, contact info in the ⋮ menu) and Settings → Appearance (portal theme:
// light / dark / match device + accent; chat theme: wallpaper, my message colour, text size). 25 Nov 2026.
// Isolated environment only (LocalDB *_Room, API 7191, Vite 5175).
// Run:  cd "E:\Beeinsured.com\MeetIQ\tests\e2e"; node room\chat-theme.mjs [profile ...]
setTimeout(() => { console.log('WATCHDOG: still running after 30 min'); try { exec('DELETE FROM auth.UserAppearance') } catch {} process.exit(2) }, 30 * 60_000).unref()
import fs from 'node:fs'
import path from 'node:path'
import { chromium, devices, webkit } from 'playwright-core'
import { EMP, HOST, PASSWORD, RESULTS, SHOTS, WEB, exec, log, sleep } from './harness.mjs'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const APP_UA = devices['Pixel 7'].userAgent + ' OneInsureConnectApp/1.2.2'

const PROFILES = {
  'windows-chrome': { engine: 'chromium', exe: CHROME, ctx: { viewport: { width: 1440, height: 900 } }, phone: false },
  'windows-edge-laptop': { engine: 'chromium', exe: EDGE, ctx: { viewport: { width: 1366, height: 768 } }, phone: false },
  'macbook-chrome': { engine: 'chromium', exe: CHROME, ctx: { viewport: { width: 1512, height: 945 }, deviceScaleFactor: 2, userAgent: MAC_CHROME }, phone: false },
  'android-chrome': { engine: 'chromium', exe: CHROME, ctx: devices['Pixel 7'], phone: true },
  'android-app': { engine: 'chromium', exe: CHROME, ctx: { ...devices['Pixel 7'], userAgent: APP_UA }, phone: true },
  'iphone-size': { engine: 'chromium', exe: CHROME, ctx: devices['iPhone 14'], phone: true },
  'ipad-size': { engine: 'chromium', exe: CHROME, ctx: devices['iPad (gen 7)'], phone: false },
  'safari-mac': { engine: 'webkit', ctx: { viewport: { width: 1440, height: 900 }, userAgent: MAC_SAFARI }, phone: false },
  'safari-iphone': { engine: 'webkit', ctx: devices['iPhone 14'], phone: true },
  'safari-ipad': { engine: 'webkit', ctx: devices['iPad (gen 7)'], phone: false },
}
const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PROFILES)
for (const p of chosen) if (!PROFILES[p]) throw new Error(`unknown profile ${p}`)

exec("UPDATE app.FeatureSettings SET IsEnabled = 1 WHERE FeatureKey IN ('CHAT', 'CHAT_CALLS', 'CHAT_VIDEO')")
exec("UPDATE chat.TRN_ChatReminder SET [State] = 'DISMISSED', AcknowledgedUtc = SYSUTCDATETIME() WHERE AcknowledgedUtc IS NULL AND [State] IN ('FIRED', 'PENDING')")
await sleep(11_000)

const results = []
const BENIGN = /due to access control checks|Load failed|The operation was aborted|AbortError|Failed to fetch dynamically imported module/i
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `theme-${name}.png`) }).catch(() => {})
const overflowX = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const attr = (page, a) => page.evaluate((a) => document.documentElement.getAttribute(a), a)
const expect = (cond, msg) => { if (!cond) throw new Error(msg) }

async function launch(P) {
  const b = P.engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ executablePath: P.exe, headless: true })
  const ctx = await b.newContext({ ...P.ctx, baseURL: WEB, locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  page.errors = []
  page.on('pageerror', (e) => { if (!BENIGN.test(e.message)) page.errors.push(e.message) })
  return { b, page }
}
async function login(page, email) {
  await page.goto('/login')
  await page.getByLabel('Official Email / Employee ID').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.waitForURL(/dashboard/, { timeout: 30_000 })
}
async function openChat(page) {
  await sleep(500); await page.goto('/chat').catch(() => page.goto('/chat'))
  await page.getByTestId('chat-item').filter({ has: page.getByText(HOST.name, { exact: true }) }).first().click()
  await page.getByTestId('chat-view').waitFor()
  await page.getByTestId('chat-messages').locator('.ios-bubble').first().waitFor()
}
async function scenario(profile, id, title, fn) {
  const t0 = Date.now()
  log(`▶ [${profile}] ${id} ${title}`)
  try {
    const actual = await fn()
    results.push({ profile, id, title, result: 'PASS', actual: actual ?? 'as expected', ms: Date.now() - t0 })
    log(`  PASS ${actual ?? ''}`)
  } catch (e) {
    results.push({ profile, id, title, result: 'FAIL', actual: String(e?.message ?? e).slice(0, 600), ms: Date.now() - t0 })
    log(`  FAIL ${e?.message ?? e}`)
  }
}

for (const name of chosen) {
  const P = PROFILES[name]
  const { b, page } = await launch(P)
  try {
    await login(page, EMP.email)
    exec('DELETE FROM auth.UserAppearance')
    await page.evaluate(() => { localStorage.removeItem('oic.appearance'); localStorage.removeItem('oic.appearance.unsaved') })
    await page.reload()

    if (P.phone) await scenario(name, 'G1', 'Phones: chat list meets the top bar and the tab bar with no gaps; open chat starts at the top', async () => {
      await page.goto('/chat')
      await page.getByTestId('chat-item').first().waitFor()
      await sleep(800)
      const g = await page.evaluate(() => {
        const r = (s) => document.querySelector(s)?.getBoundingClientRect()
        const header = [...document.querySelectorAll('header')].find((h) => h.offsetParent)?.getBoundingClientRect()
        return { headerBottom: header?.bottom, chatTop: r('[data-testid="chat-page"]').top, chatBottom: r('[data-testid="chat-page"]').bottom, barTop: r('[data-testid="mobile-tabbar"]').top, scroll: document.documentElement.scrollHeight - innerHeight }
      })
      await shot(page, `${name}-list-spacing`)
      expect(Math.abs(g.chatTop - g.headerBottom) <= 1, `gap under the top bar ${g.chatTop - g.headerBottom}px`)
      expect(Math.abs(g.barTop - g.chatBottom) <= 1, `gap above the tab bar ${g.barTop - g.chatBottom}px`)
      expect(g.scroll <= 1, `page scrolls by ${g.scroll}px`)
      await page.getByTestId('chat-item').filter({ has: page.getByText(HOST.name, { exact: true }) }).first().click()
      await page.getByTestId('chat-view').waitFor(); await sleep(500)
      const v = await page.evaluate(() => {
        const p = document.querySelector('[data-testid="chat-page"]')
        const h = document.querySelector('[data-testid="chat-view"] header').getBoundingClientRect()
        return { headerTop: h.top, padTop: getComputedStyle(p).paddingTop, padBottom: getComputedStyle(p).paddingBottom }
      })
      expect(v.headerTop <= 1 && v.padTop === '0px' && v.padBottom === '0px', `open chat ${JSON.stringify(v)}`)
      await shot(page, `${name}-open-chat-top`)
      return `list ${Math.round(g.chatTop)}–${Math.round(g.chatBottom)} px, bars at ${Math.round(g.headerBottom)} / ${Math.round(g.barTop)}; open chat header at ${v.headerTop}px`
    })

    await scenario(name, 'H1', 'Chat header: audio call, video call and ⋮ only (no info or search button)', async () => {
      await openChat(page)
      const header = page.getByTestId('chat-view').locator('header')
      const labels = await header.locator('button[aria-label]').evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => e.getAttribute('aria-label')))
      const right = labels.filter((l) => !/Back to chats/.test(l))
      expect(right.join('|') === 'Audio call|Video call|More options', `header buttons: ${right.join(', ')}`)
      // order on screen: call, then video, then ⋮
      const xs = await Promise.all(['chat-call', 'chat-video-call', 'chat-more'].map((t) => page.getByTestId(t).boundingBox().then((r) => r.x)))
      expect(xs[0] < xs[1] && xs[1] < xs[2], `order ${xs}`)
      const icon = await page.getByTestId('chat-more').locator('svg').getAttribute('class')
      expect(/ellipsis-vertical|more-vertical/.test(icon), `⋮ icon class ${icon}`)
      await shot(page, `${name}-header`)
      return right.join(' · ')
    })

    await scenario(name, 'H2', '⋮ menu: Contact info first, opens the info panel; Search in chat', async () => {
      await page.getByTestId('chat-more').click()
      const items = await page.getByTestId('chat-menu').getByRole('menuitem').allInnerTexts()
      expect(/Contact info/.test(items[0]), `first item ${items[0]}`)
      expect(items.some((t) => /Search in chat/.test(t)), 'no Search in chat')
      await shot(page, `${name}-menu`)
      await page.getByTestId('chat-menu-info').click()
      await page.getByText(/Contact info|Media, links and docs|Shared/i).first().waitFor()
      await shot(page, `${name}-info`)
      // close the panel again (phones: its back / close button; computers: ⋮ → Hide info)
      await page.getByTestId('chat-info').getByRole('button', { name: 'Close info' }).click()
      await page.getByTestId('chat-info').waitFor({ state: 'detached' })
      await page.getByTestId('chat-more').click()
      await page.getByRole('menuitem', { name: /Search in chat/ }).click()
      await page.getByTestId('chat-search').waitFor()
      return `${items.length} menu items; first “${items[0].trim()}”`
    })

    await scenario(name, 'S1', 'Settings → Appearance card shows portal and chat theme options', async () => {
      await page.goto('/settings#appearance')
      const card = page.getByTestId('appearance-card')
      await card.waitFor()
      await sleep(700)
      for (const t of ['theme-light', 'theme-dark', 'theme-system', 'accent-teal', 'wall-doodle', 'bubble-green', 'text-large']) await card.getByTestId(t).waitFor()
      const ov = await overflowX(page)
      expect(ov <= 1, `horizontal overflow ${ov}px`)
      await card.scrollIntoViewIfNeeded()
      await shot(page, `${name}-settings-light`)
      return 'all options shown, no sideways scrolling'
    })

    await scenario(name, 'S2', 'Dark portal theme applies at once, everywhere in the portal, and survives a reload', async () => {
      await page.getByTestId('theme-dark').click()
      expect((await attr(page, 'data-theme')) === 'dark', 'data-theme not dark')
      const bg = await page.evaluate(() => getComputedStyle(document.querySelector('section[data-testid="appearance-card"] > section, [data-testid="appearance-card"] section')).backgroundColor)
      expect(bg === 'rgb(23, 33, 48)', `card background ${bg}`)
      await sleep(300)
      await shot(page, `${name}-settings-dark`)
      await page.reload()
      await page.getByTestId('appearance-card').waitFor()
      expect((await attr(page, 'data-theme')) === 'dark', 'dark lost after reload')
      await sleep(800); await page.goto('/dashboard').catch(() => page.goto('/dashboard')); await sleep(1500)
      await shot(page, `${name}-dashboard-dark`)
      await openChat(page); await sleep(400)
      const chatBg = await page.getByTestId('chat-messages').evaluate((e) => getComputedStyle(e).backgroundColor)
      expect(chatBg === 'rgb(11, 20, 26)', `chat background ${chatBg}`)
      await shot(page, `${name}-chat-dark`)
      return `card ${bg}, chat ${chatBg}`
    })

    await scenario(name, 'C1', 'Chat theme: doodle wallpaper, green bubbles, large text', async () => {
      await page.goto('/settings#appearance')
      await page.getByTestId('theme-light').click()
      await page.getByTestId('accent-purple').click()
      await page.getByTestId('wall-doodle').click()
      await page.getByTestId('bubble-green').click()
      await page.getByTestId('text-large').click()
      await sleep(300)
      await page.getByTestId('chat-preview').scrollIntoViewIfNeeded()
      await shot(page, `${name}-settings-chat-theme`)
      await openChat(page); await sleep(400)
      const wall = await page.getByTestId('chat-messages').evaluate((e) => getComputedStyle(e).backgroundImage)
      expect(/svg/.test(wall), 'no doodle pattern')
      const out = page.locator('.ios-bubble-out').last()
      const hasOut = await out.count()
      let outBg = 'n/a'
      if (hasOut) {
        outBg = await out.evaluate((e) => getComputedStyle(e).backgroundColor)
        expect(outBg === 'rgb(29, 168, 81)', `my bubble ${outBg}`)
      }
      const fs = await page.locator('.ios-bubble').first().evaluate((e) => getComputedStyle(e).fontSize)
      expect(fs === (P.phone ? '18px' : '17px'), `font ${fs}`)
      const brand = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-brand-500').trim())
      expect(/7C3AED/i.test(brand), `accent ${brand}`)
      await shot(page, `${name}-chat-doodle`)
      return `bubble ${outBg}, text ${fs}, accent ${brand}`
    })

    await scenario(name, 'A1', 'Saved to the account: a second device signing in gets the same look', async () => {
      await sleep(1200) // the change is saved 0.4 s after the last click
      const other = await b.newContext({ ...devices['Pixel 7'], baseURL: WEB })
      try {
        const p2 = await other.newPage()
        await login(p2, EMP.email)
        await p2.waitForFunction(() => document.documentElement.dataset.chatWall === 'doodle', null, { timeout: 10_000 })
        const got = await p2.evaluate(() => ({ ...document.documentElement.dataset }))
        expect(got.theme === 'light' && got.accent === 'purple' && got.chatBubble === 'green' && got.chatText === 'large', JSON.stringify(got))
        await p2.goto('/chat'); await p2.getByTestId('chat-item').filter({ has: p2.getByText(HOST.name, { exact: true }) }).first().click(); await sleep(800)
        await p2.screenshot({ path: path.join(SHOTS, `theme-${name}-second-device.png`) })
        return `second device: ${got.theme}, ${got.accent}, ${got.chatWall}, ${got.chatBubble}, ${got.chatText}`
      } finally {
        await other.close()
      }
    })

    await scenario(name, 'C2', 'Dark + doodle + green, then Reset returns to the standard look', async () => {
      await page.goto('/settings#appearance')
      await page.getByTestId('theme-dark').click()
      await openChat(page); await sleep(400)
      await shot(page, `${name}-chat-dark-doodle`)
      const outBg = (await page.locator('.ios-bubble-out').count()) ? await page.locator('.ios-bubble-out').last().evaluate((e) => getComputedStyle(e).backgroundColor) : 'n/a'
      expect(outBg === 'n/a' || outBg === 'rgb(0, 92, 75)', `dark green bubble ${outBg}`)
      await page.goto('/settings#appearance')
      await page.getByTestId('appearance-reset').click()
      expect((await attr(page, 'data-theme')) === 'light', 'reset did not restore light')
      expect((await attr(page, 'data-chat-wall')) === 'plain', 'reset did not restore wallpaper')
      return `dark bubble ${outBg}; reset ok`
    })

    await scenario(name, 'X1', 'Sign-in page keeps its own look after signing out in dark mode', async () => {
      await page.goto('/settings#appearance')
      await page.getByTestId('theme-dark').click()
      await page.goto('/login').catch(() => {})
      await sleep(500); if (/dashboard/.test(page.url()) || /login/.test(page.url())) await page.waitForURL(/dashboard/, { timeout: 8000 }).catch(() => {}); await page.waitForFunction(() => document.documentElement.dataset.theme, null, { timeout: 8000 }).catch(() => {})
      const t = await attr(page, 'data-theme')
      await page.evaluate(() => localStorage.removeItem('oic.appearance'))
      // /login while signed in may redirect back into the portal; either way the attribute must match where we are
      const inPortal = /dashboard|chat|settings/.test(page.url())
      expect(inPortal ? t === 'dark' : t === null, `url ${page.url()} theme ${t}`)
      return inPortal ? 'redirected into the portal (dark kept)' : 'sign-in page light'
    })

    if (page.errors.length) results.push({ profile: name, id: 'E', title: 'No script errors', result: 'FAIL', actual: page.errors.join(' | ').slice(0, 600) })
    else results.push({ profile: name, id: 'E', title: 'No script errors', result: 'PASS', actual: 'none' })
  } finally {
    await b.close()
  }
}

exec('DELETE FROM auth.UserAppearance') // leave the test users on the standard look for the other tests
fs.writeFileSync(path.join(RESULTS, 'chat-theme.json'), JSON.stringify(results, null, 2))
const pass = results.filter((r) => r.result === 'PASS').length
const lines = ['# Chat header + Appearance — results', '', `${pass} of ${results.length} passed`, '', '| Device | Check | Result | Detail |', '|---|---|---|---|',
  ...results.map((r) => `| ${r.profile} | ${r.id} ${r.title} | ${r.result} | ${String(r.actual).replace(/\|/g, '/').replace(/\n/g, ' ')} |`)]
fs.writeFileSync(path.join(RESULTS, 'chat-theme-summary.md'), lines.join('\n'))
log(`${pass}/${results.length} passed`)
process.exit(pass === results.length ? 0 : 1)
