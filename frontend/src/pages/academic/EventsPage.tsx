import { useMemo, useState } from 'react'
import { CalendarDays, Check, ChevronLeft, ChevronRight, ImagePlus, Images, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { todayYmd } from '../../api/academic'
import { svcApi, type CampusEvent, type EventInput } from '../../api/services'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs } from '../../components/ui/Data'
import { Alert, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { cn } from '../../lib/cn'
import { useLoader } from '../../lib/useLoader'
import { Field, inputCls, StaffSelect, StatusBadge, useAcadMeta } from './shared'

const CATEGORIES = ['CULTURAL', 'TECHNICAL', 'SEMINAR', 'WORKSHOP', 'SPORTS', 'GUEST_LECTURE', 'MEETING', 'OTHER']
const label = (s: string) => s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** /academic/events — college events calendar, event requests with HOD approval (books the venue), checklist, photos and reports. */
export default function EventsPage() {
  const { can } = useAuth()
  const [params] = useSearchParams()
  const tabs = [
    { id: 'calendar' as const, label: 'Calendar' },
    ...(can('events.request') ? [{ id: 'mine' as const, label: 'My events' }] : []),
    ...(can('events.approve') ? [{ id: 'pending' as const, label: 'Waiting for approval' }] : []),
    { id: 'gallery' as const, label: 'Gallery' },
  ]
  const [tab, setTab] = useState<'calendar' | 'mine' | 'pending' | 'gallery'>(tabs.some((t) => t.id === params.get('tab')) ? params.get('tab') as 'pending' : 'calendar')
  const [open, setOpen] = useState<string | null>(null)
  const [edit, setEdit] = useState<CampusEvent | 'new' | null>(null)
  const [version, setVersion] = useState(0)
  const refresh = () => setVersion((v) => v + 1)
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Events" description="Seminars, workshops, cultural and sports events. Requests go to the HOD; approval books the venue automatically."
        actions={can('events.request') && <Button leftIcon={<Plus className="size-4" />} onClick={() => setEdit('new')}>Request an event</Button>} />
      <Tabs idPrefix="ev" label="Events" value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'calendar' && <Calendar key={version} onOpen={setOpen} />}
      {(tab === 'mine' || tab === 'pending') && <EventList key={`${tab}-${version}`} scope={tab} onOpen={setOpen} />}
      {tab === 'gallery' && <Gallery onOpen={setOpen} />}
      {open && <EventDetail id={open} onClose={() => setOpen(null)} onEdit={(e) => { setOpen(null); setEdit(e) }} onChanged={refresh} />}
      {edit && <EventDialog ev={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh() }} />}
    </div>
  )
}

function Calendar({ onOpen }: { onOpen: (id: string) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const from = ymd(month)
  const to = ymd(new Date(month.getFullYear(), month.getMonth() + 1, 0))
  const list = useLoader(() => svcApi.events('calendar', from, to), [from, to], 'Unable to load events.')
  const byDate = useMemo(() => {
    const m = new Map<string, CampusEvent[]>()
    for (const e of list.data ?? []) m.set(e.date, [...(m.get(e.date) ?? []), e])
    return m
  }, [list.data])
  const first = (month.getDay() + 6) % 7
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const today = todayYmd()
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between">
        <Button variant="ghost" size="sm" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft className="size-4" /></Button>
        <div className="text-[15px] font-semibold">{month.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</div>
        <Button variant="ghost" size="sm" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight className="size-4" /></Button>
      </div>
      {list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : (
        <div className="grid grid-cols-7 gap-1 text-[12px]">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="px-1 pb-1 font-medium text-ink-tertiary">{d}</div>)}
          {Array.from({ length: first }, (_, k) => <div key={`b${k}`} />)}
          {Array.from({ length: days }, (_, k) => {
            const date = ymd(new Date(month.getFullYear(), month.getMonth(), k + 1))
            return (
              <div key={date} className={cn('min-h-20 rounded-md border border-line p-1', date === today && 'border-brand-500')}>
                <div className={cn('mb-1 text-right text-[11px]', date === today ? 'font-bold text-brand-700' : 'text-ink-tertiary')}>{k + 1}</div>
                {(byDate.get(date) ?? []).map((e) => (
                  <button key={e.id} type="button" onClick={() => onOpen(e.id)} title={`${e.title} · ${e.startTime}`}
                    className={cn('mb-0.5 block w-full truncate rounded px-1 py-0.5 text-left text-[11px]', e.status === 'REQUESTED' ? 'bg-amber-100 text-amber-900' : e.status === 'CANCELLED' || e.status === 'REJECTED' ? 'bg-surface-sunken text-ink-tertiary line-through' : 'bg-brand-100 text-brand-900')}>
                    {e.startTime} {e.title}
                  </button>
                ))}
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}

function EventList({ scope, onOpen }: { scope: 'mine' | 'pending'; onOpen: (id: string) => void }) {
  const list = useLoader(() => svcApi.events(scope), [scope], 'Unable to load events.')
  if (list.loading && !list.data) return <Skeleton className="h-32" />
  if (list.error) return <ErrorState description={list.error} onRetry={list.reload} />
  if (!list.data?.length) return <Card><EmptyState icon={<CalendarDays className="size-6" />} title={scope === 'pending' ? 'Nothing waiting for approval' : 'No events yet'} /></Card>
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {list.data.map((e) => (
        <Card key={e.id} className="cursor-pointer p-4 hover:shadow-md" as="article">
          <button type="button" className="w-full text-left" onClick={() => onOpen(e.id)}>
            <div className="flex items-start justify-between gap-2"><div className="font-semibold">{e.title}</div><StatusBadge status={e.status} /></div>
            <div className="mt-1 text-[13px] text-ink-secondary">{e.date} · {e.startTime}–{e.endTime} · {e.roomCode ?? e.venue}</div>
            <div className="text-[12px] text-ink-tertiary">{label(e.category)} · {e.organiser} · {e.department}{e.budget != null ? ` · budget ₹${Number(e.budget).toLocaleString('en-IN')}` : ''}</div>
          </button>
        </Card>
      ))}
    </div>
  )
}

function Gallery({ onOpen }: { onOpen: (id: string) => void }) {
  const list = useLoader(() => svcApi.gallery(), [], 'Unable to load the gallery.')
  if (list.loading && !list.data) return <Skeleton className="h-32" />
  if (list.error) return <ErrorState description={list.error} onRetry={list.reload} />
  if (!list.data?.length) return <Card><EmptyState icon={<Images className="size-6" />} title="No photos yet" description="Organisers can add photos to approved events." /></Card>
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {list.data.map((g) => (
        <button key={g.id} type="button" onClick={() => onOpen(g.id)} className="overflow-hidden rounded-lg border border-line bg-surface text-left shadow-card">
          {g.coverId && <img src={svcApi.eventPhotoUrl(g.coverId)} alt="" className="h-44 w-full object-cover" loading="lazy" />}
          <div className="p-3"><div className="font-semibold">{g.title}</div><div className="text-[12px] text-ink-tertiary">{g.date} · {g.photos} photo(s)</div></div>
        </button>
      ))}
    </div>
  )
}

function EventDetail({ id, onClose, onEdit, onChanged }: { id: string; onClose: () => void; onEdit: (e: CampusEvent) => void; onChanged: () => void }) {
  const toast = useToast()
  const d = useLoader(() => svcApi.event(id), [id], 'Unable to load the event.')
  const [task, setTask] = useState({ title: '', assignee: '', assigneeName: '', due: '' })
  const [report, setReport] = useState({ attendees: '', spend: '', summary: '' })
  const [busy, setBusy] = useState(false)
  async function act(f: () => Promise<unknown>, msg: string, close = false) {
    setBusy(true)
    try { await f(); toast.success(msg); onChanged(); if (close) onClose(); else d.reload() } catch (e) { toast.error(errorMessage(e, 'That did not work.')) } finally { setBusy(false) }
  }
  const x = d.data
  const e = x?.e
  return (
    <Dialog open onClose={onClose} size="lg" variant="drawer" title={e?.title ?? 'Event'} description={e ? `${label(e.category)} · ${e.department} · organised by ${e.organiser}` : undefined}>
      {d.loading && !x ? <Skeleton className="h-48" /> : d.error || !x || !e ? <ErrorState description={d.error ?? ''} onRetry={d.reload} /> : (
        <div className="flex flex-col gap-5 text-[13px]">
          <div className="flex flex-wrap items-center gap-2"><StatusBadge status={e.status} /><span>{e.date} · {e.startTime}–{e.endTime} · {e.roomCode ? `${e.roomCode} (${e.roomName})` : e.venue}</span></div>
          {e.description && <p className="whitespace-pre-wrap">{e.description}</p>}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div><div className="text-ink-tertiary">Audience</div>{label(e.audience)}</div>
            <div><div className="text-ink-tertiary">Expected</div>{e.expectedAttendees ?? '—'}</div>
            <div><div className="text-ink-tertiary">Budget</div>{e.budget != null ? `₹${Number(e.budget).toLocaleString('en-IN')}` : '—'}</div>
            <div><div className="text-ink-tertiary">Checklist</div>{e.tasksDone}/{e.tasks} done</div>
          </div>
          {e.decisionComment && <Alert tone={e.status === 'REJECTED' ? 'danger' : 'info'} title="HOD comment">{e.decisionComment}</Alert>}
          <div className="flex flex-wrap gap-2">
            {x.canApprove && e.status === 'REQUESTED' && <>
              <Button loading={busy} onClick={() => void act(() => svcApi.eventAction(id, 'approve'), 'Event approved and venue booked.')}>Approve & book venue</Button>
              <Button variant="secondary" disabled={busy} onClick={() => { const c = window.prompt('Why is it not approved?'); if (c?.trim()) void act(() => svcApi.eventAction(id, 'reject', c), 'Event rejected.') }}>Reject</Button>
            </>}
            {x.canEdit && (e.status === 'REQUESTED' || e.status === 'REJECTED') && <Button variant="secondary" leftIcon={<Pencil className="size-4" />} onClick={() => onEdit(e)}>Edit{e.status === 'REJECTED' ? ' & resubmit' : ''}</Button>}
            {x.canEdit && (e.status === 'REQUESTED' || e.status === 'APPROVED') && <Button variant="ghost" disabled={busy} onClick={() => window.confirm('Cancel this event? The venue booking is released.') && void act(() => svcApi.eventAction(id, 'cancel'), 'Event cancelled.', true)}>Cancel event</Button>}
          </div>

          {(e.status === 'APPROVED' || e.status === 'REQUESTED' || e.status === 'COMPLETED') && (
            <Card>
              <CardHeader title="Checklist" />
              <ul className="flex flex-col gap-1 px-5 pb-3">
                {x.tasks.length === 0 && <li className="text-ink-tertiary">No tasks yet.</li>}
                {x.tasks.map((t) => (
                  <li key={t.id} className="flex items-center gap-2">
                    <button type="button" aria-label={t.done ? 'Mark not done' : 'Mark done'} onClick={() => void act(() => svcApi.toggleEventTask(t.id), 'Updated.')}
                      className={cn('flex size-5 items-center justify-center rounded border', t.done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-line')}>{t.done && <Check className="size-3.5" />}</button>
                    <span className={cn('flex-1', t.done && 'text-ink-tertiary line-through')}>{t.title}</span>
                    <span className="text-[12px] text-ink-tertiary">{t.assignee ?? ''}{t.dueDate ? ` · by ${t.dueDate}` : ''}</span>
                    {x.canEdit && <button type="button" aria-label="Delete task" onClick={() => void act(() => svcApi.deleteEventTask(t.id), 'Task removed.')}><X className="size-4 text-ink-tertiary" /></button>}
                  </li>
                ))}
              </ul>
              {x.canEdit && e.status !== 'COMPLETED' && (
                <div className="grid gap-2 border-t border-line p-4 sm:grid-cols-2">
                  <Field label="New task"><input className={inputCls} maxLength={200} value={task.title} onChange={(ev) => setTask({ ...task, title: ev.target.value })} placeholder="Arrange sound system" /></Field>
                  <Field label="Due (optional)"><input type="date" className={inputCls} value={task.due} onChange={(ev) => setTask({ ...task, due: ev.target.value })} /></Field>
                  <div className="sm:col-span-2"><StaffSelect label="Assign to (optional)" value={task.assignee} initialName={task.assigneeName} onChange={(i, n) => setTask({ ...task, assignee: i, assigneeName: n })} /></div>
                  <div><Button size="sm" disabled={!task.title.trim()} onClick={() => void act(() => svcApi.addEventTask(id, { title: task.title, assigneeEmployeeId: task.assignee || null, dueDate: task.due || null }).then(() => setTask({ title: '', assignee: '', assigneeName: '', due: '' })), 'Task added.')}>Add task</Button></div>
                </div>
              )}
            </Card>
          )}

          {(e.status === 'APPROVED' || e.status === 'COMPLETED') && (
            <Card>
              <CardHeader title="Photos" action={x.canEdit && (
                <label className="inline-flex cursor-pointer items-center gap-1 text-[13px] font-medium text-brand-700"><ImagePlus className="size-4" /> Add photo
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(ev) => {
                    const file = ev.target.files?.[0]; ev.target.value = ''
                    if (!file) return
                    const form = new FormData(); form.set('file', file)
                    void act(() => svcApi.uploadEventPhoto(id, form), 'Photo added.')
                  }} />
                </label>
              )} />
              {x.photos.length === 0 ? <p className="px-5 pb-4 text-ink-tertiary">No photos yet.</p> : (
                <div className="grid grid-cols-2 gap-2 px-5 pb-5 sm:grid-cols-3">
                  {x.photos.map((p) => (
                    <figure key={p.id} className="relative">
                      <a href={svcApi.eventPhotoUrl(p.id)} target="_blank" rel="noreferrer"><img src={svcApi.eventPhotoUrl(p.id)} alt={p.caption ?? p.fileName} className="h-28 w-full rounded-md object-cover" loading="lazy" /></a>
                      {x.canEdit && <button type="button" aria-label="Delete photo" className="absolute top-1 right-1 rounded bg-white/90 p-1" onClick={() => void act(() => svcApi.deleteEventPhoto(p.id), 'Photo removed.')}><Trash2 className="size-3.5" /></button>}
                    </figure>
                  ))}
                </div>
              )}
            </Card>
          )}

          {e.status === 'COMPLETED' && (
            <Card className="p-4"><b>Event report</b><div className="mt-1">Attended: {e.actualAttendees ?? '—'} · Spent: {e.actualSpend != null ? `₹${Number(e.actualSpend).toLocaleString('en-IN')}` : '—'}</div>{e.reportSummary && <p className="mt-2 whitespace-pre-wrap">{e.reportSummary}</p>}</Card>
          )}
          {x.canEdit && e.status === 'APPROVED' && e.date <= todayYmd() && (
            <Card className="p-4">
              <b>File the event report</b>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <Field label="People who attended"><input type="number" min={0} className={inputCls} value={report.attendees} onChange={(ev) => setReport({ ...report, attendees: ev.target.value })} /></Field>
                <Field label="Amount spent (₹)"><input type="number" min={0} className={inputCls} value={report.spend} onChange={(ev) => setReport({ ...report, spend: ev.target.value })} /></Field>
                <div className="sm:col-span-2"><Field label="Summary"><textarea className={`${inputCls} h-24 py-2`} maxLength={2000} value={report.summary} onChange={(ev) => setReport({ ...report, summary: ev.target.value })} /></Field></div>
              </div>
              <Button className="mt-3" size="sm" loading={busy} onClick={() => void act(() => svcApi.completeEvent(id, { actualAttendees: report.attendees ? Number(report.attendees) : null, actualSpend: report.spend ? Number(report.spend) : null, reportSummary: report.summary }), 'Report filed.')}>Mark completed</Button>
            </Card>
          )}
        </div>
      )}
    </Dialog>
  )
}

function EventDialog({ ev, onClose, onSaved }: { ev: CampusEvent | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const meta = useAcadMeta()
  const [f, setF] = useState<EventInput>({
    title: ev?.title ?? '', description: ev?.description ?? '', category: ev?.category ?? 'SEMINAR', roomId: ev?.roomId ?? null, venue: ev?.venue ?? '',
    date: ev?.date ?? todayYmd(), startTime: ev?.startTime ?? '10:00', endTime: ev?.endTime ?? '12:00', expectedAttendees: ev?.expectedAttendees ?? null, budget: ev?.budget ?? null, audience: ev?.audience ?? 'COLLEGE',
  })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try { await svcApi.saveEvent(ev?.id ?? null, { ...f, venue: f.roomId ? undefined : f.venue }); toast.success(ev ? 'Event updated and sent for approval.' : 'Event request sent to your HOD.'); onSaved() }
    catch (e) { toast.error(errorMessage(e, 'The event was not saved.')) } finally { setBusy(false) }
  }
  const room = meta.data?.rooms.find((r) => r.id === f.roomId)
  return (
    <Dialog open onClose={onClose} size="lg" title={ev ? 'Edit event' : 'Request an event'} description="The venue is checked now and booked when the HOD approves."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.title.trim() || (!f.roomId && !f.venue?.trim())} onClick={() => void save()}>{ev ? 'Save & resubmit' : 'Send request'}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Title"><input className={inputCls} maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
        <Field label="Category"><select className={inputCls} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
        <Field label="Who can see it"><select className={inputCls} value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })}><option value="COLLEGE">Whole college</option><option value="DEPARTMENT">My department</option><option value="INVITED">Organisers only</option></select></Field>
        <Field label="Date"><input type="date" className={inputCls} min={todayYmd()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Start"><input type="time" className={inputCls} value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
          <Field label="End"><input type="time" className={inputCls} value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        </div>
        <Field label="College room"><select className={inputCls} value={f.roomId ?? 0} onChange={(e) => setF({ ...f, roomId: Number(e.target.value) || null })}><option value={0}>Not in a college room</option>{meta.data?.rooms.filter((r) => r.status === 'ACTIVE').map((r) => <option key={r.id} value={r.id}>{r.code} — {r.name} ({r.capacity})</option>)}</select></Field>
        {!f.roomId ? <Field label="Venue"><input className={inputCls} maxLength={150} value={f.venue ?? ''} onChange={(e) => setF({ ...f, venue: e.target.value })} placeholder="Ground, off-campus venue…" /></Field> : <div className="self-end pb-2 text-[12px] text-ink-tertiary">Seats {room?.capacity}</div>}
        <Field label="Expected attendees"><input type="number" min={0} className={inputCls} value={f.expectedAttendees ?? ''} onChange={(e) => setF({ ...f, expectedAttendees: e.target.value ? Number(e.target.value) : null })} /></Field>
        <Field label="Budget (₹, optional)"><input type="number" min={0} className={inputCls} value={f.budget ?? ''} onChange={(e) => setF({ ...f, budget: e.target.value ? Number(e.target.value) : null })} /></Field>
        <div className="sm:col-span-2"><Field label="Description"><textarea className={`${inputCls} h-24 py-2`} maxLength={2000} value={f.description ?? ''} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
      </div>
    </Dialog>
  )
}
