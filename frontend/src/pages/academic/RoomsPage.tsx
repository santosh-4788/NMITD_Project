import { useState } from 'react'
import { Search, Video } from 'lucide-react'
import { acadApi, todayYmd, type FreeRoom } from '../../api/academic'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { useLoader } from '../../lib/useLoader'
import { OnlineClassDialog } from './OnlineClassDialog'
import { Field, inputCls, StatusBadge, useAcadMeta } from './shared'

/** /academic/rooms — find a free room, book it (special rooms need approval), or create an online class when none is free. */
export function RoomsPage() {
  const { can } = useAuth()
  const toast = useToast()
  const meta = useAcadMeta()
  const [tab, setTab] = useState<'find' | 'mine' | 'approvals'>('find')
  const [q, setQ] = useState({ date: todayYmd(), start: '', end: '', capacity: '', facility: '', roomType: '' })
  const [result, setResult] = useState<{ holiday: string | null; rooms: FreeRoom[] } | null>(null)
  const [searching, setSearching] = useState(false)
  const [book, setBook] = useState<FreeRoom | null>(null)
  const [online, setOnline] = useState(false)
  const mine = useLoader(() => acadApi.bookings(), [], 'Unable to load bookings.')
  const pending = useLoader(() => (can('rooms.approve') ? acadApi.bookings('all', 'PENDING') : Promise.resolve([])), [], 'Unable to load approvals.')

  async function search() {
    setSearching(true)
    try {
      setResult(await acadApi.searchRooms({ date: q.date, start: q.start, end: q.end, capacity: q.capacity ? Number(q.capacity) : undefined, facility: q.facility || undefined, roomType: q.roomType || undefined }))
    } catch (e) { toast.error(errorMessage(e, 'The search failed.')) } finally { setSearching(false) }
  }
  async function act(f: () => Promise<unknown>, ok: string) {
    try { await f(); toast.success(ok); mine.reload(); pending.reload() } catch (e) { toast.error(errorMessage(e, 'The action failed.')) }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Rooms & booking" description="Search free rooms for a date and time. A room cannot be booked twice: the server checks every booking against bookings and timetable lectures." />
      <Tabs idPrefix="rooms" label="Rooms" value={tab} onChange={setTab}
        tabs={[{ id: 'find', label: 'Find a room' }, { id: 'mine', label: 'My bookings' }, ...(can('rooms.approve') ? [{ id: 'approvals' as const, label: `Approvals${pending.data?.length ? ` (${pending.data.length})` : ''}` }] : [])]} />

      {tab === 'find' && (
        <>
          <Card className="grid gap-3 p-4 sm:grid-cols-3 lg:grid-cols-7">
            <Field label="Date"><input type="date" className={inputCls} value={q.date} onChange={(e) => setQ({ ...q, date: e.target.value })} /></Field>
            <Field label="From"><input type="time" className={inputCls} value={q.start} onChange={(e) => setQ({ ...q, start: e.target.value })} /></Field>
            <Field label="To"><input type="time" className={inputCls} value={q.end} onChange={(e) => setQ({ ...q, end: e.target.value })} /></Field>
            <Field label="Seats (min)"><input type="number" min={1} className={inputCls} value={q.capacity} onChange={(e) => setQ({ ...q, capacity: e.target.value })} /></Field>
            <Field label="Facility">
              <select className={inputCls} value={q.facility} onChange={(e) => setQ({ ...q, facility: e.target.value })}>
                <option value="">Any</option>{meta.data?.facilities.map((f) => <option key={f.code} value={f.code}>{f.name}</option>)}
              </select>
            </Field>
            <Field label="Type">
              <select className={inputCls} value={q.roomType} onChange={(e) => setQ({ ...q, roomType: e.target.value })}>
                <option value="">Any</option><option value="CLASSROOM">Classroom</option><option value="LAB">Lab</option><option value="SEMINAR">Seminar room</option><option value="HALL">Hall</option>
              </select>
            </Field>
            <div className="flex items-end"><Button fullWidth leftIcon={<Search className="size-4" />} loading={searching} disabled={!q.date || !q.start || !q.end} onClick={() => void search()}>Search</Button></div>
          </Card>
          {result && (
            <Card>
              {result.holiday && <div className="p-4"><Alert tone="warning" title="Holiday">{result.holiday}</Alert></div>}
              {result.rooms.length === 0 ? (
                <EmptyState icon={<Video className="size-6" />} title="No room is free at that time"
                  description="Hold the class online instead: students get an invitation card in their class channel."
                  action={meta.data && <Button leftIcon={<Video className="size-4" />} onClick={() => setOnline(true)}>Create online class</Button>} />
              ) : (
                <div className={table.wrap}>
                  <table className={table.table}>
                    <thead><tr><th className={table.th}>Room</th><th className={table.th}>Type</th><th className={table.th}>Seats</th><th className={table.th}>Facilities</th><th className={table.th} /></tr></thead>
                    <tbody>
                      {result.rooms.map((r) => (
                        <tr key={r.id} className={table.row}>
                          <td className={table.td}><b>{r.code}</b> {r.name}{r.floor ? ` · ${r.floor} floor` : ''}</td>
                          <td className={table.td}>{r.roomType.toLowerCase()}</td>
                          <td className={table.td}>{r.capacity}</td>
                          <td className={table.td}>{r.facilities.join(', ') || '—'}</td>
                          <td className={table.td}>
                            {r.requiresApproval && <Badge tone="warning" className="mr-2">Needs approval</Badge>}
                            {can('rooms.book') && <Button size="sm" onClick={() => setBook(r)}>Book</Button>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {result.rooms.length > 0 && meta.data && <div className="border-t border-line p-3 text-right"><Button variant="ghost" size="sm" leftIcon={<Video className="size-4" />} onClick={() => setOnline(true)}>Or hold it online</Button></div>}
            </Card>
          )}
        </>
      )}

      {tab === 'mine' && (
        <BookingTable loading={mine.loading} error={mine.error} rows={mine.data ?? []} reload={mine.reload}
          actions={(b) => (b.status === 'PENDING' || b.status === 'APPROVED') && b.date >= todayYmd() ? <Button size="sm" variant="secondary" onClick={() => void act(() => acadApi.cancelBooking(b.id), 'Booking cancelled.')}>Cancel</Button> : null} />
      )}
      {tab === 'approvals' && (
        <BookingTable loading={pending.loading} error={pending.error} rows={pending.data ?? []} reload={pending.reload}
          actions={(b) => (
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void act(() => acadApi.decideBooking(b.id, 'approve'), 'Approved.')}>Approve</Button>
              <Button size="sm" variant="danger" onClick={() => { const c = window.prompt('Reason for rejecting?'); if (c) void act(() => acadApi.decideBooking(b.id, 'reject', c), 'Rejected.') }}>Reject</Button>
            </div>
          )} />
      )}

      {book && meta.data && <BookDialog room={book} q={q} divisions={meta.data.divisions.map((d) => ({ id: d.id, label: d.label }))} onClose={() => setBook(null)} onDone={(s) => { setBook(null); toast.success(s === 'PENDING' ? 'Requested. An approver has been notified.' : 'Room booked.'); mine.reload(); void search() }} />}
      {online && meta.data && <OnlineClassDialog open meta={meta.data} initial={{ date: q.date, startTime: q.start, endTime: q.end }} onClose={() => setOnline(false)} />}
    </div>
  )
}

function BookingTable({ rows, loading, error, reload, actions }: { rows: Awaited<ReturnType<typeof acadApi.bookings>>; loading: boolean; error: string | null; reload: () => void; actions: (b: Awaited<ReturnType<typeof acadApi.bookings>>[number]) => React.ReactNode }) {
  if (loading && rows.length === 0) return <Skeleton className="h-40" />
  if (error) return <ErrorState description={error} onRetry={reload} />
  if (rows.length === 0) return <Card><EmptyState title="No bookings" /></Card>
  return (
    <Card>
      <CardHeader title={`${rows.length} booking(s)`} />
      <div className={table.wrap}>
        <table className={table.table}>
          <thead><tr><th className={table.th}>When</th><th className={table.th}>Room</th><th className={table.th}>Purpose</th><th className={table.th}>By</th><th className={table.th}>Status</th><th className={table.th} /></tr></thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id} className={table.row}>
                <td className={table.td}>{b.date} {b.startTime}–{b.endTime}</td>
                <td className={table.td}><b>{b.roomCode}</b></td>
                <td className={table.td}>{b.purpose}{b.division ? ` · ${b.division}` : ''}{b.decisionComment ? <div className="text-[12px] text-ink-tertiary">{b.decisionComment}</div> : null}</td>
                <td className={table.td}>{b.bookedBy}</td>
                <td className={table.td}><StatusBadge status={b.status} /></td>
                <td className={table.td}>{actions(b)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function BookDialog({ room, q, divisions, onClose, onDone }: { room: FreeRoom; q: { date: string; start: string; end: string }; divisions: { id: number; label: string }[]; onClose: () => void; onDone: (status: string) => void }) {
  const toast = useToast()
  const [purpose, setPurpose] = useState('')
  const [divisionId, setDivisionId] = useState(0)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try { onDone((await acadApi.book({ roomId: room.id, date: q.date, startTime: q.start, endTime: q.end, purpose, divisionId: divisionId || null })).status) }
    catch (e) { toast.error(errorMessage(e, 'The room could not be booked.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={`Book ${room.code}`} description={`${q.date}, ${q.start}–${q.end}${room.requiresApproval ? ' · needs approval' : ''}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!purpose.trim()} onClick={() => void save()}>{room.requiresApproval ? 'Request' : 'Book'}</Button></>}>
      <div className="flex flex-col gap-3">
        <Field label="Purpose"><input className={inputCls} maxLength={200} value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. Extra lecture, guest talk" /></Field>
        <Field label="For class (students are told about the room)">
          <select className={inputCls} value={divisionId} onChange={(e) => setDivisionId(Number(e.target.value))}>
            <option value={0}>—</option>{divisions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </Field>
      </div>
    </Dialog>
  )
}
