import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { MessagesSquare, Plus, Trash2 } from 'lucide-react'
import { acadApi, DAY_NAMES, type AcadMeta, type ImportResult } from '../../api/academic'
import { errorMessage } from '../../api/types'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { Alert, Badge, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { useLoader } from '../../lib/useLoader'
import { currentTerm, Field, inputCls, StaffSelect, useAcadMeta } from './shared'

type TabId = 'terms' | 'classes' | 'subjects' | 'assign' | 'rooms' | 'periods' | 'holidays' | 'students'

/** /academic/setup — College Admin: everything the timetable is built from. */
export function AcademicSetupPage() {
  const meta = useAcadMeta()
  const [tab, setTab] = useState<TabId>('terms')
  if (meta.loading && !meta.data) return <Skeleton className="h-96" />
  if (meta.error || !meta.data) return <ErrorState description={meta.error ?? ''} onRetry={meta.reload} />
  const m = meta.data
  const reload = meta.reload
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Academic set-up" description="Years, terms, courses, classes, subjects, faculty assignments, rooms, periods, holidays and students." />
      <Tabs idPrefix="setup" label="Set-up sections" value={tab} onChange={setTab} tabs={[
        { id: 'terms', label: 'Years & terms' }, { id: 'classes', label: 'Courses & classes' }, { id: 'subjects', label: 'Subjects' }, { id: 'assign', label: 'Faculty assignments' },
        { id: 'rooms', label: 'Rooms' }, { id: 'periods', label: 'Periods & days' }, { id: 'holidays', label: 'Holidays' }, { id: 'students', label: 'Students' },
      ]} />
      {tab === 'terms' && <TermsTab m={m} reload={reload} />}
      {tab === 'classes' && <ClassesTab m={m} reload={reload} />}
      {tab === 'subjects' && <SubjectsTab m={m} reload={reload} />}
      {tab === 'assign' && <AssignTab m={m} />}
      {tab === 'rooms' && <RoomsTab m={m} reload={reload} />}
      {tab === 'periods' && <PeriodsTab m={m} reload={reload} />}
      {tab === 'holidays' && <HolidaysTab m={m} reload={reload} />}
      {tab === 'students' && <StudentsTab m={m} reload={reload} />}
    </div>
  )
}

function useSave() {
  const toast = useToast()
  return async (f: () => Promise<unknown>, ok: string, after?: () => void) => {
    try { await f(); toast.success(ok); after?.(); return true } catch (e) { toast.error(errorMessage(e, 'Not saved.')); return false }
  }
}

function Simple({ title, head, rows, onAdd, children }: { title: string; head: string[]; rows: ReactNode[][]; onAdd?: () => void; children?: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} action={onAdd && <Button size="sm" leftIcon={<Plus className="size-4" />} onClick={onAdd}>Add</Button>} />
      {children}
      <div className={table.wrap}>
        <table className={table.table}>
          <thead><tr>{head.map((h) => <th key={h} className={table.th}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i} className={table.row}>{r.map((c, j) => <td key={j} className={table.td}>{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </Card>
  )
}

/** A small form dialog over a record of string/number/boolean fields. */
function FormDialog<T extends Record<string, string | number | boolean | string[]>>({ title, initial, fields, onSave, onClose }: {
  title: string; initial: T; onClose: () => void; onSave: (v: T) => Promise<boolean>
  fields: { key: keyof T & string; label: string; type?: 'text' | 'number' | 'date' | 'time' | 'checkbox' | 'select' | 'multi'; options?: { value: string | number; label: string }[] }[]
}) {
  const [v, setV] = useState<T>(initial)
  const [busy, setBusy] = useState(false)
  const set = (k: string, val: unknown) => setV({ ...v, [k]: val })
  return (
    <Dialog open onClose={onClose} title={title} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); if (await onSave(v)) onClose(); setBusy(false) }}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => f.type === 'checkbox' ? (
          <label key={f.key} className="flex items-center gap-2 text-[13px] sm:col-span-2"><input type="checkbox" checked={!!v[f.key]} onChange={(e) => set(f.key, e.target.checked)} /> {f.label}</label>
        ) : f.type === 'multi' ? (
          <fieldset key={f.key} className="flex flex-wrap gap-3 text-[13px] sm:col-span-2"><legend className="mb-1 w-full font-medium">{f.label}</legend>
            {f.options?.map((o) => { const arr = v[f.key] as string[]; return <label key={o.value}><input type="checkbox" checked={arr.includes(String(o.value))} onChange={() => set(f.key, arr.includes(String(o.value)) ? arr.filter((x) => x !== String(o.value)) : [...arr, String(o.value)])} /> {o.label}</label> })}
          </fieldset>
        ) : f.type === 'select' ? (
          <Field key={f.key} label={f.label}>
            <select className={inputCls} value={String(v[f.key])} onChange={(e) => set(f.key, typeof initial[f.key] === 'number' ? Number(e.target.value) : e.target.value)}>
              <option value={typeof initial[f.key] === 'number' ? 0 : ''}>Choose…</option>
              {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>
        ) : (
          <Field key={f.key} label={f.label}>
            <input className={inputCls} type={f.type ?? 'text'} value={String(v[f.key] ?? '')} onChange={(e) => set(f.key, f.type === 'number' ? Number(e.target.value) : e.target.value)} />
          </Field>
        ))}
      </div>
    </Dialog>
  )
}

function TermsTab({ m, reload }: { m: AcadMeta; reload: () => void }) {
  const save = useSave()
  const [y, setY] = useState<null | { id: number | null; v: { code: string; name: string; startDate: string; endDate: string; isCurrent: boolean } }>(null)
  const [t, setT] = useState<null | { id: number | null; v: { academicYearId: number; code: string; name: string; startDate: string; endDate: string; isCurrent: boolean } }>(null)
  const dates = [{ key: 'startDate' as const, label: 'Start', type: 'date' as const }, { key: 'endDate' as const, label: 'End', type: 'date' as const }, { key: 'isCurrent' as const, label: 'Current', type: 'checkbox' as const }]
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Simple title="Academic years" head={['Code', 'Name', 'Dates', '']} onAdd={() => setY({ id: null, v: { code: '', name: '', startDate: '', endDate: '', isCurrent: false } })}
        rows={m.years.map((x) => [x.code, <>{x.name} {x.isCurrent && <Badge tone="success">current</Badge>}</>, `${x.startDate} → ${x.endDate}`, <Button size="sm" variant="ghost" onClick={() => setY({ id: x.id, v: { code: x.code, name: x.name, startDate: x.startDate, endDate: x.endDate, isCurrent: x.isCurrent } })}>Edit</Button>])} />
      <Simple title="Terms / semesters" head={['Year', 'Term', 'Dates', '']} onAdd={() => setT({ id: null, v: { academicYearId: m.years[0]?.id ?? 0, code: '', name: '', startDate: '', endDate: '', isCurrent: false } })}
        rows={m.terms.map((x) => [x.yearCode, <>{x.name} {x.isCurrent && <Badge tone="success">current</Badge>}</>, `${x.startDate} → ${x.endDate}`, <Button size="sm" variant="ghost" onClick={() => setT({ id: x.id, v: { academicYearId: x.academicYearId, code: x.code, name: x.name, startDate: x.startDate, endDate: x.endDate, isCurrent: x.isCurrent } })}>Edit</Button>])} />
      {y && <FormDialog title="Academic year" initial={y.v} onClose={() => setY(null)} onSave={(v) => save(() => acadApi.saveYear(y.id, v), 'Saved.', reload)}
        fields={[{ key: 'code', label: 'Code (e.g. 2026-27)' }, { key: 'name', label: 'Name' }, ...dates]} />}
      {t && <FormDialog title="Term" initial={t.v} onClose={() => setT(null)} onSave={(v) => save(() => acadApi.saveTerm(t.id, v), 'Saved.', reload)}
        fields={[{ key: 'academicYearId', label: 'Academic year', type: 'select', options: m.years.map((x) => ({ value: x.id, label: x.code })) }, { key: 'code', label: 'Code (e.g. SEM2)' }, { key: 'name', label: 'Name' }, ...dates]} />}
    </div>
  )
}

function ClassesTab({ m, reload }: { m: AcadMeta; reload: () => void }) {
  const save = useSave()
  const [c, setC] = useState<null | { id: number | null; v: { departmentCode: string; code: string; name: string; durationYears: number; isActive: boolean } }>(null)
  const [d, setD] = useState<null | { id: number | null; v: { courseId: number; yearOfStudy: number; code: string; strength: number; isActive: boolean } }>(null)
  return (
    <div className="flex flex-col gap-4">
      <Simple title="Courses" head={['Code', 'Name', 'Department', 'Years', '']} onAdd={() => setC({ id: null, v: { departmentCode: '', code: '', name: '', durationYears: 3, isActive: true } })}
        rows={m.courses.map((x) => [x.code, x.name, x.departmentName, x.durationYears, <Button size="sm" variant="ghost" onClick={() => setC({ id: x.id, v: { departmentCode: x.departmentCode, code: x.code, name: x.name, durationYears: x.durationYears, isActive: x.isActive } })}>Edit</Button>])} />
      <Simple title="Classes (divisions)" head={['Class', 'Strength', 'Students', 'Class channel', '']} onAdd={() => setD({ id: null, v: { courseId: m.courses[0]?.id ?? 0, yearOfStudy: 1, code: '', strength: 0, isActive: true } })}
        rows={m.divisions.map((x) => [x.label, x.strength, x.studentCount,
          <span className="flex items-center gap-2">
            {x.conversationId ? <Link className="text-brand-600 underline" to={`/chat?c=${x.conversationId}`}>Open</Link> : '—'}
            <Button size="sm" variant="ghost" leftIcon={<MessagesSquare className="size-4" />} onClick={() => void save(() => acadApi.syncChannel(x.id), 'Class channel synced with the students and faculty.', reload)}>Sync</Button>
          </span>,
          <Button size="sm" variant="ghost" onClick={() => setD({ id: x.id, v: { courseId: x.courseId, yearOfStudy: x.yearOfStudy, code: x.code, strength: x.strength, isActive: x.isActive } })}>Edit</Button>])} />
      {c && <FormDialog title="Course" initial={c.v} onClose={() => setC(null)} onSave={(v) => save(() => acadApi.saveCourse(c.id, v), 'Saved.', reload)}
        fields={[{ key: 'departmentCode', label: 'Department code' }, { key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'durationYears', label: 'Duration (years)', type: 'number' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]} />}
      {d && <FormDialog title="Class" initial={d.v} onClose={() => setD(null)} onSave={(v) => save(() => acadApi.saveDivision(d.id, v), 'Saved.', reload)}
        fields={[{ key: 'courseId', label: 'Course', type: 'select', options: m.courses.map((x) => ({ value: x.id, label: x.code })) }, { key: 'yearOfStudy', label: 'Year (1 = FY)', type: 'number' }, { key: 'code', label: 'Division (e.g. A)' }, { key: 'strength', label: 'Strength', type: 'number' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]} />}
    </div>
  )
}

function SubjectsTab({ m, reload }: { m: AcadMeta; reload: () => void }) {
  const save = useSave()
  const [s, setS] = useState<null | { id: number | null; v: { courseId: number; yearOfStudy: number; code: string; name: string; weeklyHours: number; requiredFacilityCode: string; isActive: boolean } }>(null)
  return (
    <>
      <Simple title="Subjects" head={['Code', 'Name', 'Course / year', 'Lectures a week', 'Needs', '']} onAdd={() => setS({ id: null, v: { courseId: m.courses[0]?.id ?? 0, yearOfStudy: 1, code: '', name: '', weeklyHours: 3, requiredFacilityCode: '', isActive: true } })}
        rows={m.subjects.map((x) => [x.code, x.name, `${x.courseCode} Y${x.yearOfStudy}`, x.weeklyHours, x.requiredFacilityCode ?? '—',
          <Button size="sm" variant="ghost" onClick={() => setS({ id: x.id, v: { courseId: x.courseId, yearOfStudy: x.yearOfStudy, code: x.code, name: x.name, weeklyHours: x.weeklyHours, requiredFacilityCode: x.requiredFacilityCode ?? '', isActive: x.isActive } })}>Edit</Button>])} />
      {s && <FormDialog title="Subject" initial={s.v} onClose={() => setS(null)} onSave={(v) => save(() => acadApi.saveSubject(s.id, { ...v, requiredFacilityCode: v.requiredFacilityCode || null }), 'Saved.', reload)}
        fields={[{ key: 'courseId', label: 'Course', type: 'select', options: m.courses.map((x) => ({ value: x.id, label: x.code })) }, { key: 'yearOfStudy', label: 'Year', type: 'number' }, { key: 'code', label: 'Code' }, { key: 'name', label: 'Name' },
          { key: 'weeklyHours', label: 'Lectures a week', type: 'number' }, { key: 'requiredFacilityCode', label: 'Needs facility', type: 'select', options: m.facilities.map((f) => ({ value: f.code, label: f.name })) }, { key: 'isActive', label: 'Active', type: 'checkbox' }]} />}
    </>
  )
}

function AssignTab({ m }: { m: AcadMeta }) {
  const save = useSave()
  const term = currentTerm(m)
  const [termId, setTermId] = useState(term?.id ?? 0)
  const list = useLoader(() => acadApi.assignments(termId || undefined), [termId], 'Unable to load assignments.')
  const [f, setF] = useState({ divisionId: 0, subjectId: 0, employeeId: '', name: '' })
  const div = m.divisions.find((d) => d.id === f.divisionId)
  const subjects = m.subjects.filter((s) => div && s.courseId === div.courseId && s.yearOfStudy === div.yearOfStudy)
  return (
    <Simple title="Who teaches what (per term)" head={['Class', 'Subject', 'Lectures a week', 'Faculty', '']}
      rows={(list.data ?? []).map((a) => [a.division, `${a.subjectCode} — ${a.subjectName}`, a.weeklyHours, a.facultyName,
        <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => void save(() => acadApi.unassign(a.id), 'Removed.', list.reload)}><Trash2 className="size-4" /></Button>])}>
      <div className="grid items-end gap-3 border-b border-line px-5 pb-4 sm:grid-cols-5">
        <Field label="Term"><select className={inputCls} value={termId} onChange={(e) => setTermId(Number(e.target.value))}>{m.terms.map((t) => <option key={t.id} value={t.id}>{t.yearCode} {t.code}</option>)}</select></Field>
        <Field label="Class"><select className={inputCls} value={f.divisionId} onChange={(e) => setF({ ...f, divisionId: Number(e.target.value), subjectId: 0 })}><option value={0}>Choose…</option>{m.divisions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>
        <Field label="Subject"><select className={inputCls} value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: Number(e.target.value) })}><option value={0}>Choose…</option>{subjects.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}</select></Field>
        <StaffSelect label="Faculty" value={f.employeeId} initialName={f.name} onChange={(employeeId, name) => setF({ ...f, employeeId, name })} />
        <Button disabled={!termId || !f.divisionId || !f.subjectId || !f.employeeId} onClick={() => void save(() => acadApi.assign({ termId, divisionId: f.divisionId, subjectId: f.subjectId, employeeId: f.employeeId }), 'Assigned. The faculty member joins the class channel.', list.reload)}>Assign</Button>
      </div>
    </Simple>
  )
}

function RoomsTab({ m, reload }: { m: AcadMeta; reload: () => void }) {
  const save = useSave()
  const [r, setR] = useState<null | { id: number | null; v: { code: string; name: string; roomType: string; capacity: number; departmentCode: string; floor: string; status: string; requiresApproval: boolean; facilities: string[] } }>(null)
  return (
    <>
      <Simple title="Rooms" head={['Room', 'Type', 'Seats', 'Facilities', 'Status', '']} onAdd={() => setR({ id: null, v: { code: '', name: '', roomType: 'CLASSROOM', capacity: 60, departmentCode: '', floor: '', status: 'ACTIVE', requiresApproval: false, facilities: [] } })}
        rows={m.rooms.map((x) => [<><b>{x.code}</b> {x.name}</>, x.roomType.toLowerCase(), x.capacity, x.facilities.join(', ') || '—', <>{x.status.toLowerCase()}{x.requiresApproval && <Badge tone="warning" className="ml-2">approval</Badge>}</>,
          <Button size="sm" variant="ghost" onClick={() => setR({ id: x.id, v: { code: x.code, name: x.name, roomType: x.roomType, capacity: x.capacity, departmentCode: x.departmentCode ?? '', floor: x.floor ?? '', status: x.status, requiresApproval: x.requiresApproval, facilities: x.facilities } })}>Edit</Button>])} />
      {r && <FormDialog title="Room" initial={r.v} onClose={() => setR(null)} onSave={(v) => save(() => acadApi.saveRoom(r.id, { ...v, departmentCode: v.departmentCode || null, floor: v.floor || null } as never), 'Saved.', reload)}
        fields={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Name' },
          { key: 'roomType', label: 'Type', type: 'select', options: [{ value: 'CLASSROOM', label: 'Classroom' }, { value: 'LAB', label: 'Lab' }, { value: 'SEMINAR', label: 'Seminar room' }, { value: 'HALL', label: 'Hall' }] },
          { key: 'capacity', label: 'Seats', type: 'number' }, { key: 'departmentCode', label: 'Department code (optional)' }, { key: 'floor', label: 'Floor' },
          { key: 'status', label: 'Status', type: 'select', options: [{ value: 'ACTIVE', label: 'Active' }, { value: 'MAINTENANCE', label: 'Under maintenance' }, { value: 'INACTIVE', label: 'Inactive' }] },
          { key: 'requiresApproval', label: 'Bookings need approval (halls, auditorium)', type: 'checkbox' },
          { key: 'facilities', label: 'Facilities', type: 'multi', options: m.facilities.map((f) => ({ value: f.code, label: f.name })) }]} />}
    </>
  )
}

function PeriodsTab({ m, reload }: { m: AcadMeta; reload: () => void }) {
  const save = useSave()
  const [s, setS] = useState<null | { id: number | null; v: { label: string; startTime: string; endTime: string; isBreak: boolean } }>(null)
  const [days, setDays] = useState<number[]>(m.workingDays)
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <Simple title="Periods" head={['Label', 'Time', 'Break', '']} onAdd={() => setS({ id: null, v: { label: '', startTime: '', endTime: '', isBreak: false } })}
        rows={m.timeSlots.map((x) => [x.label, `${x.startTime}–${x.endTime}`, x.isBreak ? 'Yes' : '', <Button size="sm" variant="ghost" onClick={() => setS({ id: x.id, v: { label: x.label, startTime: x.startTime, endTime: x.endTime, isBreak: x.isBreak } })}>Edit</Button>])} />
      <Card className="p-5">
        <h3 className="mb-3 font-semibold">Working days</h3>
        <div className="flex flex-col gap-1.5 text-[13px]">
          {[1, 2, 3, 4, 5, 6, 7].map((d) => <label key={d}><input type="checkbox" checked={days.includes(d)} onChange={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])} /> {DAY_NAMES[d]}</label>)}
        </div>
        <Button className="mt-3" onClick={() => void save(() => acadApi.setWorkingDays(days), 'Working days saved.', reload)}>Save</Button>
      </Card>
      {s && <FormDialog title="Period" initial={s.v} onClose={() => setS(null)} onSave={(v) => save(() => acadApi.saveSlot(s.id, v), 'Saved.', reload)}
        fields={[{ key: 'label', label: 'Label (e.g. P1)' }, { key: 'startTime', label: 'Start', type: 'time' }, { key: 'endTime', label: 'End', type: 'time' }, { key: 'isBreak', label: 'Break (no lectures)', type: 'checkbox' }]} />}
    </div>
  )
}

function HolidaysTab({ m, reload }: { m: AcadMeta; reload: () => void }) {
  const save = useSave()
  const [h, setH] = useState(false)
  return (
    <>
      <Simple title="Holidays" head={['Date', 'Name', 'Department', '']} onAdd={() => setH(true)}
        rows={m.holidays.map((x) => [x.date, x.name, x.departmentCode ?? 'Whole college', <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => void save(() => acadApi.deleteHoliday(x.id), 'Removed.', reload)}><Trash2 className="size-4" /></Button>])} />
      {h && <FormDialog title="Holiday" initial={{ date: '', name: '', departmentCode: '' }} onClose={() => setH(false)} onSave={(v) => save(() => acadApi.addHoliday({ ...v, departmentCode: v.departmentCode || null }), 'Added.', reload)}
        fields={[{ key: 'date', label: 'Date', type: 'date' }, { key: 'name', label: 'Name' }, { key: 'departmentCode', label: 'Department code (blank = all)' }]} />}
    </>
  )
}

function StudentsTab({ m, reload }: { m: AcadMeta; reload: () => void }) {
  const toast = useToast()
  const [divisionId, setDivisionId] = useState(0)
  const list = useLoader(() => acadApi.students(divisionId || undefined), [divisionId], 'Unable to load students.')
  const [csv, setCsv] = useState('')
  const [res, setRes] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  async function run(dryRun: boolean) {
    setBusy(true)
    try { const r = await acadApi.importStudents(csv, dryRun); setRes(r); if (r.applied) { list.reload(); reload() } } catch (e) { toast.error(errorMessage(e, 'Import failed.')) } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3 p-5">
        <h3 className="font-semibold">Import students (CSV)</h3>
        <p className="text-[13px] text-ink-secondary">Columns: rollNo, firstName, lastName, email, mobile, course, year, division. Each new student gets a Student login with a one-time password (shown once below), and joins the class channel.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => acadApi.studentTemplate().then(setCsv).catch(() => undefined)}>Load template</Button>
          <input type="file" accept=".csv,text/csv" className="text-[13px]" onChange={(e) => e.target.files?.[0]?.text().then(setCsv)} aria-label="CSV file" />
        </div>
        <textarea className={`${inputCls} h-36 py-2 font-mono`} value={csv} onChange={(e) => setCsv(e.target.value)} aria-label="CSV" />
        <div className="flex gap-2"><Button variant="secondary" loading={busy} disabled={!csv.trim()} onClick={() => void run(true)}>Check</Button><Button loading={busy} disabled={!csv.trim()} onClick={() => void run(false)}>Import</Button></div>
        {res && (
          <>
            <Alert tone={res.errors ? 'danger' : 'success'} title={res.applied ? `${res.valid} student(s) imported` : `${res.valid} valid, ${res.errors} with errors${res.dryRun ? ' (nothing saved yet)' : ''}`}>
              {res.applied && res.rows.some((r) => r.oneTimePassword) && 'Give each new student their one-time password now: it is not shown again.'}
            </Alert>
            <div className={table.wrap}><table className={table.table}><thead><tr><th className={table.th}>Row</th><th className={table.th}>E-mail</th><th className={table.th}>Result</th></tr></thead>
              <tbody>{res.rows.map((r) => <tr key={r.row}><td className={table.td}>{r.row}</td><td className={table.td}>{r.email}</td><td className={table.td}>{r.status}{r.errors && ` — ${Object.values(r.errors).join(' ')}`}{r.oneTimePassword && <> · one-time password <code className="rounded bg-surface-muted px-1">{r.oneTimePassword}</code></>}</td></tr>)}</tbody></table></div>
          </>
        )}
      </Card>
      <Simple title="Students" head={['Roll', 'Name', 'E-mail', 'Class', 'Login']}
        rows={(list.data ?? []).map((s) => [s.rollNo, s.name, s.email, s.division, s.hasLogin ? 'Yes' : 'No'])}>
        <div className="px-5 pb-3"><select className={inputCls} value={divisionId} onChange={(e) => setDivisionId(Number(e.target.value))} aria-label="Class"><option value={0}>All classes</option>{m.divisions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></div>
      </Simple>
    </div>
  )
}
