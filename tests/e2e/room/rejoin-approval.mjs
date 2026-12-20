// 1 Dec 2026: a customer, guest or link joiner who has been in a meeting and comes back (Leave, refresh, closed tab, the link
// opened again) waits for a host again - with or without a waiting room. Hosts rejoin directly; first joins are unchanged.
// Supersedes RR-01, RR-02 and RR-06 of refresh-rejoin.mjs (a refresh used to go straight back in).
// Isolated environment only (LocalDB *_Room, API 7191, Vite 5175, room-test LiveKit 7890 - never production 7880).
// Run:  cd "E:\Beeinsured.com\MeetIQ\tests\e2e"; node room\rejoin-approval.mjs
setTimeout(() => { console.log('WATCHDOG: test still running after 8 min - giving up'); process.exit(2) }, 8 * 60_000).unref()
import { Api, HOST, check, closeAll, exec, loginUI, newPage, scalar, sleep, tc, until, view, writeResults } from './harness.mjs'

const tag = Date.now().toString(36).slice(-5)
const retire = () => exec("UPDATE mtg.Meetings SET [Status] = 'COMPLETED', ActualEndUtc = COALESCE(ActualEndUtc, SYSUTCDATETIME()) WHERE [Status] IN ('SCHEDULED', 'LIVE')")
retire()

const api = await new Api().login(HOST.email)
async function book(title, guest, waitingRoomEnabled) {
  const s0 = new Date(Date.now() + 2 * 60_000); s0.setSeconds(0, 0)
  const r = await api.req('POST', '/meetings', {
    title, category: 'TEAM', startUtc: s0.toISOString(), endUtc: new Date(s0.getTime() + 30 * 60_000).toISOString(),
    guests: [guest], status: 'SCHEDULED', recordingPolicy: 'NONE', waitingRoomEnabled,
  })
  if (r.status !== 201) throw new Error(`meeting not created: ${r.status} ${JSON.stringify(r.data)}`)
  const mid = scalar(`SELECT MeetingId AS v FROM mtg.Meetings WHERE PublicId = '${r.data.id}'`)
  const mail = scalar(`SELECT TOP 1 BodyHtml AS v FROM app.EmailOutbox WHERE RelatedMeetingId = ${mid} AND ToAddress = N'${guest.email}' ORDER BY OutboxId DESC`)
  return { id: r.data.id, mid, token: mail.match(/\/join\/([A-Za-z0-9_-]+)/)[1] }
}

const inRoom = (p) => p.locator('[data-testid="meeting-room"]')
const host = await newPage({ width: 1366, height: 860 })
await loginUI(host, HOST.email)

async function hostStarts(meetingId) {
  await host.goto(`/meetings/${meetingId}/room`)
  await host.getByRole('button', { name: /Start meeting|Join now/ }).first().click()
  await inRoom(host).waitFor({ timeout: 30_000 })
}
async function openPeople() {
  if (!(await host.getByTestId('waiting-list').count())) await host.getByTestId('ctl-people').click()
  await host.getByTestId('waiting-list').waitFor({ timeout: 20_000 })
}
async function admit(name) {
  await host.getByTestId('waiting-badge').waitFor({ timeout: 20_000 })
  await openPeople()
  await host.getByTestId('waiting-entry').filter({ hasText: name }).getByTestId('waiting-admit').click()
}
const attended = (mid) => Number(scalar(`SELECT COUNT(*) AS v FROM mtg.MeetingAttendance a JOIN mtg.MeetingParticipants p ON p.ParticipantId = a.ParticipantId WHERE a.MeetingId = ${mid} AND p.ParticipantType <> 'EMPLOYEE'`))

// ---- Meeting 1: waiting room ON -------------------------------------------------------------------------------------
const CUST = { email: `rejoin.${tag}@example.test`, name: 'Rejoin Customer' }
const m1 = await book(`Rejoin ${tag}`, CUST, true)
await hostStarts(m1.id)
const phone = await newPage({ width: 390, height: 844, mobile: true })
await phone.goto(`/join/${m1.token}`)
await phone.getByRole('button', { name: 'Join meeting' }).click()
await phone.getByText('Ready to join?').waitFor({ timeout: 25_000 })
await phone.getByRole('button', { name: 'Ask to join' }).click()
await phone.getByTestId('waiting-room').waitFor({ timeout: 15_000 })
await admit(CUST.name)
await inRoom(phone).waitFor({ timeout: 25_000 })
await until(async () => attended(m1.mid) > 0, 'attendance webhook not received', 20_000)

await tc('RA-01', 'Customer (waiting room on) refreshes the page in the meeting: waits for the host again; host sees "asking to rejoin"',
  'Reload → waiting room (not the meeting); host list shows the customer with "asking to rejoin"; Admit → back in the meeting', async () => {
    await phone.reload()
    await phone.getByTestId('waiting-room').waitFor({ timeout: 20_000 })
    check((await inRoom(phone).count()) === 0, 'went straight back into the meeting')
    await openPeople()
    const entry = host.getByTestId('waiting-entry').filter({ hasText: CUST.name })
    await entry.waitFor({ timeout: 20_000 })
    check(/asking to rejoin/.test(await entry.innerText()), 'host list does not say "asking to rejoin"')
    await view(phone, 'RA-01-customer-waiting-after-refresh')
    await view(host, 'RA-01-host-sees-asking-to-rejoin')
    await entry.getByTestId('waiting-admit').click()
    await inRoom(phone).waitFor({ timeout: 25_000 })
    return 'refresh → waiting room; host saw "asking to rejoin"; admitted → back in the meeting'
  })

await tc('RA-02', 'Customer leaves on purpose and opens the link again: waits; the host denies → stays out',
  'Leave → Join meeting → Ask to join → waiting room; Deny → "The host has not let you in"; not in the meeting', async () => {
    await phone.getByTestId('ctl-leave').click()
    const confirm = phone.getByRole('button', { name: /^Leave( meeting)?$/ })
    if (await confirm.waitFor({ timeout: 3000 }).then(() => true, () => false)) await confirm.last().click()
    await until(async () => (await inRoom(phone).count()) === 0, 'still in the room', 15_000)
    await sleep(2000)
    await phone.goto(`/join/${m1.token}`)
    await phone.getByRole('button', { name: 'Join meeting' }).click()
    await phone.getByText('Ready to join?').waitFor({ timeout: 25_000 })
    await phone.getByRole('button', { name: 'Ask to join' }).click()
    await phone.getByTestId('waiting-room').waitFor({ timeout: 15_000 })
    await openPeople()
    await host.getByTestId('waiting-entry').filter({ hasText: CUST.name }).getByTestId('waiting-reject').click()
    await phone.getByText(/has not let you in/i).first().waitFor({ timeout: 20_000 })
    check((await inRoom(phone).count()) === 0, 'customer got into the meeting after being denied')
    await view(phone, 'RA-02-customer-denied')
    return 'rejoin asked for approval; denied → refused screen, stayed out'
  })

await tc('RA-03', 'Host refreshes: back in the meeting at once, no approval needed', 'Reload → meeting room without the pre-join screen', async () => {
  await host.reload()
  await inRoom(host).waitFor({ timeout: 25_000 })
  return 'host back in directly'
})

// ---- Meeting 2: waiting room OFF ------------------------------------------------------------------------------------
await api.req('POST', `/meetings/${m1.id}/room/end`, {}).catch(() => {})
const GUEST = { email: `open.${tag}@example.test`, name: 'Open Guest' }
const m2 = await book(`Open ${tag}`, GUEST, false)
await hostStarts(m2.id)
const g = await newPage({ width: 390, height: 844, mobile: true })

await tc('RA-04', 'Waiting room OFF: first join is direct (unchanged); after leaving, rejoining waits for the host',
  'Join → meeting at once; Leave → open link → Join → waiting room; Admit → meeting', async () => {
    await g.goto(`/join/${m2.token}`)
    await g.getByRole('button', { name: 'Join meeting' }).click()
    await g.getByText('Ready to join?').waitFor({ timeout: 25_000 })
    await g.getByRole('button', { name: /Join now|Ask to join/ }).click()
    await inRoom(g).waitFor({ timeout: 25_000 })
    await until(async () => attended(m2.mid) > 0, 'attendance webhook not received', 20_000)
    await g.getByTestId('ctl-leave').click()
    const confirm = g.getByRole('button', { name: /^Leave( meeting)?$/ })
    if (await confirm.waitFor({ timeout: 3000 }).then(() => true, () => false)) await confirm.last().click()
    await until(async () => (await inRoom(g).count()) === 0, 'still in the room', 15_000)
    await g.goto(`/join/${m2.token}`)
    await g.getByRole('button', { name: 'Join meeting' }).click()
    await g.getByText('Ready to join?').waitFor({ timeout: 25_000 })
    await g.getByRole('button', { name: /Join now|Ask to join/ }).click()
    await g.getByTestId('waiting-room').waitFor({ timeout: 15_000 })
    await view(g, 'RA-04-guest-waiting-on-rejoin-no-waiting-room')
    await admit(GUEST.name)
    await inRoom(g).waitFor({ timeout: 25_000 })
    return 'first join direct; rejoin → waiting room → admitted'
  })

await api.req('POST', `/meetings/${m2.id}/room/end`, {}).catch(() => {})
retire()
await closeAll()
writeResults('rejoin-approval')
