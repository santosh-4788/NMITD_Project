import { useEffect, useState } from 'react'
import { BellRing, CheckCheck, ClipboardCheck, FileSpreadsheet, Download, KeyRound, Timer, UserX } from 'lucide-react'
import { acadApi, todayYmd, type DayLecture } from '../../api/academic'
import { svcApi, type AttendanceSheet, type AttendanceStatus, type CheckinCode } from '../../api/services'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { Alert, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { useToast } from '../../components/ui/Toast'
import { cn } from '../../lib/cn'
import { useLoader } from '../../lib/useLoader'
import { Field, inputCls, StatusBadge, useAcadMeta } from './shared'

const STATUSES: { id: AttendanceStatus; label: string; cls: string }[] = [
  { id: 'PRESENT', label: 'P', cls: 'bg-emerald-600 text-white' },
  { id: 'ABSENT', label: 'A', cls: 'bg-red-600 text-white' },
  { id: 'LATE', label: 'L', cls: 'bg-amber-500 text-white' },
  { id: 'EXCUSED', label: 'E', cls: 'bg-sky-600 text-white' },
]

/** /academic/attendance — faculty take attendance (sheet or code check-in) and see reports; students check in and see their own attendance. */
export default function AttendancePage() {
  const { can } = useAuth()
  const day = useLoader(() => acadApi.myDay(), [], 'Unable to load your profile.')
  if (day.loading && !day.data) return <Skeleton className="h-64" />
  if (day.error) return <ErrorState description={day.error} onRetry={day.reload} />
  if (day.data?.personType === 'STUDENT') return <StudentAttendance />
  return <StaffAttendance canMark={can('attendance.mark') || can('academic.manage')} />
}

// ---- Student ----------------------------------------------------------------------------------------------------------
function StudentAttendance() {
  const toast = useToast()
  const mine = useLoader(() => svcApi.myAttendance(), [], 'Unable to load your attendance.')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  async function checkIn() {
    setBusy(true)
    try {
      const r = await svcApi.checkIn(code)
      toast.success(r.status === 'ALREADY_MARKED' ? `Your attendance for ${r.subject} was already marked.` : `Checked in to ${r.subject} (${r.status.toLowerCase()}).`)
      setCode('')
      mine.reload()
    } catch (e) { toast.error(errorMessage(e, 'Check-in failed.')) } finally { setBusy(false) }
  }
  const d = mine.data
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="My attendance" description="Type the code your teacher shows in class to check in. Present and late count as attended; excused lectures are not counted." />
      <Card>
        <CardHeader title="Check in to a lecture" subtitle="The code changes every 30 seconds and works only for your class while check-in is open." />
        <div className="flex flex-wrap items-end gap-3 px-5 pb-5">
          <Field label="Code shown in class">
            <input className={cn(inputCls, 'w-44 text-center font-mono text-lg tracking-[0.3em] uppercase')} maxLength={6} value={code} autoComplete="off"
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} onKeyDown={(e) => e.key === 'Enter' && code.length === 6 && void checkIn()} />
          </Field>
          <Button leftIcon={<KeyRound className="size-4" />} loading={busy} disabled={code.length !== 6} onClick={() => void checkIn()}>Check in</Button>
          {d && d.student && d.openCheckins.length > 0 && (
            <div className="text-[13px] text-ink-secondary">Open now: {d.openCheckins.map((o) => `${o.subjectCode} (${o.slot})${o.done ? ' ✓' : ''}`).join(', ')}</div>
          )}
        </div>
      </Card>
      {mine.loading && !d ? <Skeleton className="h-40" /> : mine.error ? <ErrorState description={mine.error} onRetry={mine.reload} /> : d && !d.student ? (
        <EmptyState icon={<ClipboardCheck className="size-6" />} title="No student profile" description="Attendance is shown for students." />
      ) : d && d.student && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Card className="p-5">
              <div className="text-[13px] text-ink-secondary">Overall ({d.from} to {d.to})</div>
              <div className={cn('mt-1 text-3xl font-semibold', d.overall && d.overall.total > 0 && d.overall.percent < d.threshold ? 'text-red-600' : 'text-ink')}>
                {d.overall && d.overall.total > 0 ? `${d.overall.percent}%` : '—'}
              </div>
              <div className="text-[12px] text-ink-tertiary">{d.overall ? `${d.overall.attended} of ${d.overall.total} lectures` : 'No lectures marked yet'} · minimum {d.threshold}%</div>
            </Card>
            <Card className="p-5 sm:col-span-2">
              <div className="mb-2 text-[13px] font-medium">By subject</div>
              <div className="flex flex-col gap-2">
                {d.subjects.map((s) => {
                  const b = d.bySubject?.find((x) => x.subjectId === s.subjectId)
                  const pct = b && b.total > 0 ? b.percent : null
                  return (
                    <div key={s.subjectId} className="flex items-center gap-3 text-[13px]">
                      <span className="w-40 truncate" title={s.name}>{s.code} · {s.name}</span>
                      <div className="h-2 flex-1 rounded-full bg-surface-sunken"><div className={cn('h-2 rounded-full', pct !== null && pct < d.threshold ? 'bg-red-500' : 'bg-emerald-500')} style={{ width: `${pct ?? 0}%` }} /></div>
                      <span className="w-24 text-right tabular-nums">{pct === null ? '—' : `${pct}% (${b!.attended}/${b!.total})`}</span>
                    </div>
                  )
                })}
              </div>
            </Card>
          </div>
          {d.overall && d.overall.total > 0 && d.overall.percent < d.threshold && (
            <Alert tone="warning" title="Your attendance is below the minimum">Attend your lectures regularly. Speak to your class teacher if you were away for a valid reason.</Alert>
          )}
          <Card>
            <CardHeader title="Recent lectures" />
            {d.recent.length === 0 ? <EmptyState icon={<ClipboardCheck className="size-6" />} title="Nothing marked yet" /> : (
              <div className={table.wrap}>
                <table className={table.table}>
                  <thead><tr><th className={table.th}>Date</th><th className={table.th}>Period</th><th className={table.th}>Subject</th><th className={table.th}>Status</th><th className={table.th}>How</th></tr></thead>
                  <tbody>{d.recent.map((r, k) => (
                    <tr key={k} className={table.row}><td className={table.td}>{r.date}</td><td className={table.td}>{r.slot}</td><td className={table.td}>{r.subjectCode} · {r.subjectName}</td>
                      <td className={table.td}><StatusBadge status={r.status} /></td><td className={table.td}>{r.source === 'CHECKIN' ? 'Code check-in' : 'Teacher'}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  )
}

// ---- Staff ------------------------------------------------------------------------------------------------------------
function StaffAttendance({ canMark }: { canMark: boolean }) {
  const { can } = useAuth()
  const tabs = [
    ...(canMark ? [{ id: 'take' as const, label: 'Take attendance' }] : []),
    { id: 'report' as const, label: 'Class report' },
    { id: 'defaulters' as const, label: 'Below minimum' },
  ]
  const [tab, setTab] = useState<'take' | 'report' | 'defaulters'>(tabs[0].id)
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Attendance" description={`Mark students for your lectures (or let them check in with a code), and follow up on low attendance.${can('attendance.view.all') ? ' You can see every class.' : ''}`} />
      <Tabs idPrefix="att" label="Attendance" value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'take' && <TakeAttendance />}
      {tab === 'report' && <ClassReport />}
      {tab === 'defaulters' && <DefaulterList />}
    </div>
  )
}

function TakeAttendance() {
  const [date, setDate] = useState(todayYmd())
  const day = useLoader(() => acadApi.myDay(date), [date], 'Unable to load your lectures.')
  const [sel, setSel] = useState<DayLecture | null>(null)
  useEffect(() => setSel(null), [date])
  return (
    <div className="grid gap-5 lg:grid-cols-[280px_1fr]">
      <Card className="p-4">
        <Field label="Date"><input type="date" className={inputCls} value={date} max={todayYmd()} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
        <div className="mt-4 flex flex-col gap-2">
          {day.loading && !day.data ? <Skeleton className="h-24" /> : day.data?.holiday ? <Alert tone="info">Holiday: {day.data.holiday}</Alert> : day.data?.lectures.length === 0
            ? <p className="text-[13px] text-ink-secondary">You have no lectures on this date.</p>
            : day.data?.lectures.map((l) => (
              <button key={`${l.timeSlotId}-${l.divisionId}`} type="button" onClick={() => setSel(l)}
                className={cn('rounded-lg border px-3 py-2 text-left text-[13px] transition', sel?.timeSlotId === l.timeSlotId && sel.divisionId === l.divisionId ? 'border-brand-500 bg-brand-50' : 'border-line hover:bg-surface-sunken')}>
                <div className="font-medium">{l.slotLabel} · {l.startTime}–{l.endTime}</div>
                <div className="text-ink-secondary">{l.subjectCode} · {l.division}{l.roomCode ? ` · ${l.roomCode}` : ''}</div>
                {l.logStatus && <div className="mt-1"><StatusBadge status={l.logStatus} /></div>}
              </button>
            ))}
        </div>
      </Card>
      {sel ? <Sheet key={`${sel.date}-${sel.timeSlotId}-${sel.divisionId}`} lecture={sel} onSaved={day.reload} /> : (
        <Card><EmptyState icon={<ClipboardCheck className="size-6" />} title="Choose a lecture" description="Pick one of your lectures on the left to open its attendance sheet." /></Card>
      )}
    </div>
  )
}

function Sheet({ lecture, onSaved }: { lecture: DayLecture; onSaved: () => void }) {
  const toast = useToast()
  const ref = { date: lecture.date, timeSlotId: lecture.timeSlotId, divisionId: lecture.divisionId }
  const sheet = useLoader(() => svcApi.sheet(ref), [lecture.date, lecture.timeSlotId, lecture.divisionId], 'Unable to load the sheet.')
  const [marks, setMarks] = useState<Record<number, AttendanceStatus>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (sheet.data) setMarks(Object.fromEntries(sheet.data.students.filter((s) => s.status).map((s) => [s.studentId, s.status!])))
  }, [sheet.data])
  if (sheet.loading && !sheet.data) return <Skeleton className="h-64" />
  if (sheet.error || !sheet.data) return <ErrorState description={sheet.error ?? ''} onRetry={sheet.reload} />
  const s: AttendanceSheet = sheet.data
  const present = Object.values(marks).filter((m) => m === 'PRESENT' || m === 'LATE').length
  async function save() {
    const entries = s.students.filter((st) => marks[st.studentId]).map((st) => ({ studentId: st.studentId, status: marks[st.studentId] }))
    setBusy(true)
    try {
      const r = await svcApi.saveSheet(ref, entries)
      toast.success(`Attendance saved for ${r.saved} student(s).${r.alerted ? ` ${r.alerted} low-attendance alert(s) sent.` : ''}`)
      sheet.reload(); onSaved()
    } catch (e) { toast.error(errorMessage(e, 'Attendance was not saved.')) } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-col gap-4">
      {s.date === todayYmd() && s.canEdit && <CheckinPanel lecture={ref} openUntil={s.checkinOpenUntil} onChange={sheet.reload} />}
      <Card>
        <CardHeader title={`${s.subjectCode} · ${s.division}`} subtitle={`${s.date} · ${s.slot} (${s.startTime})${s.isSubstitution ? ' · substitution' : ''} · ${present}/${s.students.length} present`}
          action={s.canEdit && (
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" leftIcon={<CheckCheck className="size-4" />} onClick={() => setMarks(Object.fromEntries(s.students.map((st) => [st.studentId, marks[st.studentId] ?? 'PRESENT'])))}>Rest present</Button>
              <Button size="sm" loading={busy} disabled={Object.keys(marks).length === 0} onClick={() => void save()}>Save</Button>
            </div>
          )} />
        {s.problem && <div className="px-5 pb-3"><Alert tone="info">{s.problem}</Alert></div>}
        {s.students.length === 0 ? <EmptyState icon={<UserX className="size-6" />} title="No students in this class" /> : (
          <div className={table.wrap}>
            <table className={table.table}>
              <thead><tr><th className={table.th}>Roll</th><th className={table.th}>Student</th><th className={table.th}>Attendance</th></tr></thead>
              <tbody>
                {s.students.map((st) => (
                  <tr key={st.studentId} className={table.row}>
                    <td className={table.td}>{st.rollNo}</td>
                    <td className={table.td}>{st.name}{st.source === 'CHECKIN' && <span className="ml-2 text-[11px] text-ink-tertiary">checked in</span>}</td>
                    <td className={table.td}>
                      <div className="flex gap-1" role="radiogroup" aria-label={`Attendance for ${st.name}`}>
                        {STATUSES.map((o) => (
                          <button key={o.id} type="button" role="radio" aria-checked={marks[st.studentId] === o.id} disabled={!s.canEdit} title={o.id.toLowerCase()}
                            onClick={() => setMarks({ ...marks, [st.studentId]: o.id })}
                            className={cn('size-8 rounded-md border text-[12px] font-semibold', marks[st.studentId] === o.id ? o.cls + ' border-transparent' : 'border-line text-ink-secondary hover:bg-surface-sunken', !s.canEdit && 'opacity-60')}>
                            {o.label}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="px-5 py-3 text-[12px] text-ink-tertiary">P present · A absent · L late (counts as attended) · E excused (not counted). Saving also marks the lecture as completed.</p>
      </Card>
    </div>
  )
}

function CheckinPanel({ lecture, openUntil, onChange }: { lecture: { date: string; timeSlotId: number; divisionId: number }; openUntil: string | null; onChange: () => void }) {
  const toast = useToast()
  const [code, setCode] = useState<CheckinCode | null>(null)
  const [minutes, setMinutes] = useState(10)
  const open = !!openUntil && new Date(openUntil).getTime() > Date.now()
  useEffect(() => {
    if (!open) { setCode(null); return }
    let live = true
    const load = () => svcApi.checkinCode(lecture).then((c) => { if (live) { setCode(c); if (!c.open) onChange() } }).catch(() => {})
    void load()
    const t = window.setInterval(load, 3000)
    return () => { live = false; window.clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lecture.date, lecture.timeSlotId, lecture.divisionId])
  async function act(f: () => Promise<unknown>) { try { await f(); onChange() } catch (e) { toast.error(errorMessage(e, 'That did not work.')) } }
  return (
    <Card className="p-5">
      {code?.open ? (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-[13px] text-ink-secondary">Show this code to the class</div>
            <div className="font-mono text-5xl font-bold tracking-[0.25em] text-brand-700" aria-live="polite">{code.code}</div>
            <div className="text-[12px] text-ink-tertiary">New code in {code.secondsLeft}s · {code.checkedIn} checked in · closes {new Date(code.closesUtc).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
          </div>
          <Button variant="secondary" onClick={() => void act(() => svcApi.closeCheckin(lecture))}>Close check-in</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 text-[13px]"><b>Code check-in</b><div className="text-ink-secondary">Students type a code that changes every 30 seconds. You can still correct the sheet afterwards.</div></div>
          <Field label="Open for"><select className={inputCls} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{[5, 10, 15, 20].map((m) => <option key={m} value={m}>{m} minutes</option>)}</select></Field>
          <Button leftIcon={<Timer className="size-4" />} onClick={() => void act(() => svcApi.openCheckin(lecture, minutes))}>Open check-in</Button>
        </div>
      )}
    </Card>
  )
}

function ClassReport() {
  const toast = useToast()
  const meta = useAcadMeta()
  const [divisionId, setDivisionId] = useState(0)
  const [range, setRange] = useState({ from: '', to: '' })
  const sum = useLoader(() => divisionId ? svcApi.attendanceSummary(divisionId, range.from || undefined, range.to || undefined) : Promise.resolve(null), [divisionId, range.from, range.to], 'Unable to load the report.')
  async function alerts() {
    try { const r = await svcApi.sendAlerts(divisionId); toast.success(`${r.sent} student(s) alerted.`) } catch (e) { toast.error(errorMessage(e, 'Alerts were not sent.')) }
  }
  async function exp(format: 'csv' | 'xlsx') { try { await svcApi.exportAttendance(divisionId, format, range.from || undefined, range.to || undefined) } catch (e) { toast.error(errorMessage(e, 'Export failed.')) } }
  const s = sum.data
  return (
    <Card>
      <div className="flex flex-wrap items-end gap-3 p-5">
        <Field label="Class"><select className={inputCls} value={divisionId} onChange={(e) => setDivisionId(Number(e.target.value))}><option value={0}>Choose…</option>{meta.data?.divisions.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>
        <Field label="From"><input type="date" className={inputCls} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
        <Field label="To"><input type="date" className={inputCls} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
        {s && (
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" size="sm" leftIcon={<BellRing className="size-4" />} onClick={() => void alerts()}>Alert below {s.threshold}%</Button>
            <Button variant="secondary" size="sm" leftIcon={<Download className="size-4" />} onClick={() => void exp('csv')}>CSV</Button>
            <Button variant="secondary" size="sm" leftIcon={<FileSpreadsheet className="size-4" />} onClick={() => void exp('xlsx')}>Excel</Button>
          </div>
        )}
      </div>
      {!divisionId ? <EmptyState icon={<ClipboardCheck className="size-6" />} title="Choose a class" /> : sum.loading && !s ? <Skeleton className="m-5 h-32" /> : sum.error ? <ErrorState description={sum.error} onRetry={sum.reload} /> : s && (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead><tr><th className={table.th}>Roll</th><th className={table.th}>Student</th>{s.subjects.map((x) => <th key={x.subjectId} className={table.th} title={x.name}>{x.code}</th>)}<th className={table.th}>Overall</th></tr></thead>
            <tbody>
              {s.students.map((st) => (
                <tr key={st.studentId} className={table.row}>
                  <td className={table.td}>{st.rollNo}</td><td className={table.td}>{st.name}</td>
                  {s.subjects.map((x) => { const c = st.bySubject[x.subjectId]; return <td key={x.subjectId} className={cn(table.td, c && c.total > 0 && c.percent < s.threshold && 'text-red-600')}>{c && c.total > 0 ? `${c.percent}%` : '—'}</td> })}
                  <td className={cn(table.td, 'font-semibold', st.total > 0 && st.percent < s.threshold && 'text-red-600')}>{st.total > 0 ? `${st.percent}% (${st.attended}/${st.total})` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-5 py-3 text-[12px] text-ink-tertiary">{s.from} to {s.to} · minimum {s.threshold}% · red = below minimum</p>
        </div>
      )}
    </Card>
  )
}

function DefaulterList() {
  const list = useLoader(() => svcApi.defaulters(), [], 'Unable to load the list.')
  const d = list.data
  return (
    <Card>
      <CardHeader title="Students below the minimum attendance" subtitle={d ? `Current term ${d.from} to ${d.to} · minimum ${d.threshold}%` : undefined} />
      {list.loading && !d ? <Skeleton className="m-5 h-32" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : d?.students.length === 0
        ? <EmptyState icon={<CheckCheck className="size-6" />} title="Everyone is above the minimum" />
        : (
          <div className={table.wrap}>
            <table className={table.table}>
              <thead><tr><th className={table.th}>Class</th><th className={table.th}>Roll</th><th className={table.th}>Student</th><th className={table.th}>Attended</th><th className={table.th}>Percent</th></tr></thead>
              <tbody>{d?.students.map((s) => (
                <tr key={s.studentId} className={table.row}><td className={table.td}>{s.division}</td><td className={table.td}>{s.rollNo}</td><td className={table.td}>{s.name}</td>
                  <td className={table.td}>{s.attended}/{s.total}</td><td className={cn(table.td, 'font-semibold text-red-600')}>{s.percent}%</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
    </Card>
  )
}
