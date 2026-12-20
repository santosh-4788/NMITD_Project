import { useState } from 'react'
import { CalendarCheck, ChevronLeft, ChevronRight, Clock, DoorOpen, RefreshCw, Sparkles, UserRoundCog } from 'lucide-react'
import { acadApi, todayYmd, type Candidate, type DayLecture } from '../../api/academic'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader, StatCard } from '../../components/ui/Card'
import { PageHeader, Tabs } from '../../components/ui/Data'
import { Alert, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { useLoader } from '../../lib/useLoader'
import { Field, inputCls, StatusBadge, useAcadMeta, WeekGrid, EntryChip } from './shared'

function shift(ymd: string, days: number) {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** /my-timetable — today's lectures (faculty: with lecture tracking and substitution), the weekly timetable and exams. */
export function MyTimetablePage() {
  const { can } = useAuth()
  const [tab, setTab] = useState<'day' | 'week' | 'exams'>('day')
  const [date, setDate] = useState(todayYmd())
  const day = useLoader(() => acadApi.myDay(date), [date], 'Unable to load your day.')
  const meta = useAcadMeta()
  const week = useLoader(() => acadApi.view({}), [], 'Unable to load your timetable.')
  const exams = useLoader(() => acadApi.myExams(), [], 'Unable to load exams.')
  const [mark, setMark] = useState<DayLecture | null>(null)
  const [substitute, setSubstitute] = useState<DayLecture | null>(null)
  const isStaff = day.data?.personType === 'STAFF'

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="My Timetable"
        description={isStaff ? 'Your lectures, free periods, lecture tracking and substitutions.' : 'Your class timetable, room changes, online classes and exams.'}
        actions={<Button variant="secondary" leftIcon={<RefreshCw className="size-4" />} onClick={() => { day.reload(); week.reload(); exams.reload() }}>Refresh</Button>}
      />
      {isStaff && day.data?.stats && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Lectures this week" value={day.data.stats.weeklyLectures} icon={<Clock className="size-5" />} />
          <StatCard label="Substitution requests" value={day.data.stats.substitutionRequests} icon={<UserRoundCog className="size-5" />} accent="warning" to="/academic/substitutions" />
          <StatCard label="Pending room bookings" value={day.data.stats.pendingBookings} icon={<DoorOpen className="size-5" />} accent="cyan" to="/academic/rooms" />
          <StatCard label="Lectures completed (30 days)" value={day.data.stats.completedLast30} icon={<CalendarCheck className="size-5" />} accent="success" />
        </div>
      )}
      <Tabs idPrefix="mytt" label="Timetable views" value={tab} onChange={setTab} tabs={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'exams', label: 'Exams' }]} />

      {tab === 'day' && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" aria-label="Previous day" onClick={() => setDate(shift(date, -1))}><ChevronLeft className="size-4" /></Button>
              <input type="date" className={inputCls} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Date" />
              <Button size="sm" variant="secondary" aria-label="Next day" onClick={() => setDate(shift(date, 1))}><ChevronRight className="size-4" /></Button>
              <Button size="sm" variant="ghost" onClick={() => setDate(todayYmd())}>Today</Button>
            </div>
          </div>
          <div className="p-5">
            {day.loading && !day.data ? <Skeleton className="h-40" /> : day.error ? <ErrorState description={day.error} onRetry={day.reload} /> : day.data && (
              day.data.holiday ? <Alert tone="info" title="Holiday">{day.data.holiday} — no lectures.</Alert>
              : (
                <ol className="flex flex-col gap-2">
                  {day.data.slots.map((s) => {
                    const l = day.data!.lectures.find((x) => x.timeSlotId === s.id)
                    if (s.isBreak) return <li key={s.id} className="rounded-lg bg-surface-muted px-4 py-1.5 text-[12px] text-ink-tertiary">{s.startTime}–{s.endTime} · {s.label}</li>
                    return (
                      <li key={s.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line px-4 py-3">
                        <div className="w-24 text-[12px] text-ink-secondary"><div className="font-semibold text-ink">{s.label}</div>{s.startTime}–{s.endTime}</div>
                        {l ? (
                          <>
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold">{l.subjectCode} · {l.subjectName}</div>
                              <div className="text-[12.5px] text-ink-secondary">
                                {l.division} · {l.isOnline ? 'Online' : l.roomCode ?? 'No room'} · {l.facultyName}
                                {l.isSubstitution && <> (substituting for {l.originalFacultyName})</>}
                              </div>
                              {l.logRemarks && <div className="text-[12px] text-ink-tertiary">“{l.logRemarks}”</div>}
                            </div>
                            {l.logStatus && <StatusBadge status={l.logStatus} />}
                            {isStaff && can('lectures.track') && <Button size="sm" variant="secondary" onClick={() => setMark(l)}>Mark</Button>}
                            {isStaff && can('substitution.request') && !l.isSubstitution && date >= todayYmd() && <Button size="sm" variant="ghost" onClick={() => setSubstitute(l)}>Substitute</Button>}
                          </>
                        ) : <div className="text-[13px] text-ink-tertiary">{isStaff ? 'Free period' : 'No lecture'}</div>}
                      </li>
                    )
                  })}
                </ol>
              )
            )}
          </div>
          {day.data && day.data.upcomingBookings.length > 0 && (
            <div className="border-t border-line px-5 py-4">
              <h3 className="mb-2 text-[13px] font-semibold">Room bookings and room changes (next 7 days)</h3>
              <ul className="flex flex-col gap-1 text-[13px]">
                {day.data.upcomingBookings.map((b) => <li key={b.id}>{b.date} {b.startTime} · <b>{b.roomCode}</b> · {b.purpose} <StatusBadge status={b.status} /></li>)}
              </ul>
            </div>
          )}
        </Card>
      )}

      {tab === 'week' && (
        <Card className="p-4">
          {week.loading || meta.loading ? <Skeleton className="h-60" /> : week.error ? <ErrorState description={week.error} onRetry={week.reload} /> : meta.data && week.data && (
            week.data.entries.length === 0 ? <EmptyState title="No published timetable yet" description="Your timetable appears here once your HOD publishes it." />
              : <WeekGrid meta={meta.data} entries={week.data.entries} renderCell={(e) => <EntryChip e={e} showDivision={isStaff} />} />
          )}
        </Card>
      )}

      {tab === 'exams' && (
        <Card>
          <CardHeader title="Upcoming exams and duties" />
          {exams.loading ? <Skeleton className="m-5 h-24" /> : exams.error ? <ErrorState description={exams.error} onRetry={exams.reload} /> : exams.data?.length === 0
            ? <EmptyState title="No upcoming exams" />
            : (
              <ul className="divide-y divide-line">
                {exams.data?.map((x, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-3 px-5 py-3 text-[13px]">
                    <div className="flex-1"><div className="font-semibold">{x.name}</div><div className="text-ink-secondary">{x.date} · {x.startTime}–{x.endTime}</div></div>
                    <div>Room <b>{x.roomCode}</b>{x.isInvigilation ? ' · Invigilation duty' : ` · Row ${x.rowNo}, seat ${x.colNo}`}</div>
                  </li>
                ))}
              </ul>
            )}
        </Card>
      )}

      {can('assistant.use') && <AssistantCard />}
      {mark && <MarkDialog lecture={mark} onClose={() => setMark(null)} onDone={() => { setMark(null); day.reload() }} />}
      {substitute && <SubstituteDialog lecture={substitute} onClose={() => setSubstitute(null)} onDone={() => { setSubstitute(null); day.reload() }} />}
    </div>
  )
}

function MarkDialog({ lecture, onClose, onDone }: { lecture: DayLecture; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [status, setStatus] = useState<'COMPLETED' | 'CANCELLED' | 'RESCHEDULED'>((lecture.logStatus as 'COMPLETED') ?? 'COMPLETED')
  const [remarks, setRemarks] = useState(lecture.logRemarks ?? '')
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      await acadApi.markLecture({ date: lecture.date, timeSlotId: lecture.timeSlotId, divisionId: lecture.divisionId, status, remarks: remarks || undefined })
      toast.success('Lecture marked.')
      onDone()
    } catch (e) { toast.error(errorMessage(e, 'The lecture could not be marked.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={`Mark ${lecture.subjectCode} · ${lecture.division}`} description={`${lecture.date}, ${lecture.slotLabel}. Lectures can be marked or changed for 7 days.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => void save()}>Save</Button></>}>
      <div className="flex flex-col gap-3">
        <Field label="Status">
          <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option><option value="RESCHEDULED">Rescheduled</option>
          </select>
        </Field>
        <Field label={status === 'COMPLETED' ? 'Topic covered (optional)' : 'Reason (students are notified)'}>
          <textarea className={`${inputCls} h-20 py-2`} maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  )
}

function SubstituteDialog({ lecture, onClose, onDone }: { lecture: DayLecture; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const list = useLoader(() => acadApi.candidates(lecture.date, lecture.timeSlotId, lecture.divisionId), [lecture], 'Unable to find substitutes.')
  const [pick, setPick] = useState<Candidate | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  async function send() {
    if (!pick) return
    setBusy(true)
    try {
      const r = await acadApi.requestSubstitution({ date: lecture.date, timeSlotId: lecture.timeSlotId, divisionId: lecture.divisionId, substituteEmployeeId: pick.employeeId, reason })
      toast.success(`Request ${r.code} sent to ${pick.name}.`)
      onDone()
    } catch (e) { toast.error(errorMessage(e, 'The request could not be sent.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} size="lg" title={`Find a substitute · ${lecture.subjectCode} ${lecture.division}`}
      description="Ranked by subject expertise (40), availability (30), low workload that day (20) and same department (10). The substitute accepts, then the HOD approves."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!pick || !reason.trim()} onClick={() => void send()}>Send request</Button></>}>
      {list.loading ? <Skeleton className="h-32" /> : list.error ? <ErrorState description={list.error} /> : list.data?.candidates.length === 0
        ? <EmptyState title="Nobody is free in this period" description="Ask the coordinator to move the lecture, or create an online class." />
        : (
          <div className="flex flex-col gap-3">
            <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto">
              {list.data?.candidates.map((c) => (
                <li key={c.employeeId}>
                  <label className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 ${pick?.employeeId === c.employeeId ? 'border-brand-500 bg-brand-50' : 'border-line'}`}>
                    <input type="radio" name="cand" checked={pick?.employeeId === c.employeeId} onChange={() => setPick(c)} />
                    <div className="flex-1 text-[13px]"><div className="font-semibold">{c.name}</div><div className="text-ink-secondary">{c.department} · {c.lecturesThatDay} lecture(s) that day</div></div>
                    <div className="text-right text-[12px]"><div className="text-[15px] font-bold">{c.score}</div>
                      <div className="text-ink-tertiary">E{c.breakdown.expertise} A{c.breakdown.availability} W{c.breakdown.workload} D{c.breakdown.department}</div></div>
                  </label>
                </li>
              ))}
            </ul>
            <Field label="Reason"><input className={inputCls} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. On leave, conference" /></Field>
          </div>
        )}
    </Dialog>
  )
}

function AssistantCard() {
  const status = useLoader(() => acadApi.assistantStatus(), [], '')
  const [q, setQ] = useState('')
  const [answer, setAnswer] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  if (!status.data?.enabled) return null
  async function ask() {
    setBusy(true)
    try { setAnswer((await acadApi.ask(q)).answer) } catch (e) { toast.error(errorMessage(e, 'The assistant did not answer.')) } finally { setBusy(false) }
  }
  return (
    <Card>
      <CardHeader title="Ask the assistant" subtitle="Runs on the college's own server (Ollama). It only sees your timetable and current notices." />
      <div className="flex gap-2 px-5 pb-4">
        <input className={`${inputCls} flex-1`} value={q} maxLength={500} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Where is my next lecture?" onKeyDown={(e) => e.key === 'Enter' && q.trim() && void ask()} />
        <Button leftIcon={<Sparkles className="size-4" />} loading={busy} disabled={!q.trim()} onClick={() => void ask()}>Ask</Button>
      </div>
      {answer && <p className="whitespace-pre-wrap px-5 pb-5 text-[13px]">{answer}</p>}
    </Card>
  )
}
