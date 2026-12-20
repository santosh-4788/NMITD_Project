// 25 Nov 2026: the Chats list shows only chats with at least one message. Searching for or picking a colleague opens a
// draft (nothing is saved); the first message creates the chat, which then appears for both people and stays after a
// reload. Computer (Chrome, via the list search) and phone (iPhone size, via New chat). Isolated environment only.
// Run:  cd "E:\Beeinsured.com\MeetIQ\tests\e2e"; node room\chat-list-new.mjs
setTimeout(() => { console.log('WATCHDOG: still running after 10 min'); process.exit(2) }, 10 * 60_000).unref()
import fs from 'node:fs'
import path from 'node:path'
import { chromium, devices } from 'playwright-core'
import { Api, EMP, PASSWORD, RESULTS, SHOTS, WEB, exec, log, scalar, sleep, sql } from './harness.mjs'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CASES = [
  { name: 'windows-chrome', ctx: { viewport: { width: 1366, height: 768 } }, phone: false, via: 'search' },
  { name: 'iphone-size', ctx: devices['iPhone 14'], phone: true, via: 'new-chat' },
]
// Colleagues who have never exchanged a message with Esha (a different one for each device).
const fresh = sql(`SELECT TOP 2 u.Email AS email, e.DisplayName AS name FROM auth.Users u JOIN org.Employees e ON e.EmployeeId = u.EmployeeId AND e.IsActive = 1
  WHERE u.IsActive = 1 AND u.Email LIKE '%@room.oneinsure.test' AND u.Email <> '${EMP.email}' AND e.DisplayName NOT LIKE '%[^A-Za-z ]%'
    AND NOT EXISTS (SELECT 1 FROM chat.TRN_ChatConversation c WHERE c.[Type] = 'DIRECT' AND c.LastMessageId IS NOT NULL
      AND c.DirectKey IN (CONCAT(u.UserId, ':', (SELECT UserId FROM auth.Users WHERE Email = '${EMP.email}')), CONCAT((SELECT UserId FROM auth.Users WHERE Email = '${EMP.email}'), ':', u.UserId)))
    AND (SELECT COUNT(*) FROM org.Employees x WHERE x.DisplayName = e.DisplayName) = 1
  ORDER BY u.UserId DESC`)
if (fresh.length < 2) throw new Error('not enough colleagues without a chat with Esha in the test database')
CASES.forEach((c, i) => (c.other = fresh[i]))
const results = []
const expect = (c, m) => { if (!c) throw new Error(m) }
const uid = (email) => scalar(`SELECT UserId AS v FROM auth.Users WHERE Email = '${email}'`)
const directCount = (a, b) => Number(scalar(`SELECT COUNT(*) AS v FROM chat.TRN_ChatConversation WHERE DirectKey IN ('${a}:${b}', '${b}:${a}')`))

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
async function login(page, email) {
  await page.goto('/login')
  await page.getByLabel('Official Email / Employee ID').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.waitForURL(/dashboard/, { timeout: 30_000 })
}
const listed = async (page, name) => (await page.getByTestId('chat-item').filter({ has: page.getByText(name, { exact: true }) }).count()) > 0

const b = await chromium.launch({ executablePath: CHROME, headless: true })
for (const C of CASES) {
  const me = uid(EMP.email), them = uid(C.other.email)
  // Start clean for this pair: remove an earlier empty test chat between them (never one with messages).
  exec(`DELETE p FROM chat.TRN_ChatConversationParticipant p JOIN chat.TRN_ChatConversation c ON c.ConversationId = p.ConversationId WHERE c.DirectKey IN ('${me}:${them}', '${them}:${me}') AND c.LastMessageId IS NULL;
        DELETE FROM chat.TRN_ChatConversation WHERE DirectKey IN ('${me}:${them}', '${them}:${me}') AND LastMessageId IS NULL`)
  if (directCount(me, them) > 0) throw new Error(`${C.other.name} already has a chat with messages; pick another colleague`)
  const ctx = await b.newContext({ ...C.ctx, baseURL: WEB, locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const tag = Math.random().toString(36).slice(2, 7)
  try {
    await login(page, EMP.email)
    await page.goto('/chat'); await page.getByTestId('chat-page').waitFor(); await sleep(1000)

    await scenario(C.name, 'N1', `Find ${C.other.name} (${C.via}) → a draft opens; nothing is saved or listed`, async () => {
      expect(!(await listed(page, C.other.name)), 'already in the list before picking')
      if (C.via === 'search') {
        await page.getByTestId('chat-search-all').fill(C.other.name.split(' ').slice(-1)[0])
        await page.getByTestId('chat-search-person').filter({ hasText: C.other.name }).first().click()
      } else {
        await page.getByTestId('chat-new').click()
        await page.getByRole('dialog', { name: 'New chat' }).getByLabel('Search colleagues').fill(C.other.name)
        await page.getByTestId('chat-person').filter({ hasText: C.other.name }).first().click()
      }
      await page.getByTestId('chat-draft').waitFor()
      await sleep(800)
      expect(directCount(me, them) === 0, 'a conversation was created just by picking the person')
      await page.screenshot({ path: path.join(SHOTS, `list-new-${C.name}-1-draft.png`) })
      return 'draft shown; no conversation in the database'
    })

    await scenario(C.name, 'N2', 'Leave without sending → not in the Chats list (also after a reload)', async () => {
      if (C.phone) await page.getByTestId('chat-back').click()
      else await page.getByTestId('chat-search-all').fill('')
      await page.goto('/chat'); await page.getByTestId('chat-item').first().waitFor(); await sleep(800)
      expect(!(await listed(page, C.other.name)), 'listed without any message')
      expect(directCount(me, them) === 0, 'conversation created')
      return 'not listed'
    })

    await scenario(C.name, 'N3', 'Send the first message → the normal chat opens with it and the person is at the top of Chats', async () => {
      await page.getByTestId('chat-new').click()
      await page.getByRole('dialog', { name: 'New chat' }).getByLabel('Search colleagues').fill(C.other.name)
      await page.getByTestId('chat-person').filter({ hasText: C.other.name }).first().click()
      await page.getByTestId('chat-draft').waitFor()
      await page.getByTestId('chat-draft').getByTestId('chat-input').fill(`First hello ${tag}`)
      await page.keyboard.press('Enter')
      await page.getByTestId('chat-view').waitFor()
      await page.getByTestId('chat-messages').getByText(`First hello ${tag}`).waitFor()
      expect(directCount(me, them) === 1, 'expected exactly one conversation')
      await page.screenshot({ path: path.join(SHOTS, `list-new-${C.name}-2-sent.png`) })
      if (C.phone) await page.getByTestId('chat-back').click()
      await page.getByTestId('chat-item').first().waitFor()
      const first = await page.getByTestId('chat-item').first().innerText()
      expect(first.includes(C.other.name) && first.includes(`First hello ${tag}`), `top of the list: ${first.slice(0, 80)}`)
      await page.screenshot({ path: path.join(SHOTS, `list-new-${C.name}-3-listed.png`) })
      return 'opened, listed at the top with the message'
    })

    await scenario(C.name, 'N4', 'Still listed after a reload; listed for the colleague too; picking them again opens the same chat', async () => {
      await page.goto('/chat'); await page.getByTestId('chat-item').first().waitFor(); await sleep(500)
      expect(await listed(page, C.other.name), 'gone after a reload')
      // The colleague's own Chats list (their account opens Chat only, so it is read through the API as them).
      const theirs = (await (await new Api().login(C.other.email)).req('GET', '/chat/conversations')).data
      const top = theirs.find((c) => !c.pinned)
      expect(top && top.name === 'Esha Employee' && top.lastMessage?.preview === `First hello ${tag}`, `colleague's top chat: ${JSON.stringify(top)?.slice(0, 120)}`)
      await page.getByTestId('chat-new').click()
      await page.getByRole('dialog', { name: 'New chat' }).getByLabel('Search colleagues').fill(C.other.name)
      await page.getByTestId('chat-person').filter({ hasText: C.other.name }).first().click()
      await page.getByTestId('chat-view').waitFor()
      expect((await page.getByTestId('chat-draft').count()) === 0, 'a draft opened for an existing chat')
      expect(directCount(me, them) === 1, 'duplicate conversation')
      return 'listed for both; same chat reopened; one conversation'
    })
    if (errors.length) results.push({ profile: C.name, id: 'E', title: 'No script errors', result: 'FAIL', actual: errors.join(' | ').slice(0, 400) })
  } finally {
    await ctx.close()
  }
}
await b.close()
fs.writeFileSync(path.join(RESULTS, 'chat-list-new.json'), JSON.stringify(results, null, 2))
const pass = results.filter((r) => r.result === 'PASS').length
log(`${pass}/${results.length} passed`)
process.exit(pass === results.length ? 0 : 1)
