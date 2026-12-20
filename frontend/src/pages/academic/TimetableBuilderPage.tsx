import { useEffect, useMemo, useState } from 'react'
import { Plus, Send, Wand2 } from 'lucide-react'
import { acadApi, DAY_NAMES, type AcadMeta, type AllocationResult, type Conflict, type TimetableEntry } from '../../api/academic'
import { ApiError, errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { Alert, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { useLoader } from '../../lib/useLoader'
import { currentTerm, EntryChip, Field, inputCls, StaffSelect, StatusBadge, useAcadMeta, WeekGrid } from './shared'

type CellEdit = { day: number; slotId: number; entry?: TimetableEntry }

/** /academic/timetable — build, check, submit, approve and publish class timetables; auto-allocate drafts; view by faculty or room. */
export function TimetableBuilderPage() {
  const { can } = useAuth()
  const toast = useToast()
  const meta = useAcadMeta()
  const [tab, setTab] = useState<'build' | 'faculty' | 'room'>('build')
  const [termId, setTermId] = useState(0)
  const [divisionId, setDivisionId] = useState(0)
  const [ttId, setTtId] = useState(0)
  const [edit, setEdit] = useState<CellEdit | null>(null)
  const [alloc, setAlloc] = useState<AllocationResult | null>(null)
  const [allocOpen, setAllocOpen] = useState(false)
  const [reject, setReject] = useState(false)

  useEffect(() => {
    if (meta.data && !termId) setTermId(currentTerm(meta.data)?.id ?? 0)
    if (meta.data && !divisionId && meta.data.divisions[0]) setDivisionId(meta.data.divisions[0].id)
  }, [meta.data, termId, divisionId])

  const versions = useLoader(() => (termId && divisionId ? acadApi.timetables(termId, divisionId) : Promise.resolve([])), [termId, divisionId], 'Unable to load versions.')
  useEffect(() => {
    if (versions.data) setTtId(versions.data.find((v) => v.status !== 'SUPERSEDED')?.id ?? versions.data[0]?.id ?? 0)
  }, [versions.data])
  const detail = useLoader(() => (ttId ? acadApi.timetable(ttId) : Promise.resolve(null)), [ttId], 'Unable to load the timetable.')
  const tt = detail.data?.timetable
  const editable = tt?.status === 'DRAFT' || tt?.status === 'REJECTED'
  const conflictIds = useMemo(() => new Set(detail.data?.conflicts.map((c) => c.entryId)), [detail.data])

  async function run(f: () => Promise<unknown>, ok: string) {
    try { await f(); toast.success(ok); versions.reload(); detail.reload() } catch (e) {
      const list = e instanceof ApiError ? (e.details.conflicts as Conflict[] | undefined) : undefined
      toast.error(list?.length ? `${errorMessage(e, '')} ${list.map((c) => c.message).join(' ')}` : errorMessage(e, 'The action failed.'))
    }
  }

  if (meta.loading && !meta.data) return <Skeleton className="h-96" />
  if (meta.error || !meta.data) return <ErrorState description={meta.error ?? ''} onRetry={meta.reload} />
  const m = meta.data

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Timetable"
        description="Drafts are checked for clashes as you build. Submit for HOD approval; publishing replaces the previous version and notifies the class and its faculty."
        actions={can('timetable.edit') && <Button leftIcon={<Wand2 className="size-4" />} onClick={() => setAllocOpen(true)}>Auto-allocate</Button>}
      />
      <Tabs idPrefix="ttb" label="Timetable views" value={tab} onChange={setTab} tabs={[{ id: 'build', label: 'By class' }, { id: 'faculty', label: 'By faculty' }, { id: 'room', label: 'By room' }]} />
      {tab === 'build' && (
        <>
          <Card className="flex flex-wrap items-end gap-3 p-4">
            <Field label="Term">
              <select className={inputCls} value={termId} onChange={(e) => setTermId(Number(e.target.value))}>
                {m.terms.map((t) => <option key={t.id} value={t.id}>{t.yearCode} {t.name}{t.isCurrent ? ' (current)' : ''}</option>)}
              </select>
            </Field>
            <Field label="Class">
              <select className={inputCls} value={divisionId} onChange={(e) => setDivisionId(Number(e.target.value))}>
                {m.divisions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            </Field>
            <Field label="Version">
              <select className={inputCls} value={ttId} onChange={(e) => setTtId(Number(e.target.value))}>
                {(versions.data ?? []).map((v) => <option key={v.id} value={v.id}>v{v.version} · {v.status.toLowerCase()} · {v.entryCount} lectures</option>)}
                {versions.data?.length === 0 && <option value={0}>No versions yet</option>}
              </select>
            </Field>
            {can('timetable.edit') && <Button variant="secondary" leftIcon={<Plus className="size-4" />} onClick={() => void run(async () => setTtId((await acadApi.newTimetable(termId, divisionId)).id), 'New draft created (copied from the published version).')}>New version</Button>}
            <div className="ml-auto flex items-center gap-2">
              {tt && <StatusBadge status={tt.status} />}
              {editable && can('timetable.edit') && <Button leftIcon={<Send className="size-4" />} onClick={() => void run(() => acadApi.transition(ttId, 'submit'), 'Submitted for approval.')}>Submit</Button>}
              {tt?.status === 'SUBMITTED' && can('timetable.approve') && (
                <>
                  <Button variant="danger" onClick={() => setReject(true)}>Reject</Button>
                  <Button onClick={() => void run(() => acadApi.transition(ttId, 'approve'), 'Published. The class and faculty were notified.')}>Approve & publish</Button>
                </>
              )}
            </div>
          </Card>
          {tt?.reviewComment && <Alert tone={tt.status === 'REJECTED' ? 'danger' : 'info'} title="Review comment">{tt.reviewComment}</Alert>}
          {detail.data && detail.data.conflicts.length > 0 && (
            <Alert tone="warning" title={`${detail.data.conflicts.length} lecture(s) with warnings`}>
              {detail.data.conflicts.slice(0, 5).map((c) => <div key={c.entryId}>{c.conflicts.map((x) => x.message).join(' ')}</div>)}
            </Alert>
          )}
          <Card className="p-4">
            {!ttId ? <EmptyState title="No timetable for this class yet" description="Create a version, or run auto-allocation." />
              : detail.loading && !detail.data ? <Skeleton className="h-60" />
              : detail.error ? <ErrorState description={detail.error} onRetry={detail.reload} />
              : detail.data && (
                <WeekGrid
                  meta={m}
                  entries={detail.data.entries}
                  renderCell={(e) => <EntryChip e={e} warn={conflictIds.has(e.id)} onClick={editable && can('timetable.edit') ? () => setEdit({ day: e.dayOfWeek, slotId: e.timeSlotId, entry: e }) : undefined} />}
                  onEmpty={editable && can('timetable.edit') ? (day, slotId) => setEdit({ day, slotId }) : undefined}
                />
              )}
          </Card>
        </>
      )}
      {tab === 'faculty' && <FacultyView m={m} termId={termId} />}
      {tab === 'room' && <RoomView m={m} termId={termId} />}

      {edit && tt && <CellDialog m={m} termId={termId} ttId={ttId} edit={edit} divisionId={tt.divisionId} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); detail.reload(); versions.reload() }} />}
      {reject && <RejectDialog onClose={() => setReject(false)} onReject={(c) => { setReject(false); void run(() => acadApi.transition(ttId, 'reject', c), 'Rejected. The coordinator was notified.') }} />}
      <AllocateDialog open={allocOpen} onClose={() => setAllocOpen(false)} termId={termId} result={alloc} onResult={(r) => { setAlloc(r); versions.reload() }} />
    </div>
  )
}

function FacultyView({ m, termId }: { m: AcadMeta; termId: number }) {
    const [emp, setEmp] = useState({ id: '', name: '' })
    const v = useLoader(() => (emp.id ? acadApi.view({ employeeId: emp.id, termId }) : Promise.resolve(null)), [emp.id, termId], 'Unable to load.')
    return (
      <Card className="flex flex-col gap-4 p-4">
        <div className="max-w-sm"><StaffSelect label="Faculty" value={emp.id} initialName={emp.name} onChange={(id, name) => setEmp({ id, name })} /></div>
        {v.data && <WeekGrid meta={m} entries={v.data.entries} renderCell={(e) => <EntryChip e={e} showDivision />} />}
      </Card>
    )
  }

function RoomView({ m, termId }: { m: AcadMeta; termId: number }) {
    const [roomId, setRoomId] = useState(m.rooms[0]?.id ?? 0)
    const v = useLoader(() => (roomId ? acadApi.view({ roomId, termId }) : Promise.resolve(null)), [roomId, termId], 'Unable to load.')
    return (
      <Card className="flex flex-col gap-4 p-4">
        <Field label="Room">
          <select className={`${inputCls} max-w-xs`} value={roomId} onChange={(e) => setRoomId(Number(e.target.value))}>
            {m.rooms.map((r) => <option key={r.id} value={r.id}>{r.code} — {r.name} ({r.capacity})</option>)}
          </select>
        </Field>
        {v.data && <WeekGrid meta={m} entries={v.data.entries} renderCell={(e) => <EntryChip e={e} showDivision />} />}
      </Card>
    )
  }

function CellDialog({ m, termId, ttId, edit, divisionId, onClose, onSaved }: { m: AcadMeta; termId: number; ttId: number; edit: CellEdit; divisionId: number; onClose: () => void; onSaved: () => void }) {
    const toast = useToast()
    const division = m.divisions.find((d) => d.id === divisionId)
    const subjects = m.subjects.filter((s) => division && s.courseId === division.courseId && s.yearOfStudy === division.yearOfStudy)
    const assignments = useLoader(() => acadApi.assignments(termId, divisionId), [termId, divisionId], '')
    const [f, setF] = useState({ subjectId: edit.entry?.subjectId ?? 0, employeeId: edit.entry?.employeeId ?? '', employeeName: edit.entry?.facultyName ?? '', roomId: edit.entry?.roomId ?? 0, isOnline: edit.entry?.isOnline ?? false })
    const [conflicts, setConflicts] = useState<Conflict[]>([])
    const [busy, setBusy] = useState(false)
    const slot = m.timeSlots.find((s) => s.id === edit.slotId)
    const body = { dayOfWeek: edit.day, timeSlotId: edit.slotId, subjectId: f.subjectId, employeeId: f.employeeId, roomId: f.isOnline ? null : f.roomId || null, isOnline: f.isOnline }

    useEffect(() => {
      if (!f.subjectId || !f.employeeId) return setConflicts([])
      let live = true
      acadApi.checkEntry(ttId, body).then((r) => live && setConflicts(r.conflicts)).catch(() => undefined)
      return () => { live = false }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [f.subjectId, f.employeeId, f.roomId, f.isOnline])

    function pickSubject(id: number) {
      const a = assignments.data?.find((x) => x.subjectId === id)
      setF({ ...f, subjectId: id, employeeId: a?.employeeId ?? f.employeeId, employeeName: a?.facultyName ?? f.employeeName })
    }
    async function save(force = false) {
      setBusy(true)
      try { await acadApi.saveEntry(ttId, { ...body, force }); onSaved() } catch (e) {
        const list = e instanceof ApiError ? (e.details.conflicts as Conflict[] | undefined) : undefined
        if (list) setConflicts(list); else toast.error(errorMessage(e, 'The lecture could not be saved.'))
      } finally { setBusy(false) }
    }
    const hard = conflicts.filter((c) => c.severity === 'HARD')
    const blocking = hard.some((c) => ['FACULTY_BUSY', 'ROOM_BUSY', 'BREAK', 'NOT_WORKING_DAY'].includes(c.code))
    return (
      <Dialog open onClose={onClose} title={`${DAY_NAMES[edit.day]} · ${slot?.label} (${slot?.startTime}–${slot?.endTime})`}
        footer={
          <>
            {edit.entry && <Button variant="danger" className="mr-auto" onClick={() => void acadApi.deleteEntry(ttId, edit.entry!.id).then(onSaved).catch((e) => toast.error(errorMessage(e, 'Not removed.')))}>Remove</Button>}
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            {hard.length > 0 && !blocking
              ? <Button variant="danger" loading={busy} onClick={() => void save(true)}>Save anyway</Button>
              : <Button loading={busy} disabled={!f.subjectId || !f.employeeId || blocking} onClick={() => void save()}>Save</Button>}
          </>
        }>
        <div className="flex flex-col gap-3">
          <Field label="Subject">
            <select className={inputCls} value={f.subjectId} onChange={(e) => pickSubject(Number(e.target.value))}>
              <option value={0}>Choose…</option>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}{s.requiredFacilityCode ? ` (needs ${s.requiredFacilityCode})` : ''}</option>)}
            </select>
          </Field>
          <StaffSelect label="Faculty" value={f.employeeId} initialName={f.employeeName} onChange={(id, name) => setF({ ...f, employeeId: id, employeeName: name })} />
          <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={f.isOnline} onChange={(e) => setF({ ...f, isOnline: e.target.checked })} /> Online lecture (no room)</label>
          {!f.isOnline && (
            <Field label="Room">
              <select className={inputCls} value={f.roomId} onChange={(e) => setF({ ...f, roomId: Number(e.target.value) })}>
                <option value={0}>No room yet</option>
                {m.rooms.filter((r) => r.status === 'ACTIVE').map((r) => <option key={r.id} value={r.id}>{r.code} — {r.capacity} seats {r.facilities.length ? `· ${r.facilities.join(', ')}` : ''}</option>)}
              </select>
            </Field>
          )}
          {conflicts.length > 0 && (
            <Alert tone={hard.length ? 'danger' : 'warning'} title={hard.length ? 'Conflicts' : 'Warnings'}>
              <ul className="list-disc pl-4">{conflicts.map((c, i) => <li key={i}>{c.message}</li>)}</ul>
            </Alert>
          )}
        </div>
      </Dialog>
    )
}

function RejectDialog({ onClose, onReject }: { onClose: () => void; onReject: (comment: string) => void }) {
  const [c, setC] = useState('')
  return (
    <Dialog open onClose={onClose} title="Reject timetable" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" disabled={!c.trim()} onClick={() => onReject(c)}>Reject</Button></>}>
      <Field label="What needs to change?"><textarea className={`${inputCls} h-24 py-2`} value={c} maxLength={1000} onChange={(e) => setC(e.target.value)} /></Field>
    </Dialog>
  )
}

function AllocateDialog({ open, onClose, termId, result, onResult }: { open: boolean; onClose: () => void; termId: number; result: AllocationResult | null; onResult: (r: AllocationResult) => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function go() {
    setBusy(true)
    try { onResult(await acadApi.allocate(termId)) } catch (e) { toast.error(errorMessage(e, 'Auto-allocation failed.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} size="lg" title="Auto-allocate timetables"
      description="Places every assigned subject's weekly lectures, avoiding clashes, unavailability, capacity and facility problems. Results are saved as new DRAFT versions only — nothing is published."
      footer={<><Button variant="secondary" onClick={onClose}>Close</Button><Button loading={busy} leftIcon={<Wand2 className="size-4" />} onClick={() => void go()}>Run for all classes</Button></>}>
      {result && (
        <div className="flex flex-col gap-3 text-[13px]">
          <Alert tone={result.unassignedCount ? 'warning' : 'success'} title={`${result.placed} of ${result.toPlace} lectures placed in ${result.durationMs} ms`}>
            {result.softMisses > 0 && `${result.softMisses} placed with a soft preference missed. `}Drafts: {result.drafts.map((d) => `${d.division} v${d.version}`).join(', ')}
          </Alert>
          {result.unassigned.length > 0 && (
            <Card>
              <CardHeader title="Could not place" />
              <div className={table.wrap}>
                <table className={table.table}>
                  <thead><tr><th className={table.th}>Class</th><th className={table.th}>Subject</th><th className={table.th}>Faculty</th><th className={table.th}>Reason</th><th className={table.th}>Suggestion</th></tr></thead>
                  <tbody>{result.unassigned.map((u, i) => <tr key={i}><td className={table.td}>{u.division}</td><td className={table.td}>{u.subject} #{u.lecture}</td><td className={table.td}>{u.faculty}</td><td className={table.td}>{u.reason}</td><td className={table.td}>{u.suggestion}</td></tr>)}</tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}
    </Dialog>
  )
}
