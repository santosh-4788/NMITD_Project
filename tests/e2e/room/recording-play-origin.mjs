// 30 Nov 2026: "users not able to play recordings" on oneinsure.com/meet. The API builds the play link from WebBaseUrl
// (https://www.oneinsure.com/meet) and answers with Cross-Origin-Resource-Policy: same-origin, so a user on https://oneinsure.com/meet
// loads the video cross-origin: blocked (or 401 when not signed in on the other host). Fix: the portal loads the link from its own origin.
// Same situation here: the test API builds links on http://127.0.0.1:5175; the portal is opened at http://localhost:5175.
// Needs the test API started with Recording__StorageRoot = recording\e2e\library (scratchpad start-room-api-rec.ps1).
// Isolated environment ONLY.   Run:  cd tests\e2e; node room\recording-play-origin.mjs
setTimeout(() => { console.log('WATCHDOG: still running after 6 min'); process.exit(2) }, 6 * 60_000).unref()
import path from 'node:path'
import { HOST, SHOTS, check, closeAll, newPage, scalar, tc, until, writeResults } from './harness.mjs'

const OTHER = 'http://localhost:5175' // the "other" host (like oneinsure.com vs www.oneinsure.com)
const LINK = 'http://127.0.0.1:5175' // the host the API puts in its links (like WebBaseUrl)
const rec = scalar(`SELECT TOP 1 CONVERT(varchar(36), r.PublicId) AS v FROM rec.MeetingRecordings r JOIN mtg.Meetings m ON m.MeetingId = r.MeetingId
  JOIN org.Employees e ON e.EmployeeId = m.HostEmployeeId JOIN auth.Users u ON u.EmployeeId = e.EmployeeId
  WHERE r.[Status] = 'COMPLETED' AND u.Email = N'${HOST.email}' ORDER BY r.RecordingId DESC`).toLowerCase()

async function signIn(page, base) {
  await page.goto(`${base}/login`)
  await page.getByLabel('Official Email / Employee ID').fill(HOST.email)
  await page.getByLabel('Password', { exact: true }).fill('Room!Strong#Pass2026')
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.waitForURL(/dashboard/, { timeout: 30_000 })
}
/** Plays `url` in a <video> on the current page; resolves 'playing' or 'error: …'. */
const tryVideo = (page, url) => page.evaluate((src) => new Promise((resolve) => {
  const v = document.createElement('video'); v.muted = true; v.src = src
  v.addEventListener('timeupdate', () => v.currentTime > 0.3 && resolve('playing'))
  v.addEventListener('error', () => resolve(`error: code ${v.error?.code}`))
  document.body.appendChild(v); void v.play().catch(() => {})
  setTimeout(() => resolve('timeout'), 15_000)
}), url)
const linkFor = (page) => page.evaluate(async (id) => {
  const xsrf = decodeURIComponent((document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN=')) ?? '').split('=')[1] ?? '')
  const r = await fetch(`/api/v1/recordings/${id}/play`, { method: 'POST', headers: { 'X-XSRF-TOKEN': xsrf } })
  return (await r.json()).url
}, rec)

const page = await newPage()
await tc('RP-01', 'Bug reproduced: signed in on BOTH hosts, page on the other host, raw link (other origin) → blocked', 'error', async () => {
  await signIn(page, LINK)
  await signIn(page, OTHER)
  const url = await linkFor(page)
  check(url.startsWith(LINK), `link host ${url}`)
  const res = await tryVideo(page, url)
  check(res.startsWith('error'), `raw cross-origin link played (${res})`)
  return `raw link ${new URL(url).origin} from a ${OTHER} page: ${res} (same-origin resource policy)`
})

await tc('RP-02', 'Fixed: Recordings page on the other host → Play → the video plays', 'playing', async () => {
  await page.goto(`${OTHER}/recordings/${rec}`)
  await page.getByTestId('play').click()
  const v = page.getByTestId('recording-player')
  await v.waitFor({ timeout: 15_000 })
  const src = await v.getAttribute('src')
  check(src.startsWith(OTHER), `player src not on this origin: ${src}`)
  await page.evaluate(() => { const el = document.querySelector('[data-testid="recording-player"]'); el.muted = true; return el.play() })
  await until(() => page.evaluate(() => document.querySelector('[data-testid="recording-player"]').currentTime > 1), 'video did not play', 20_000)
  await page.screenshot({ path: path.join(SHOTS, 'recording-play-other-host.png') })
  return `src on ${new URL(src).origin}; plays (currentTime > 1 s)`
})

await tc('RP-03', 'Fixed: signed in ONLY on the other host (like most oneinsure.com users) → plays too', 'playing', async () => {
  const fresh = await newPage()
  await signIn(fresh, OTHER)
  await fresh.goto(`${OTHER}/recordings/${rec}`)
  await fresh.getByTestId('play').click()
  await fresh.getByTestId('recording-player').waitFor({ timeout: 15_000 })
  await fresh.evaluate(() => { const el = document.querySelector('[data-testid="recording-player"]'); el.muted = true; return el.play() })
  await until(() => fresh.evaluate(() => document.querySelector('[data-testid="recording-player"]').currentTime > 1), 'video did not play', 20_000)
  check(!(await fresh.getByText('Playback stopped').count()), '"Playback stopped" shown')
  return 'plays'
})

await tc('RP-04', 'Unchanged: page on the link host itself still plays', 'playing', async () => {
  await page.goto(`${LINK}/recordings/${rec}`)
  await page.getByTestId('play').click()
  await page.getByTestId('recording-player').waitFor({ timeout: 15_000 })
  await page.evaluate(() => { const el = document.querySelector('[data-testid="recording-player"]'); el.muted = true; return el.play() })
  await until(() => page.evaluate(() => document.querySelector('[data-testid="recording-player"]').currentTime > 1), 'video did not play', 20_000)
  return 'plays'
})

await closeAll()
process.exit(writeResults('recording-play-origin') ? 0 : 1)
