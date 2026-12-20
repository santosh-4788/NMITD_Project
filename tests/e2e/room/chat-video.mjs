// Video calls in Chat (V035, switch CHAT_VIDEO, 24 Nov 2026). Hema (Edge on a computer, fake camera) calls Esha, who uses the
// device under test. Real media on every Chromium profile (Chrome / Edge / Android / app / phone-size screens with a fake
// camera); WebKit (Safari engine: Mac, iPhone, iPhone SE, iPad) for the ringing screen, the buttons and layout.
// Also: audio call → camera turned on mid-call, a 3-person group video call (added during the call), the call history and the
// switch turned off (no video button, the API refuses). Isolated environment only (LocalDB *_Room, API 7191, Vite 5175, LiveKit 7890).
// Run:  cd "E:\Beeinsured.com\MeetIQ\tests\e2e"; node room\chat-video.mjs [profile ...]
setTimeout(() => { console.log('WATCHDOG: still running after 20 min'); process.exit(2) }, 20 * 60_000).unref()
import fs from 'node:fs'
import path from 'node:path'
import { chromium, devices, webkit } from 'playwright-core'
import { Api, EMP, HOST, PASSWORD, RESULTS, SHOTS, WEB, check, exec, log, newPage, sleep, until } from './harness.mjs'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const CAM = path.join(RESULTS, 'fake-camera.y4m')
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const APP_UA = devices['Pixel 7'].userAgent + ' OneInsureConnectApp/1.2.2'
const THIRD = { email: 'tst.e1@room.oneinsure.test', name: 'Test Emp One' }

const PROFILES = {
  'windows-chrome': { engine: 'chromium', exe: CHROME, ctx: { viewport: { width: 1440, height: 900 } }, phone: false },
  'windows-edge-laptop': { engine: 'chromium', exe: EDGE, ctx: { viewport: { width: 1366, height: 768 } }, phone: false },
  'macbook-chrome': { engine: 'chromium', exe: CHROME, ctx: { viewport: { width: 1512, height: 945 }, deviceScaleFactor: 2, userAgent: MAC_CHROME }, phone: false },
  'android-chrome': { engine: 'chromium', exe: CHROME, ctx: devices['Pixel 7'], phone: true },
  'android-small': { engine: 'chromium', exe: CHROME, ctx: devices['Galaxy S8'], phone: true },
  'android-app': { engine: 'chromium', exe: CHROME, ctx: { ...devices['Pixel 7'], userAgent: APP_UA }, phone: true },
  'iphone-size': { engine: 'chromium', exe: CHROME, ctx: devices['iPhone 14'], phone: true },
  'ipad-size': { engine: 'chromium', exe: CHROME, ctx: devices['iPad (gen 7)'], phone: false },
  'safari-mac': { engine: 'webkit', ctx: { viewport: { width: 1440, height: 900 }, userAgent: MAC_SAFARI }, phone: false },
  'safari-iphone': { engine: 'webkit', ctx: devices['iPhone 14'], phone: true },
  'safari-iphone-se': { engine: 'webkit', ctx: devices['iPhone SE'], phone: true },
  'safari-ipad': { engine: 'webkit', ctx: devices['iPad (gen 7)'], phone: false },
}
const EXTRA = ['upgrade', 'group', 'history', 'switch-off']
const chosen = process.argv.slice(2).length ? process.argv.slice(2) : [...Object.keys(PROFILES), ...EXTRA]
for (const p of chosen) if (!PROFILES[p] && !EXTRA.includes(p)) throw new Error(`unknown profile ${p}`)

exec("UPDATE app.FeatureSettings SET IsEnabled = 1 WHERE FeatureKey IN ('CHAT', 'CHAT_CALLS', 'CHAT_VIDEO')")
exec("UPDATE chat.TRN_ChatCall SET [Status] = 'ENDED', EndedUtc = SYSUTCDATETIME() WHERE [Status] IN ('RINGING', 'ACTIVE')")
// Reminders left over from earlier test runs would pop up over the chat header.
exec("UPDATE chat.TRN_ChatReminder SET [State] = 'DISMISSED', AcknowledgedUtc = SYSUTCDATETIME() WHERE AcknowledgedUtc IS NULL AND [State] IN ('FIRED', 'PENDING')")
await sleep(11_000) // the API caches switches for 10 s

const results = []
const browsers = []
const BENIGN = /due to access control checks|Load failed|The operation was aborted|AbortError|Failed to fetch dynamically imported module|could not establish pc connection/i
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `vid-${name}.png`) }).catch(() => {})
const overflowX = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

async function launch(P) {
  const b = P.engine === 'webkit'
    ? await webkit.launch({ headless: true })
    : await chromium.launch({ executablePath: P.exe, headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${CAM}`, '--autoplay-policy=no-user-gesture-required'] })
  browsers.push(b)
  const ctx = await b.newContext({ ...P.ctx, baseURL: WEB, locale: 'en-IN', timezoneId: 'Asia/Kolkata', ...(P.engine === 'chromium' ? { permissions: ['camera', 'microphone'] } : {}) })
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  page.errors = []
  page.on('pageerror', (e) => { if (!BENIGN.test(e.message)) page.errors.push(e.message) })
  return page
}
async function login(page, email) {
  await page.goto('/login')
  await page.getByLabel('Official Email / Employee ID').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.waitForURL(/dashboard/, { timeout: 30_000 })
}
async function scenario(profile, id, title, fn) {
  const t0 = Date.now()
  log(`▶ [${profile}] ${id} ${title}`)
  try {
    const actual = await fn()
    results.push({ profile, id, title, result: 'PASS', actual: actual ?? 'as expected', ms: Date.now() - t0 })
    log(`  PASS ${actual ?? ''}`)
  } catch (e) {
    results.push({ profile, id, title, result: 'FAIL', actual: String(e?.message ?? e).slice(0, 800), ms: Date.now() - t0 })
    log(`  FAIL ${e?.message ?? e}`)
  }
}

const status = (p) => p.getByTestId('call-panel').getByTestId('call-status').innerText()
const connected = (p) => status(p).then((t) => /\d:\d\d/.test(t))
/** Size of the colleague's picture (0 while no frames arrive). */
const remoteVideo = (p, sel = '[data-testid="call-video-remote"]') => p.evaluate((s) => { const v = document.querySelector(s); return v ? v.videoWidth : -1 }, sel)
const panelGone = (p) => until(async () => (await p.getByTestId('call-panel').count()) === 0, 'call panel stays', 15_000)

// Hema: Edge on a computer, on her chat with Esha.
const hema = await newPage({ width: 1366, height: 860 })
await login(hema, HOST.email)
await hema.goto('/chat'); await hema.getByTestId('chat-new').click()
await hema.getByRole('dialog', { name: 'New chat' }).getByLabel('Search colleagues').fill(EMP.name.split(' ')[0])
await hema.getByTestId('chat-person').filter({ hasText: EMP.name }).first().click()
await hema.getByTestId('chat-video-call').waitFor()
const hemaChat = hema.url()

async function hangUp(esha) {
  if ((await hema.getByTestId('call-panel').count()) > 0 && (await hema.getByTestId('call-panel').getByTestId('call-hangup').count()) > 0)
    await hema.getByTestId('call-panel').getByTestId('call-hangup').click().catch(() => {})
  await panelGone(hema).catch(() => {})
  if (esha) await panelGone(esha).catch(() => {})
}

async function realMedia(name, P) {
  const esha = await launch(P)
  await login(esha, EMP.email)
  await scenario(name, 'V01', 'Video call rings as a video call (answer with video or audio)', async () => {
    await esha.goto('/dashboard')
    await hema.getByTestId('chat-video-call').click()
    const hp = hema.getByTestId('call-panel')
    await until(async () => (await hp.getAttribute('data-video')) === 'true', 'Hema not in the video layout', 10_000)
    await until(async () => (await hema.getByTestId('call-video-self').count()) > 0, 'Hema does not see herself while it rings', 15_000)
    const pop = esha.getByTestId('call-incoming')
    await pop.waitFor({ timeout: 20_000 })
    const kind = await pop.getByTestId('call-incoming-kind').innerText()
    check(/video call/i.test(kind), `ringing screen says "${kind}"`)
    check((await pop.getByTestId('call-accept-audio').count()) === 1, 'no "answer with audio" button')
    if (P.phone) {
      const box = await pop.boundingBox(); const vp = esha.viewportSize()
      check(box && box.width >= vp.width - 1 && box.height >= vp.height - 1, 'incoming call is not full screen on the phone')
    }
    check((await overflowX(esha)) <= 0, 'sideways scroll on the ringing screen')
    await shot(esha, `${name}-1-incoming`)
    await shot(hema, `${name}-0-caller-ringing`)
    return kind
  })
  await scenario(name, 'V02', 'Answer with video: both see each other', async () => {
    await esha.getByTestId('call-incoming').getByTestId('call-accept').click()
    await until(async () => (await connected(esha)) && (await connected(hema)), 'call not connected', 25_000)
    await until(async () => (await remoteVideo(esha)) > 0, 'Esha does not see Hema', 20_000)
    await until(async () => (await remoteVideo(hema)) > 0, 'Hema does not see Esha', 20_000)
    await until(async () => (await esha.getByTestId('call-self-view').count()) === 1, 'Esha has no picture of herself', 10_000)
    check((await esha.getByTestId('call-panel').getAttribute('data-video')) === 'true', 'Esha not in the video layout')
    if (P.phone) {
      const box = await esha.getByTestId('call-panel').boundingBox(); const vp = esha.viewportSize()
      check(box && box.width >= vp.width - 1 && box.height >= vp.height - 1, 'video call is not full screen on the phone')
    }
    check((await overflowX(esha)) <= 0, 'sideways scroll in the call')
    await sleep(800)
    await shot(esha, `${name}-2-in-call`)
    await shot(hema, `${name}-2-caller-in-call`)
    return `Esha sees ${await remoteVideo(esha)} px wide, Hema sees ${await remoteVideo(hema)} px wide`
  })
  await scenario(name, 'V02b', 'Tap the small picture to make it big (and back); no controls over the faces', async () => {
    const stage = esha.getByTestId('call-stage')
    const controls = await esha.evaluate(() => [...document.querySelectorAll('[data-testid="call-panel"] video')].map((v) => v.controls || getComputedStyle(v).pointerEvents !== 'none'))
    check(controls.length > 0 && controls.every((x) => !x), 'a call picture has controls or takes taps itself')
    await esha.getByTestId('call-self-view').click()
    await until(async () => (await stage.getAttribute('data-swapped')) === 'true', 'tapping my picture did not make it big', 5_000)
    check((await esha.getByTestId('call-other-view').count()) === 1, "the colleague's picture is not in the corner")
    await until(async () => esha.evaluate(() => (document.querySelector('[data-testid="call-other-view"] video')?.videoWidth ?? 0) > 0), "colleague's small picture is blank", 10_000)
    await sleep(500); await shot(esha, `${name}-2b-swapped`)
    await esha.getByTestId('call-other-view').click()
    await until(async () => (await stage.getAttribute('data-swapped')) === 'false', 'tapping their picture did not swap back', 5_000)
    check((await esha.getByTestId('call-self-view').count()) === 1, 'my picture is not back in the corner')
    await until(async () => (await remoteVideo(esha)) > 0, 'colleague no longer shown big', 10_000)
    return 'swapped and back'
  })
  await scenario(name, 'V03', 'Camera off and on again (the other side sees "Camera off")', async () => {
    const cam = esha.getByTestId('call-panel').getByTestId('call-camera')
    await cam.click()
    await until(async () => (await remoteVideo(hema)) === -1, 'Hema still sees a picture', 10_000)
    check(/Camera off/.test(await hema.getByTestId('call-stage').innerText()), 'Hema is not told "Camera off"')
    check((await esha.getByTestId('call-self-view').count()) === 0, 'Esha still sees herself')
    await shot(esha, `${name}-3-camera-off`)
    await cam.click()
    await until(async () => (await remoteVideo(hema)) > 0, 'picture did not come back', 15_000)
  })
  if (P.ctx.hasTouch || P.ctx.isMobile) {
    await scenario(name, 'V04', 'Switch camera (front / back)', async () => {
      const flip = esha.getByTestId('call-panel').getByTestId('call-flip')
      check((await flip.count()) === 1, 'no switch-camera button on a touch device')
      await flip.click(); await sleep(1500)
      check((await esha.getByTestId('call-camera-error').count()) === 0, 'camera error after switching')
      await until(async () => (await remoteVideo(hema)) > 0, 'picture lost after switching', 10_000)
      await flip.click(); await sleep(800)
    })
  }
  if (P.phone) {
    await scenario(name, 'V05', 'Minimise to the green bar and back', async () => {
      await esha.getByRole('button', { name: 'Minimise the call' }).click()
      await until(async () => (await esha.getByTestId('call-panel').getAttribute('data-video')) === null, 'not minimised', 5000)
      await shot(esha, `${name}-4-minimised`)
      await esha.getByRole('button', { name: 'Return to the call' }).click()
      await until(async () => (await remoteVideo(esha)) > 0, 'picture not back after returning', 10_000)
    })
  } else {
    await scenario(name, 'V05', 'Larger view and back', async () => {
      await esha.getByTestId('call-panel').getByTestId('call-expand').click(); await sleep(900)
      const box = await esha.getByTestId('call-panel').boundingBox(); const vp = esha.viewportSize()
      check(box && box.width > vp.width * 0.8, 'larger view is not large')
      await shot(esha, `${name}-4-large`)
      await esha.getByTestId('call-panel').getByTestId('call-expand').click(); await sleep(500)
      await esha.getByTestId('call-panel').getByTestId('call-devices').click()
      const dlg = esha.getByRole('dialog', { name: 'Camera, microphone and speaker' }); await dlg.waitFor()
      // Computers choose a camera by name; tablets use the front / back switch instead.
      if (P.ctx.hasTouch) { await sleep(1000); check((await dlg.getByTestId('call-camera-select').count()) === 0, 'camera list on a tablet') }
      else await until(async () => (await dlg.getByTestId('call-camera-select').count()) === 1, 'no camera choice on a computer', 8000)
      await shot(esha, `${name}-5-devices`)
      await dlg.getByRole('button', { name: 'Done' }).click()
    })
  }
  await scenario(name, 'V06', 'Hang up ends the call for both', async () => {
    await esha.getByTestId('call-panel').getByTestId('call-hangup').click()
    await panelGone(hema); await panelGone(esha)
    check(esha.errors.length === 0, `page errors: ${esha.errors.join(' | ')}`)
  })
  await hangUp(esha)
  await esha.context().browser().close()
}

async function webkitUi(name, P) {
  const esha = await launch(P)
  await login(esha, EMP.email)
  await scenario(name, 'W01', 'Ringing screen of a video call (Safari engine)', async () => {
    await esha.goto('/dashboard')
    await hema.goto(hemaChat); await hema.getByTestId('chat-video-call').click()
    const pop = esha.getByTestId('call-incoming'); await pop.waitFor({ timeout: 20_000 })
    check(/video call/i.test(await pop.getByTestId('call-incoming-kind').innerText()), 'not shown as a video call')
    check((await pop.getByTestId('call-accept-audio').count()) === 1 && (await pop.getByTestId('call-accept').count()) === 1, 'answer buttons missing')
    if (P.phone) {
      const box = await pop.boundingBox(); const vp = esha.viewportSize()
      check(box && box.width >= vp.width - 1 && box.height >= vp.height - 1, 'incoming call is not full screen on the phone')
    }
    check((await overflowX(esha)) <= 0, 'sideways scroll')
    await sleep(500); await shot(esha, `${name}-1-incoming`)
    await pop.getByTestId('call-decline').click()
    await until(async () => /declined/i.test(await hema.getByTestId('call-panel').innerText()), 'Hema not told "declined"', 15_000)
    await panelGone(hema)
  })
  await scenario(name, 'W02', 'Chat header has the video button next to the phone button', async () => {
    await esha.goto('/chat')
    await esha.getByTestId('chat-item').filter({ has: esha.getByText(HOST.name, { exact: true }) }).first().click()
    const v = esha.getByTestId('chat-video-call'); await v.waitFor()
    check((await esha.getByTestId('chat-call').count()) === 1, 'phone button missing')
    const vb = await v.boundingBox(); const hb = await esha.getByTestId('chat-title').boundingBox()
    check(vb && hb && vb.width >= 36, 'video button too small to tap')
    check((await overflowX(esha)) <= 0, 'sideways scroll in the chat')
    await shot(esha, `${name}-2-chat-header`)
  })
  await scenario(name, 'W03', 'Answering with video in this browser', async () => {
    await hema.getByTestId('chat-video-call').click()
    const pop = esha.getByTestId('call-incoming'); await pop.waitFor({ timeout: 20_000 })
    await pop.getByTestId('call-accept').click()
    // Real Safari has WebRTC; the Windows test build of WebKit may not: either it connects, or it tells the person plainly.
    const outcome = await until(async () => {
      if ((await esha.getByTestId('call-panel').count()) && (await connected(esha).catch(() => false))) return 'connected'
      const toast = await esha.locator('[data-sonner-toast], [role="status"], [role="alert"]').allInnerTexts().catch(() => [])
      const panel = await esha.getByTestId('call-panel').innerText().catch(() => '')
      const t = `${toast.join(' ')} ${panel}`.replace(/\s+/g, ' ')
      if (/could not|blocked|not found|cannot make calls/i.test(t)) await shot(esha, `${name}-3-answered`)
      return /could not|blocked|not found|cannot make calls/i.test(t) ? `explained: ${t.trim().slice(0, 160)}` : false
    }, 'no connection and no explanation', 30_000)
    await sleep(800); await shot(esha, `${name}-3-answered`)
    await hangUp(esha)
    return outcome
  })
  await esha.context().browser().close()
}

async function upgrade() {
  const P = PROFILES['android-chrome']
  const esha = await launch(P); await login(esha, EMP.email)
  await scenario('android-chrome', 'U01', 'Audio call, then camera turned on during the call', async () => {
    await esha.goto('/dashboard')
    await hema.goto(hemaChat); await hema.getByTestId('chat-call').click()
    await esha.getByTestId('call-incoming').waitFor({ timeout: 20_000 })
    check(/audio call/i.test(await esha.getByTestId('call-incoming-kind').innerText()), 'audio call not shown as audio')
    check((await esha.getByTestId('call-accept-audio').count()) === 0, 'audio call offers two answer buttons')
    await esha.getByTestId('call-accept').click()
    await until(async () => (await connected(esha)) && (await connected(hema)), 'call not connected', 25_000)
    check((await esha.getByTestId('call-panel').getAttribute('data-video')) === null, 'audio call opened in the video layout')
    await shot(esha, 'upgrade-1-audio')
    await esha.getByTestId('call-panel').getByTestId('call-camera').click()
    await until(async () => (await esha.getByTestId('call-panel').getAttribute('data-video')) === 'true', 'Esha did not switch to video', 10_000)
    await until(async () => (await remoteVideo(hema)) > 0, 'Hema does not see Esha', 20_000)
    await sleep(800)
    await shot(esha, 'upgrade-2-camera-on'); await shot(hema, 'upgrade-2-caller-sees-video')
    await hangUp(esha)
  })
  await esha.context().browser().close()
}

async function group() {
  const esha = await launch(PROFILES['windows-chrome']); await login(esha, EMP.email)
  const third = await launch(PROFILES['android-chrome'])
  await scenario('group', 'G01', 'Group video call: third person added during the call, grid for everyone', async () => {
    await login(third, THIRD.email)
    await esha.goto('/dashboard'); await third.goto('/dashboard')
    await hema.goto(hemaChat); await hema.getByTestId('chat-video-call').click()
    await esha.getByTestId('call-incoming').getByTestId('call-accept').click({ timeout: 20_000 })
    await until(async () => (await remoteVideo(hema)) > 0, 'Hema does not see Esha', 25_000)
    await hema.getByTestId('call-panel').getByTestId('call-add').click()
    const dlg = hema.getByRole('dialog', { name: 'Add people to the call' })
    await dlg.getByLabel('Search colleagues').fill('Test Emp One')
    await dlg.getByTestId('call-add-person').filter({ hasText: THIRD.name }).first().click()
    await dlg.getByTestId('call-add-confirm').click()
    const pop = third.getByTestId('call-incoming'); await pop.waitFor({ timeout: 20_000 })
    check(/group video call/i.test(await pop.getByTestId('call-incoming-kind').innerText()), 'not shown as a group video call')
    await shot(third, 'group-1-incoming')
    await pop.getByTestId('call-accept').click()
    const tilesWithVideo = (p) => p.evaluate(() => [...document.querySelectorAll('[data-testid="call-tile"] video')].filter((v) => v.videoWidth > 0).length)
    for (const [who, p] of [['Hema', hema], ['Esha', esha], ['third', third]])
      await until(async () => (await p.getByTestId('call-tile').count()) === 3 && (await tilesWithVideo(p)) === 3, `${who} does not see 3 pictures`, 30_000)
    // Tap a tile to make it big (others in a strip), tap it again to go back to the grid.
    await third.getByTestId('call-tile').first().click()
    await until(async () => (await third.locator('[data-testid="call-tile"][data-focused="true"]').count()) === 1 && (await third.getByTestId('call-strip').getByTestId('call-tile').count()) === 2, 'group: tapped tile not made big', 5_000)
    await sleep(500); await shot(third, 'group-1b-phone-focused')
    await third.locator('[data-testid="call-tile"][data-focused="true"]').click()
    await until(async () => (await third.getByTestId('call-strip').count()) === 0 && (await third.getByTestId('call-tile').count()) === 3, 'group: did not go back to the grid', 5_000)
    await hema.getByTestId('call-panel').getByTestId('call-expand').click(); await sleep(1200)
    await shot(hema, 'group-2-computer-large'); await shot(third, 'group-2-phone'); await shot(esha, 'group-2-computer-card')
    await hema.getByTestId('call-panel').getByTestId('call-end-all').click()
    await panelGone(esha); await panelGone(third); await panelGone(hema)
  })
  await esha.context().browser().close(); await third.context().browser().close()
}

async function history() {
  const esha = await launch(PROFILES['android-chrome']); await login(esha, EMP.email)
  await scenario('history', 'H01', 'Calls tab and chat say "Video"', async () => {
    await esha.goto('/chat?tab=calls')
    await esha.getByTestId('call-history-item').first().waitFor()
    const first = await esha.getByTestId('call-history-item').first().innerText()
    check(/Video ·/.test(first), `latest call does not say Video: ${first}`)
    check((await esha.getByTestId('call-history-item').first().getByRole('button', { name: /^Video call .* again$/ }).count()) === 1, 'no "video call again" button')
    await shot(esha, 'history-1-calls-tab')
    await esha.goto('/chat'); await esha.getByTestId('chat-item').filter({ has: esha.getByText(HOST.name, { exact: true }) }).first().click()
    await until(async () => /📹 (Group video call|Video call)/.test(await esha.getByTestId('chat-messages').innerText()), 'no "📹 Video call" line in the chat', 10_000)
    await shot(esha, 'history-2-chat-line')
  })
  await esha.context().browser().close()
}

async function switchOff() {
  await scenario('switch-off', 'S01', 'CHAT_VIDEO off: no video button, API refuses, audio calls unchanged', async () => {
    exec("UPDATE app.FeatureSettings SET IsEnabled = 0 WHERE FeatureKey = 'CHAT_VIDEO'")
    await sleep(11_000)
    await hema.goto(hemaChat); await hema.getByTestId('chat-call').waitFor()
    check((await hema.getByTestId('chat-video-call').count()) === 0, 'video button still shown')
    const api = await new Api().login(HOST.email)
    const conv = new URL(hemaChat).searchParams.get('c')
    const r = await api.req('POST', '/chat/calls', { conversationId: conv, video: true })
    check(r.status === 403 && r.data?.code === 'FEATURE_DISABLED', `API answered ${r.status} ${JSON.stringify(r.data)}`)
    await shot(hema, 'switch-off-chat-header')
    exec("UPDATE app.FeatureSettings SET IsEnabled = 1 WHERE FeatureKey = 'CHAT_VIDEO'")
    return 'video button hidden; POST video=true → 403 FEATURE_DISABLED'
  })
}

for (const name of chosen) {
  try {
    if (name === 'upgrade') await upgrade()
    else if (name === 'group') await group()
    else if (name === 'history') await history()
    else if (name === 'switch-off') await switchOff()
    else if (PROFILES[name].engine === 'webkit') await webkitUi(name, PROFILES[name])
    else await realMedia(name, PROFILES[name])
  } catch (e) {
    results.push({ profile: name, id: '-', title: 'profile run', result: 'FAIL', actual: String(e?.message ?? e).slice(0, 500) })
    log(`PROFILE ${name} crashed: ${e?.message ?? e}`)
    await hangUp().catch(() => {})
  }
}

const passed = results.filter((r) => r.result === 'PASS').length
fs.writeFileSync(path.join(RESULTS, 'chat-video.json'), JSON.stringify({ runUtc: new Date().toISOString(), passed, failed: results.length - passed, results }, null, 2))
fs.writeFileSync(path.join(RESULTS, 'chat-video-summary.md'), `# Video calls in Chat — ${new Date().toISOString()}\n\n${passed}/${results.length} passed\n\n| Device | Id | Case | Result | Detail |\n|---|---|---|---|---|\n` +
  results.map((r) => `| ${r.profile} | ${r.id} | ${r.title} | ${r.result} | ${String(r.actual).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`).join('\n') + '\n')
log(`${passed}/${results.length} passed`)
for (const b of browsers) await b.close().catch(() => {})
await hema.context().browser().close().catch(() => {})
process.exit(passed === results.length ? 0 : 1)
