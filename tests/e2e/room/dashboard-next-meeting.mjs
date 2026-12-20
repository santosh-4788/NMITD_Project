// 30 Nov 2026 (screenshot from the live site):
//  1. Collapsed sidebar: the "Logout" / "Expand sidebar" labels were cut off by the page ("Lo…", "Ex…") and two showed at once.
//  2. Dashboard "Next meeting": an admin saw a colleague's meeting that had already started - "Starts in 0 min",
//     "Join opens at 12:32 pm" (past) and no Join. Now: own meetings first; a started meeting says "Started … ago";
//     a meeting the user is not in says so and offers "View details".
// Isolated environment ONLY.   Run:  cd tests\e2e; node room\dashboard-next-meeting.mjs
setTimeout(() => { console.log('WATCHDOG: still running after 6 min'); process.exit(2) }, 6 * 60_000).unref()
import path from 'node:path'
import { EMP, HOST, PASSWORD, SHOTS, check, closeAll, exec, newPage, scalar, tc, until, writeResults } from './harness.mjs'

const ADMIN = 'superadmin@room.oneinsure.test'
const api = (page, method, url, body) => page.evaluate(async ({ method, url, body }) => {
  const xsrf = decodeURIComponent((document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN=')) ?? '').split('=')[1] ?? '')
  const r = await fetch(`/api/v1${url}`, { method, headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': xsrf }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : null }
}, { method, url, body })
async function signIn(page, email) {
  await page.goto('/login')
  await page.getByLabel('Official Email / Employee ID').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.waitForURL(/dashboard|change-password/, { timeout: 30_000 })
}
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `dash-${name}.png`) })

// A clean slate: only the meetings this test creates are upcoming.
exec(`UPDATE mtg.Meetings SET [Status] = 'COMPLETED', ActualEndUtc = COALESCE(ActualEndUtc, SYSUTCDATETIME()) WHERE [Status] IN ('SCHEDULED', 'LIVE')`)
const esha = await newPage({ width: 1440, height: 900 })
await signIn(esha, EMP.email)
// Esha's meeting (Hema invited), moved so it started 6 minutes ago.
const start = new Date(Date.now() + 5 * 60_000)
const hemaEmp = scalar(`SELECT e.PublicId AS v FROM org.Employees e JOIN auth.Users u ON u.EmployeeId = e.EmployeeId WHERE u.Email = N'${HOST.email}'`)
const created = await api(esha, 'POST', '/meetings', { title: 'Video PLVC test meeting', category: 'TEAM', startUtc: start.toISOString(), endUtc: new Date(start.getTime() + 30 * 60_000).toISOString(),
  employeeIds: [hemaEmp], status: 'SCHEDULED', waitingRoomEnabled: false, allowConflicts: true })
if (created.status !== 201) throw new Error(`create: ${created.status} ${JSON.stringify(created.body)}`)
exec(`UPDATE mtg.Meetings SET ScheduledStartUtc = DATEADD(MINUTE, -6, SYSUTCDATETIME()), ScheduledEndUtc = DATEADD(MINUTE, 24, SYSUTCDATETIME()) WHERE PublicId = '${created.body.id}'`)

await tc('DN-01', 'Admin who is NOT in the started meeting: "Started 6 min ago", "You are not a participant", "View details" - no "Join opens at <past>"', 'clear card', async () => {
  const admin = await newPage({ width: 1440, height: 900 })
  await signIn(admin, ADMIN)
  await admin.goto('/dashboard')
  const when = admin.getByTestId('next-meeting-when')
  await when.waitFor({ timeout: 20_000 })
  const text = await when.innerText()
  check(/Started/.test(text) && /6 min ago|5 min ago|7 min ago/.test(text), `when: ${text}`)
  check(!(await admin.getByText(/Starts in/).count()), '"Starts in" still shown')
  check(!(await admin.getByText(/Join opens/).count()), '"Join opens" still shown')
  const details = admin.getByTestId('next-meeting-details')
  check(/not a participant/.test(await details.innerText()), 'no "not a participant" note')
  await details.getByRole('link', { name: /View details/ }).waitFor()
  await shot(admin, '01-admin-not-participant')
  return `"${text.replace(/\s+/g, ' ')}"; "You are not a participant" + View details`
})

await tc('DN-02', 'Participant of the started meeting: "Started … ago" with Join now', 'join offered', async () => {
  const hema = await newPage({ width: 1440, height: 900 })
  await signIn(hema, HOST.email)
  await hema.goto('/dashboard')
  await hema.getByTestId('next-meeting-when').waitFor({ timeout: 20_000 })
  check(/Started/.test(await hema.getByTestId('next-meeting-when').innerText()), 'not shown as started')
  await hema.getByRole('link', { name: /Join now/ }).waitFor()
  await shot(hema, '02-participant-started')
  return 'Started … ago + Join now'
})

await tc('DN-03', 'Collapsed sidebar: hovering Logout / Expand shows ONE full label on top of the page', 'labels readable', async () => {
  const p = esha
  await p.goto('/dashboard')
  await p.getByRole('button', { name: /^(Collapse|Expand) sidebar$/ }).waitFor()
  const collapse = p.getByRole('button', { name: 'Collapse sidebar' })
  if (await collapse.count()) await collapse.click()
  await p.getByRole('button', { name: 'Expand sidebar' }).waitFor()
  await p.mouse.move(700, 400)
  await p.getByRole('button', { name: 'Logout' }).hover()
  const tip = p.getByTestId('sidebar-tooltip')
  await tip.waitFor()
  check((await tip.innerText()).trim() === 'Logout', `label "${await tip.innerText()}"`)
  // The label ignores the mouse (pointer-events: none), which hit-testing also skips: switch that off for the check only.
  const onTop = await p.evaluate(() => {
    const t = document.querySelector('[data-testid="sidebar-tooltip"]'); t.style.pointerEvents = 'auto'
    const r = t.getBoundingClientRect(); const right = document.elementFromPoint(r.right - 3, r.top + r.height / 2)
    t.style.pointerEvents = ''; return t.contains(right) && r.width > 40 && r.right <= window.innerWidth
  })
  check(onTop, 'label is covered or cut off')
  await shot(p, '03-sidebar-logout-label')
  await p.getByRole('button', { name: 'Expand sidebar' }).hover()
  await until(async () => (await tip.innerText()).trim() === 'Expand sidebar', 'Expand label not shown', 5000)
  check((await p.getByTestId('sidebar-tooltip').count()) === 1, 'more than one label shown')
  await shot(p, '04-sidebar-expand-label')
  await p.getByRole('link', { name: 'Dashboard' }).hover()
  await until(async () => (await tip.innerText()).trim() === 'Dashboard', 'menu item label not shown', 5000)
  await p.getByRole('button', { name: 'Expand sidebar' }).click()
  await until(async () => (await p.getByTestId('sidebar-tooltip').count()) === 0, 'label left behind after expanding', 5000)
  return 'Logout / Expand sidebar / Dashboard: one full label each, on top; gone after expanding'
})

await api(esha, 'POST', `/meetings/${created.body.id}/cancel`, { reason: 'test' }).catch(() => {})
exec(`UPDATE mtg.Meetings SET [Status] = 'COMPLETED', ActualEndUtc = COALESCE(ActualEndUtc, SYSUTCDATETIME()) WHERE PublicId = '${created.body.id}' AND [Status] IN ('SCHEDULED', 'LIVE')`)
await closeAll()
process.exit(writeResults('dashboard-next-meeting') ? 0 : 1)
