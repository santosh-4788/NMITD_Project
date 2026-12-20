// 25 Nov 2026: no daily 23:30 sign-out; a session ends after 10 days without activity (checked by the server).
// Chrome on a computer, an iPhone-size phone and the Safari engine: activity is reported on use, the deadline moves,
// 10 days without use sends the person to the sign-in page with the reason (on opening the portal and while a page is open),
// two tabs share one session, and signing in again works. Isolated environment only (LocalDB *_Room, API 7191, Vite 5175).
// Run:  cd "E:\Beeinsured.com\MeetIQ\tests\e2e"; node room\session-inactivity.mjs
setTimeout(() => { console.log('WATCHDOG: still running after 12 min'); process.exit(2) }, 12 * 60_000).unref()
import fs from 'node:fs'
import path from 'node:path'
import { chromium, devices, webkit } from 'playwright-core'
import { EMP, PASSWORD, RESULTS, SHOTS, WEB, exec, log, scalar, sleep } from './harness.mjs'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PROFILES = {
  'windows-chrome': { engine: 'chromium', ctx: { viewport: { width: 1366, height: 768 } } },
  'iphone-size': { engine: 'chromium', ctx: devices['iPhone 14'] },
  'safari-mac': { engine: 'webkit', ctx: { viewport: { width: 1440, height: 900 } } },
}
const NOTICE = 'Your session has expired due to 10 days of inactivity. Please log in again.'
const results = []
const expect = (c, m) => { if (!c) throw new Error(m) }
const deadline = () => scalar(`SELECT CONVERT(varchar(30), MAX(s.ExpiresUtc), 126) AS v FROM auth.UserSessions s JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = '${EMP.email}' AND s.RevokedUtc IS NULL`)
const daysLeft = () => (Date.parse(deadline() + 'Z') - Date.now()) / 86_400_000
const ageSessions = (expiresSql) => exec(`UPDATE s SET ExpiresUtc = ${expiresSql}, LastActivityUtc = DATEADD(DAY, -9, SYSUTCDATETIME()), LastSeenUtc = DATEADD(MINUTE, -5, SYSUTCDATETIME()) FROM auth.UserSessions s JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = '${EMP.email}' AND s.RevokedUtc IS NULL`)

async function scenario(profile, id, title, fn) {
  log(`▶ [${profile}] ${id} ${title}`)
  try {
    const actual = await fn()
    results.push({ profile, id, title, result: 'PASS', actual: actual ?? 'as expected' })
    log(`  PASS ${actual ?? ''}`)
  } catch (e) {
    results.push({ profile, id, title, result: 'FAIL', actual: String(e?.message ?? e).slice(0, 500) })
    log(`  FAIL ${e?.message ?? e}`)
  }
}
async function login(page) {
  await page.goto('/login')
  await page.getByLabel('Official Email / Employee ID').fill(EMP.email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.waitForURL(/dashboard/, { timeout: 30_000 })
}

for (const [name, P] of Object.entries(PROFILES)) {
  const b = P.engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ executablePath: CHROME, headless: true })
  const ctx = await b.newContext({ ...P.ctx, baseURL: WEB, locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  const activityCalls = []
  page.on('request', (r) => { if (r.url().includes('/auth/activity') && r.method() === 'POST') activityCalls.push(Date.now()) })
  // Start clean: end this person's older test sessions, so only the fresh sign-in is aged below.
  exec(`UPDATE s SET RevokedUtc = SYSUTCDATETIME(), RevokedReason = 'TEST_RESET' FROM auth.UserSessions s JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = '${EMP.email}' AND s.RevokedUtc IS NULL`)
  try {
    await scenario(name, 'I1', 'Sign-in starts a 10-day window; no 23:30 sign-out', async () => {
      await login(page)
      const left = daysLeft()
      expect(left > 9.9 && left < 10.1, `deadline ${left.toFixed(2)} days ahead`)
      const info = await page.evaluate(async () => (await fetch('/api/v1/auth/session', { credentials: 'same-origin' })).json())
      expect(info.dailyLogoutUtc === null, `daily logout still set: ${info.dailyLogoutUtc}`)
      const cookie = (await ctx.cookies()).find((c) => c.name === 'oic_session')
      expect(cookie && cookie.expires * 1000 - Date.now() > 300 * 86_400_000, 'sign-in cookie is not long-lived')
      return `deadline in ${left.toFixed(2)} days; cookie until ${new Date(cookie.expires * 1000).toISOString().slice(0, 10)}`
    })

    await scenario(name, 'I2', 'Using the portal (click, page change) moves the deadline back to 10 days', async () => {
      ageSessions('DATEADD(DAY, 1, SYSUTCDATETIME())')
      expect(daysLeft() < 1.1, 'could not age the session')
      // The portal reports activity at most every 2 minutes: let it go quiet, then use it.
      await page.evaluate(() => localStorage.setItem('oic:last-activity', String(Date.now() - 10 * 60_000)))
      await page.reload(); await sleep(1500)
      const before = activityCalls.length
      await page.mouse.click(5, 300).catch(() => {})
      await page.goto('/settings'); await sleep(1500)
      const left = daysLeft()
      expect(left > 9.9, `deadline only ${left.toFixed(2)} days after using the portal`)
      return `${activityCalls.length - before + 1} activity report(s); deadline back to ${left.toFixed(2)} days`
    })

    await scenario(name, 'I3', 'Background requests alone do not extend it', async () => {
      ageSessions('DATEADD(DAY, 1, SYSUTCDATETIME())')
      await page.evaluate(async () => { for (const u of ['/api/v1/auth/me', '/api/v1/notifications?take=5', '/api/v1/auth/session']) await fetch(u, { credentials: 'same-origin' }) })
      const left = daysLeft()
      expect(left < 1.1, `background requests moved the deadline to ${left.toFixed(2)} days`)
      return `still ${left.toFixed(2)} days`
    })

    await scenario(name, 'I4', 'Two tabs share one session; 10 days unused ends it in both, with the reason on the sign-in page', async () => {
      const tab2 = await ctx.newPage()
      await tab2.goto('/chat'); await sleep(1500)
      expect(!/\/login/.test(tab2.url()), 'second tab not signed in')
      ageSessions('DATEADD(MINUTE, -1, SYSUTCDATETIME())')
      // Tab 1 is open: the next thing it asks the server ends the session there.
      await page.goto('/dashboard').catch(() => {})
      await page.waitForURL(/\/login\?expired=inactive/, { timeout: 15_000 })
      await page.getByTestId('login-inactive-notice').waitFor()
      const text = await page.getByTestId('login-inactive-notice').innerText()
      expect(text.includes(NOTICE), `notice: ${text}`)
      await page.screenshot({ path: path.join(SHOTS, `inactive-${name}-login.png`) })
      // Tab 2 (opening the portal again later): same.
      await tab2.reload()
      await tab2.waitForURL(/\/login\?expired=inactive/, { timeout: 15_000 })
      await tab2.getByTestId('login-inactive-notice').waitFor()
      await tab2.close()
      const reason = scalar(`SELECT TOP 1 s.RevokedReason AS v FROM auth.UserSessions s JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = '${EMP.email}' ORDER BY s.CreatedUtc DESC`)
      expect(reason === 'INACTIVITY', `session recorded as ${reason}`)
      await sleep(1000); expect(!(await ctx.cookies()).some((c) => c.name === 'oic_session' && c.value), 'sign-in cookie not removed')
      return 'both tabs on the sign-in page with the message; session ended (INACTIVITY), cookie removed'
    })

    await scenario(name, 'I5', 'Signing in again works and starts a new 10 days', async () => {
      await page.getByLabel('Official Email / Employee ID').fill(EMP.email)
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
      await page.getByRole('button', { name: 'Sign In' }).click()
      await page.waitForURL(/dashboard/, { timeout: 30_000 })
      const left = daysLeft()
      expect(left > 9.9, `new deadline ${left.toFixed(2)} days`)
      return `new deadline in ${left.toFixed(2)} days`
    })

    await scenario(name, 'I6', 'A normal sign-out still goes to the plain sign-in page (no inactivity message)', async () => {
      await page.evaluate(async () => {
        const x = document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN='))?.split('=')[1] ?? ''
        await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-XSRF-TOKEN': decodeURIComponent(x) } })
      })
      await page.goto('/login'); await sleep(800)
      expect((await page.getByTestId('login-inactive-notice').count()) === 0, 'inactivity message on a normal sign-in page')
      return 'no message'
    })
  } finally {
    await b.close()
  }
}

fs.writeFileSync(path.join(RESULTS, 'session-inactivity.json'), JSON.stringify(results, null, 2))
const pass = results.filter((r) => r.result === 'PASS').length
log(`${pass}/${results.length} passed`)
process.exit(pass === results.length ? 0 : 1)
