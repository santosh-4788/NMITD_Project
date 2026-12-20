import { useEffect, useMemo, useState } from 'react'
import { Award, BookOpenCheck, Download, FileSpreadsheet, Pencil, Plus, Printer, Send, Trash2 } from 'lucide-react'
import { acadApi } from '../../api/academic'
import { svcApi, type Assessment, type AssessmentKind, type ClassResult, type MarksSheet, type Teaching } from '../../api/services'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { Alert, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { ConfirmDialog, Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { cn } from '../../lib/cn'
import { useLoader } from '../../lib/useLoader'
import { esc, Field, inputCls, printDocument, StatusBadge, useAcadMeta } from './shared'

const KINDS: { id: AssessmentKind; label: string }[] = [
  { id: 'UNIT_TEST', label: 'Unit test' }, { id: 'ASSIGNMENT', label: 'Assignment' }, { id: 'PRACTICAL', label: 'Practical' }, { id: 'INTERNAL', label: 'Internal assessment' },
  { id: 'MIDTERM', label: 'Mid-term' }, { id: 'SEMESTER', label: 'Semester exam' }, { id: 'OTHER', label: 'Other' },
]
const kindLabel = (k: string) => KINDS.find((x) => x.id === k)?.label ?? k

/** /academic/results — faculty create assessments and enter marks; class results; students see their report card. */
export default function ResultsPage() {
  const day = useLoader(() => acadApi.myDay(), [], 'Unable to load your profile.')
  if (day.loading && !day.data) return <Skeleton className="h-64" />
  if (day.error) return <ErrorState description={day.error} onRetry={day.reload} />
  return day.data?.personType === 'STUDENT' ? <ReportCard /> : <StaffResults />
}

// ---- Staff ------------------------------------------------------------------------------------------------------------
function StaffResults() {
  const { can } = useAuth()
  const tabs = [...(can('marks.enter') || can('academic.manage') ? [{ id: 'marks' as const, label: 'Assessments & marks' }] : []), { id: 'results' as const, label: 'Class results' }]
  const [tab, setTab] = useState<'marks' | 'results'>(tabs[0].id)
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Marks & results" description="Create assessments for the subjects you teach, enter marks, and publish them. Students see only published marks." />
      <Tabs idPrefix="res" label="Results" value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'marks' ? <MarksTab /> : <ClassResults />}
    </div>
  )
}

function MarksTab() {
  const teaching = useLoader(() => svcApi.myTeaching(), [], 'Unable to load your subjects.')
  const mine = (teaching.data ?? []).filter((t) => t.mine || teaching.data!.every((x) => !x.mine))
  const [sel, setSel] = useState<Teaching | null>(null)
  useEffect(() => { if (!sel && mine.length) setSel(mine[0]) }, [mine, sel])
  if (teaching.loading && !teaching.data) return <Skeleton className="h-48" />
  if (teaching.error) return <ErrorState description={teaching.error} onRetry={teaching.reload} />
  if (mine.length === 0) return <Card><EmptyState icon={<BookOpenCheck className="size-6" />} title="No subjects assigned" description="Ask your coordinator to assign subjects to you for the current term." /></Card>
  return (
    <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
      <Card className="flex flex-col gap-1 p-3">
        {mine.map((t) => (
          <button key={`${t.divisionId}-${t.subjectId}`} type="button" onClick={() => setSel(t)}
            className={cn('rounded-lg px-3 py-2 text-left text-[13px]', sel?.divisionId === t.divisionId && sel.subjectId === t.subjectId ? 'bg-brand-50 font-medium text-brand-800' : 'hover:bg-surface-sunken')}>
            {t.subjectCode} · {t.division}<div className="text-[12px] text-ink-tertiary">{t.subjectName}{t.mine ? '' : ` · ${t.facultyName}`}</div>
          </button>
        ))}
      </Card>
      {sel && <AssessmentList key={`${sel.divisionId}-${sel.subjectId}`} t={sel} />}
    </div>
  )
}

function AssessmentList({ t }: { t: Teaching }) {
  const toast = useToast()
  const list = useLoader(() => svcApi.assessments({ divisionId: t.divisionId, subjectId: t.subjectId }), [t.divisionId, t.subjectId], 'Unable to load assessments.')
  const [edit, setEdit] = useState<Assessment | 'new' | null>(null)
  const [open, setOpen] = useState<Assessment | null>(null)
  const [del, setDel] = useState<Assessment | null>(null)
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader title={`${t.subjectCode} · ${t.division}`} subtitle={t.subjectName} action={<Button size="sm" leftIcon={<Plus className="size-4" />} onClick={() => setEdit('new')}>New assessment</Button>} />
        {list.loading && !list.data ? <Skeleton className="m-5 h-24" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : list.data?.length === 0
          ? <EmptyState icon={<Award className="size-6" />} title="No assessments yet" description="Add a unit test, assignment or exam to start entering marks." />
          : (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead><tr><th className={table.th}>Assessment</th><th className={table.th}>Type</th><th className={table.th}>Date</th><th className={table.th}>Max</th><th className={table.th}>Entered</th><th className={table.th}>Average</th><th className={table.th}>Status</th><th className={table.th} /></tr></thead>
                <tbody>
                  {list.data?.map((a) => (
                    <tr key={a.id} className={`${table.row} cursor-pointer`} onClick={() => setOpen(a)}>
                      <td className={table.td}><b>{a.name}</b></td><td className={table.td}>{kindLabel(a.kind)}</td><td className={table.td}>{a.date ?? '—'}</td>
                      <td className={table.td}>{a.maxMarks}</td><td className={table.td}>{a.entered}/{a.students}</td><td className={table.td}>{a.average == null ? '—' : Number(a.average).toFixed(1)}</td>
                      <td className={table.td}><StatusBadge status={a.status} /></td>
                      <td className={table.td} onClick={(e) => e.stopPropagation()}>
                        <div className="flex gap-1">
                          <Button size="sm" variant="ghost" aria-label="Edit" onClick={() => setEdit(a)}><Pencil className="size-4" /></Button>
                          {a.status === 'DRAFT' && <Button size="sm" variant="ghost" aria-label="Delete" onClick={() => setDel(a)}><Trash2 className="size-4" /></Button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>
      {open && <MarksEditor key={open.id} a={open} onChanged={list.reload} onClose={() => setOpen(null)} />}
      {edit && <AssessmentDialog t={t} a={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload() }} />}
      <ConfirmDialog open={!!del} title="Delete this assessment?" confirmLabel="Delete" tone="danger" onClose={() => setDel(null)}
        onConfirm={async () => { try { await svcApi.deleteAssessment(del!.id); setDel(null); if (open?.id === del!.id) setOpen(null); list.reload() } catch (e) { toast.error(errorMessage(e, 'Not deleted.')) } }}>
        {del?.name} and any marks entered for it will be removed.
      </ConfirmDialog>
    </div>
  )
}

function AssessmentDialog({ t, a, onClose, onSaved }: { t: Teaching; a: Assessment | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ name: a?.name ?? '', kind: a?.kind ?? 'UNIT_TEST' as AssessmentKind, maxMarks: a?.maxMarks ?? 20, date: a?.date ?? '' })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try { await svcApi.saveAssessment(a?.id ?? null, { divisionId: t.divisionId, subjectId: t.subjectId, name: f.name, kind: f.kind, maxMarks: Number(f.maxMarks), date: f.date || null }); onSaved() }
    catch (e) { toast.error(errorMessage(e, 'Not saved.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={a ? 'Edit assessment' : 'New assessment'} description={`${t.subjectCode} · ${t.division}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.name.trim() || !(Number(f.maxMarks) > 0)} onClick={() => void save()}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Name"><input className={inputCls} maxLength={150} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Unit Test 1" /></Field></div>
        <Field label="Type"><select className={inputCls} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as AssessmentKind })}>{KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select></Field>
        <Field label="Maximum marks"><input type="number" min={1} max={1000} className={inputCls} value={f.maxMarks} onChange={(e) => setF({ ...f, maxMarks: Number(e.target.value) })} /></Field>
        <Field label="Date (optional)"><input type="date" className={inputCls} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      </div>
    </Dialog>
  )
}

function MarksEditor({ a, onChanged, onClose }: { a: Assessment; onChanged: () => void; onClose: () => void }) {
  const toast = useToast()
  const sheet = useLoader(() => svcApi.marks(a.id), [a.id], 'Unable to load marks.')
  const [rows, setRows] = useState<MarksSheet['students']>([])
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => { if (sheet.data) setRows(sheet.data.students) }, [sheet.data])
  const s = sheet.data
  const set = (id: number, patch: Partial<MarksSheet['students'][number]>) => setRows((r) => r.map((x) => (x.studentId === id ? { ...x, ...patch } : x)))
  async function save(publishAfter = false) {
    if (!s) return
    const bad = rows.find((r) => !r.absent && r.marks != null && (r.marks < 0 || r.marks > s.maxMarks))
    if (bad) { toast.error(`${bad.name}: marks must be between 0 and ${s.maxMarks}.`); return }
    setBusy(true)
    try {
      const entries = rows.filter((r) => r.absent || r.marks != null).map((r) => ({ studentId: r.studentId, marks: r.absent ? null : r.marks, absent: r.absent, remark: r.remark }))
      if (entries.length) await svcApi.saveMarks(a.id, entries)
      if (publishAfter) { await svcApi.publishAssessment(a.id); toast.success('Marks published. Students have been notified.') } else toast.success('Marks saved.')
      sheet.reload(); onChanged()
    } catch (e) { toast.error(errorMessage(e, 'Not saved.')) } finally { setBusy(false); setConfirm(false) }
  }
  return (
    <Card>
      <CardHeader title={`${a.name} · out of ${a.maxMarks}`} subtitle={s?.status === 'PUBLISHED' ? 'Published — changes are recorded in the audit log.' : 'Draft — students cannot see these marks yet.'}
        action={s?.canEdit && (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={onClose}>Close</Button>
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void save()}>Save</Button>
            {s.status === 'DRAFT' && <Button size="sm" leftIcon={<Send className="size-4" />} loading={busy} onClick={() => setConfirm(true)}>Save & publish</Button>}
          </div>
        )} />
      {sheet.loading && !s ? <Skeleton className="m-5 h-32" /> : sheet.error ? <ErrorState description={sheet.error} onRetry={sheet.reload} /> : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead><tr><th className={table.th}>Roll</th><th className={table.th}>Student</th><th className={table.th}>Marks</th><th className={table.th}>Absent</th><th className={table.th}>Remark</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.studentId} className={table.row}>
                  <td className={table.td}>{r.rollNo}</td><td className={table.td}>{r.name}</td>
                  <td className={table.td}>
                    <input type="number" step="0.5" min={0} max={a.maxMarks} disabled={r.absent || !s?.canEdit} aria-label={`Marks for ${r.name}`}
                      className={cn(inputCls, 'w-24', !r.absent && r.marks != null && (r.marks > a.maxMarks || r.marks < 0) && 'border-red-500')}
                      value={r.absent || r.marks == null ? '' : r.marks} onChange={(e) => set(r.studentId, { marks: e.target.value === '' ? null : Number(e.target.value) })} />
                  </td>
                  <td className={table.td}><input type="checkbox" checked={r.absent} disabled={!s?.canEdit} aria-label={`${r.name} absent`} onChange={(e) => set(r.studentId, { absent: e.target.checked })} /></td>
                  <td className={table.td}><input className={cn(inputCls, 'w-full')} maxLength={200} disabled={!s?.canEdit} value={r.remark ?? ''} onChange={(e) => set(r.studentId, { remark: e.target.value })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog open={confirm} title="Publish these marks?" confirmLabel="Publish" tone="primary" onClose={() => setConfirm(false)} onConfirm={() => save(true)}>
        Students will see their marks and be notified. Every student needs marks or an absent mark.
      </ConfirmDialog>
    </Card>
  )
}

function ClassResults() {
  const toast = useToast()
  const { can } = useAuth()
  const meta = useAcadMeta()
  const teaching = useLoader(() => svcApi.myTeaching(), [], '')
  const classes = useMemo(() => {
    if (can('results.view.all') || can('academic.manage')) return (meta.data?.divisions ?? []).filter((d) => d.isActive).map((d) => ({ id: d.id, label: d.label }))
    const seen = new Map<number, string>()
    for (const t of teaching.data ?? []) seen.set(t.divisionId, t.division)
    return [...seen].map(([id, label]) => ({ id, label }))
  }, [meta.data, teaching.data, can])
  const [divisionId, setDivisionId] = useState(0)
  const [drafts, setDrafts] = useState(false)
  const res = useLoader(() => divisionId ? svcApi.results(divisionId, drafts) : Promise.resolve(null), [divisionId, drafts], 'Unable to load results.')
  async function exp(format: 'csv' | 'xlsx') { try { await svcApi.exportResults(divisionId, format) } catch (e) { toast.error(errorMessage(e, 'Export failed.')) } }
  return (
    <Card>
      <div className="flex flex-wrap items-end gap-3 p-5">
        <Field label="Class"><select className={inputCls} value={divisionId} onChange={(e) => setDivisionId(Number(e.target.value))}><option value={0}>Choose…</option>{classes.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>
        <label className="flex items-center gap-2 pb-2 text-[13px]"><input type="checkbox" checked={drafts} onChange={(e) => setDrafts(e.target.checked)} /> Include unpublished marks</label>
        {res.data && (
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" size="sm" leftIcon={<Download className="size-4" />} onClick={() => void exp('csv')}>CSV</Button>
            <Button variant="secondary" size="sm" leftIcon={<FileSpreadsheet className="size-4" />} onClick={() => void exp('xlsx')}>Excel</Button>
          </div>
        )}
      </div>
      {!divisionId ? <EmptyState icon={<Award className="size-6" />} title="Choose a class" /> : res.loading && !res.data ? <Skeleton className="m-5 h-32" /> : res.error ? <ErrorState description={res.error} onRetry={res.reload} /> : res.data && <ResultTable r={res.data} />}
    </Card>
  )
}

function ResultTable({ r }: { r: ClassResult }) {
  return (
    <div className={table.wrap}>
      <table className={table.table}>
        <thead><tr><th className={table.th}>Rank</th><th className={table.th}>Roll</th><th className={table.th}>Student</th>{r.subjects.map((s) => <th key={s.subjectId} className={table.th} title={s.name}>{s.code}</th>)}<th className={table.th}>Overall</th><th className={table.th}>Grade</th><th className={table.th}>Backlogs</th></tr></thead>
        <tbody>
          {r.students.map((st) => (
            <tr key={st.studentId} className={table.row}>
              <td className={table.td}>{st.rank ?? '—'}</td><td className={table.td}>{st.rollNo}</td><td className={table.td}>{st.name}</td>
              {r.subjects.map((s) => { const v = st.subjects[s.subjectId]; return <td key={s.subjectId} className={cn(table.td, v?.grade === 'F' && 'text-red-600')}>{v ? `${v.obtained}/${v.max} (${v.grade})` : '—'}</td> })}
              <td className={cn(table.td, 'font-semibold')}>{st.percent == null ? '—' : `${st.percent}%`}</td><td className={table.td}>{st.grade ?? '—'}</td>
              <td className={cn(table.td, st.backlogs > 0 && 'font-semibold text-red-600')}>{st.backlogs}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-5 py-3 text-[12px] text-ink-tertiary">Subject marks are the total of its assessments; absent counts as zero. Pass mark {r.passPercent}%. Grades: O ≥90, A+ ≥80, A ≥70, B+ ≥60, B ≥50, C ≥45, P ≥ pass, F below.</p>
    </div>
  )
}

// ---- Student ----------------------------------------------------------------------------------------------------------
function ReportCard() {
  const res = useLoader(() => svcApi.myResults(), [], 'Unable to load your results.')
  const d = res.data
  if (res.loading && !d) return <Skeleton className="h-64" />
  if (res.error) return <ErrorState description={res.error} onRetry={res.reload} />
  if (!d || !d.student) return <EmptyState icon={<Award className="size-6" />} title="No student profile" description="Results are shown for students." />
  const me = d.result?.students[0]
  const subjects = d.result?.subjects ?? []
  function print() {
    if (!d || !d.student) return
    const rows = subjects.map((s) => {
      const v = me?.subjects[s.subjectId]
      return `<tr><td>${esc(s.code)}</td><td>${esc(s.name)}</td><td>${v ? `${esc(v.obtained)} / ${esc(v.max)}` : '—'}</td><td>${v ? esc(v.percent) + '%' : '—'}</td><td>${v ? esc(v.grade) : '—'}</td></tr>`
    }).join('')
    printDocument(`Report card — ${d.info.name}`, `
      <div class="head"><div><h1>NMITD Smart Class — Report card</h1><div class="muted">${esc(d.term ?? '')}</div></div><img src="/brand/des-logo.webp" alt="" height="56"></div>
      <p><b>${esc(d.info.name)}</b> · Roll no. ${esc(d.info.rollNo)} · ${esc(d.info.division)} · ${esc(d.info.course)}</p>
      <table><thead><tr><th>Code</th><th>Subject</th><th>Marks</th><th>Percent</th><th>Grade</th></tr></thead><tbody>${rows}</tbody></table>
      <h2>Overall: ${me?.percent == null ? '—' : esc(me.percent) + '%'} · Grade ${esc(me?.grade ?? '—')} · Rank ${esc(me?.rank ?? '—')} of ${esc(d.classSize)} · Backlogs ${esc(me?.backlogs ?? 0)}</h2>
      <p class="muted">Computed from published assessments only. This is a system-generated statement, not an official university mark sheet.</p>`)
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="My results" description={`${d.info.name} · Roll ${d.info.rollNo} · ${d.info.division}${d.term ? ` · ${d.term}` : ''}`}
        actions={me?.percent != null && <Button variant="secondary" leftIcon={<Printer className="size-4" />} onClick={print}>Print / save as PDF</Button>} />
      {me?.percent == null ? <Alert tone="info">No marks have been published for you yet this term.</Alert> : (
        <div className="grid gap-4 sm:grid-cols-4">
          {[['Overall', `${me.percent}%`], ['Grade', me.grade ?? '—'], ['Class rank', `${me.rank} of ${d.classSize}`], ['Backlogs', String(me.backlogs)]].map(([k, v]) => (
            <Card key={k} className="p-5"><div className="text-[13px] text-ink-secondary">{k}</div><div className={cn('mt-1 text-2xl font-semibold', k === 'Backlogs' && me.backlogs > 0 && 'text-red-600')}>{v}</div></Card>
          ))}
        </div>
      )}
      {subjects.map((s) => {
        const v = me?.subjects[s.subjectId]
        const items = d.assessments.filter((x) => x.subjectId === s.subjectId)
        if (!v && items.length === 0) return null
        return (
          <Card key={s.subjectId}>
            <CardHeader title={`${s.code} · ${s.name}`} subtitle={v ? `${v.obtained} / ${v.max} · ${v.percent}% · grade ${v.grade}` : 'No marks yet'} />
            <div className={table.wrap}>
              <table className={table.table}>
                <thead><tr><th className={table.th}>Assessment</th><th className={table.th}>Type</th><th className={table.th}>Date</th><th className={table.th}>Marks</th><th className={table.th}>Remark</th></tr></thead>
                <tbody>{items.map((x, k) => (
                  <tr key={k} className={table.row}><td className={table.td}>{x.name}</td><td className={table.td}>{kindLabel(x.kind)}</td><td className={table.td}>{x.date ?? '—'}</td>
                    <td className={table.td}>{x.absent ? 'Absent' : x.marks == null ? '—' : `${x.marks} / ${x.maxMarks}`}</td><td className={table.td}>{x.remark ?? ''}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </Card>
        )
      })}
    </div>
  )
}
