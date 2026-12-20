import { useState } from 'react'
import { Briefcase, Building2, Download, FileSpreadsheet, FileText, Pencil, Plus, Upload, X } from 'lucide-react'
import { svcApi, type Applicant, type Company, type Drive, type DriveInput } from '../../api/services'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { Alert, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { cn } from '../../lib/cn'
import { useLoader } from '../../lib/useLoader'
import { Field, inputCls, localTime, StatusBadge, useAcadMeta } from './shared'

const pkg = (d: { ctcLpa: number | null; stipendPm: number | null; jobType: string }) =>
  d.jobType === 'INTERNSHIP' ? (d.stipendPm != null ? `₹${Number(d.stipendPm).toLocaleString('en-IN')}/month` : 'Internship') : d.ctcLpa != null ? `${d.ctcLpa} LPA` : 'Package not stated'

/** /academic/placements — training & placement: drives, applications and offers; students apply with their résumé. */
export default function PlacementsPage() {
  const { can } = useAuth()
  return can('placements.manage') || can('placements.view') ? <OfficerView manage={can('placements.manage')} /> : <StudentView />
}

// ---- Student ----------------------------------------------------------------------------------------------------------
function StudentView() {
  const [tab, setTab] = useState<'drives' | 'mine' | 'profile'>('drives')
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Placements" description="Open placement drives you can apply to, the progress of your applications, and your career profile." />
      <Tabs idPrefix="pl" label="Placements" value={tab} onChange={setTab} tabs={[{ id: 'drives', label: 'Drives' }, { id: 'mine', label: 'My applications' }, { id: 'profile', label: 'Career profile' }]} />
      {tab === 'drives' && <StudentDrives />}
      {tab === 'mine' && <MyApplications />}
      {tab === 'profile' && <Profile />}
    </div>
  )
}

function StudentDrives() {
  const toast = useToast()
  const list = useLoader(() => svcApi.drives(), [], 'Unable to load drives.')
  async function act(f: () => Promise<unknown>, msg: string) { try { await f(); toast.success(msg); list.reload() } catch (e) { toast.error(errorMessage(e, 'That did not work.')) } }
  if (list.loading && !list.data) return <Skeleton className="h-40" />
  if (list.error) return <ErrorState description={list.error} onRetry={list.reload} />
  if (!list.data?.length) return <Card><EmptyState icon={<Briefcase className="size-6" />} title="No placement drives yet" /></Card>
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {list.data.map((d) => {
        const st = d.student
        const active = st?.myStatus && st.myStatus !== 'WITHDRAWN'
        return (
          <Card key={d.id} className="flex flex-col gap-2 p-5">
            <div className="flex items-start justify-between gap-2">
              <div><div className="text-[15px] font-semibold">{d.roleTitle}</div><div className="text-[13px] text-ink-secondary">{d.company}{d.location ? ` · ${d.location}` : ''}</div></div>
              <StatusBadge status={active ? st!.myStatus! : d.status} />
            </div>
            <div className="text-[13px]">{pkg(d)} · {d.jobType === 'INTERNSHIP' ? 'Internship' : 'Full-time'} · apply by {d.applyByDate}{d.driveDate ? ` · drive ${d.driveDate}` : ''}</div>
            <div className="text-[12px] text-ink-tertiary">Eligibility: {d.courses ?? 'all courses'}{d.minPercent != null ? ` · min ${d.minPercent}%` : ''}{d.maxBacklogs != null ? ` · max ${d.maxBacklogs} backlog(s)` : ''}</div>
            {d.description && <p className="line-clamp-3 text-[13px] text-ink-secondary">{d.description}</p>}
            {st && !st.eligible && !active && <Alert tone="warning">{st.reasons.join('; ')}</Alert>}
            <div className="mt-auto flex gap-2 pt-1">
              {d.status === 'OPEN' && !active && st?.eligible && <Button size="sm" onClick={() => void act(() => svcApi.apply(d.id), `Applied to ${d.company}.`)}>Apply</Button>}
              {active && (st!.myStatus === 'APPLIED' || st!.myStatus === 'SHORTLISTED' || st!.myStatus === 'IN_PROCESS') &&
                <Button size="sm" variant="ghost" onClick={() => window.confirm('Withdraw your application?') && void act(() => svcApi.withdraw(d.id), 'Application withdrawn.')}>Withdraw</Button>}
            </div>
          </Card>
        )
      })}
    </div>
  )
}

function MyApplications() {
  const toast = useToast()
  const my = useLoader(() => svcApi.myPlacements(), [], 'Unable to load your applications.')
  async function respond(id: string, accept: boolean) {
    if (!window.confirm(accept ? 'Accept this offer? You cannot apply to further full-time drives after accepting.' : 'Decline this offer?')) return
    try { await svcApi.respondOffer(id, accept); toast.success(accept ? 'Offer accepted. Congratulations!' : 'Offer declined.'); my.reload() } catch (e) { toast.error(errorMessage(e, 'That did not work.')) }
  }
  const d = my.data
  if (my.loading && !d) return <Skeleton className="h-32" />
  if (my.error) return <ErrorState description={my.error} onRetry={my.reload} />
  if (!d || !d.student) return <EmptyState icon={<Briefcase className="size-6" />} title="No student profile" />
  return (
    <Card>
      {d.applications.length === 0 ? <EmptyState icon={<Briefcase className="size-6" />} title="You have not applied yet" /> : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead><tr><th className={table.th}>Company</th><th className={table.th}>Role</th><th className={table.th}>Status</th><th className={table.th}>Round</th><th className={table.th}>Offer</th><th className={table.th}>Updated</th><th className={table.th} /></tr></thead>
            <tbody>{d.applications.map((a) => (
              <tr key={a.id} className={table.row}>
                <td className={table.td}><b>{a.company}</b></td><td className={table.td}>{a.roleTitle}</td><td className={table.td}><StatusBadge status={a.status} /></td>
                <td className={table.td}>{a.roundName ?? '—'}</td><td className={table.td}>{a.offerCtcLpa != null ? `${a.offerCtcLpa} LPA` : '—'}</td><td className={table.td}>{localTime(a.updatedUtc)}</td>
                <td className={table.td}>{a.status === 'SELECTED' && <div className="flex gap-1"><Button size="sm" onClick={() => void respond(a.id, true)}>Accept</Button><Button size="sm" variant="secondary" onClick={() => void respond(a.id, false)}>Decline</Button></div>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function Profile() {
  const toast = useToast()
  const my = useLoader(() => svcApi.myPlacements(), [], 'Unable to load your profile.')
  const [f, setF] = useState<{ skills: string; linkedinUrl: string } | null>(null)
  const d = my.data
  if (my.loading && !d) return <Skeleton className="h-32" />
  if (my.error) return <ErrorState description={my.error} onRetry={my.reload} />
  if (!d || !d.student) return <EmptyState icon={<Briefcase className="size-6" />} title="No student profile" />
  const form = f ?? { skills: d.profile?.skills ?? '', linkedinUrl: d.profile?.linkedinUrl ?? '' }
  async function save() { try { await svcApi.saveProfile({ skills: form.skills || undefined, linkedinUrl: form.linkedinUrl || undefined }); toast.success('Profile saved.'); setF(null); my.reload() } catch (e) { toast.error(errorMessage(e, 'Not saved.')) } }
  async function upload(file: File) {
    const fd = new FormData(); fd.set('file', file)
    try { await svcApi.uploadResume(fd); toast.success('Résumé uploaded.'); my.reload() } catch (e) { toast.error(errorMessage(e, 'Upload failed.')) }
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <Card className="flex flex-col gap-3 p-5">
        <Field label="Skills"><textarea className={`${inputCls} h-20 py-2`} maxLength={500} value={form.skills} onChange={(e) => setF({ ...form, skills: e.target.value })} placeholder="Excel, SQL, presentation, …" /></Field>
        <Field label="LinkedIn profile (optional)"><input className={inputCls} maxLength={200} value={form.linkedinUrl} onChange={(e) => setF({ ...form, linkedinUrl: e.target.value })} placeholder="https://www.linkedin.com/in/…" /></Field>
        <div><Button size="sm" onClick={() => void save()}>Save profile</Button></div>
      </Card>
      <Card className="flex flex-col gap-3 p-5 text-[13px]">
        <div><div className="text-ink-tertiary">Overall result (published marks)</div><div className="text-2xl font-semibold">{d.percent != null ? `${d.percent}%` : '—'}</div><div className={cn(d.backlogs > 0 && 'text-red-600')}>{d.backlogs} backlog(s)</div></div>
        <div className="border-t border-line pt-3">
          <div className="font-medium">Résumé (PDF, up to 5 MB)</div>
          {d.profile?.resumeFileName ? <button type="button" className="mt-1 inline-flex items-center gap-1 text-brand-700 underline" onClick={() => void svcApi.downloadMyResume()}><FileText className="size-4" />{d.profile.resumeFileName}</button> : <div className="mt-1 text-amber-700">Upload your résumé before applying.</div>}
          <label className="mt-2 inline-flex cursor-pointer items-center gap-1 font-medium text-brand-700"><Upload className="size-4" /> {d.profile?.resumeFileName ? 'Replace' : 'Upload'}
            <input type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file) }} />
          </label>
        </div>
      </Card>
    </div>
  )
}

// ---- Placement officer / HOD ------------------------------------------------------------------------------------------
function OfficerView({ manage }: { manage: boolean }) {
  const [tab, setTab] = useState<'drives' | 'companies' | 'stats'>('drives')
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Placements" description="Companies, placement drives, applicants and offers. Opening a drive notifies every eligible student." />
      <Tabs idPrefix="plo" label="Placements" value={tab} onChange={setTab} tabs={[{ id: 'drives', label: 'Drives' }, { id: 'companies', label: 'Companies' }, { id: 'stats', label: 'Statistics' }]} />
      {tab === 'drives' && <OfficerDrives manage={manage} />}
      {tab === 'companies' && <Companies manage={manage} />}
      {tab === 'stats' && <Stats />}
    </div>
  )
}

function OfficerDrives({ manage }: { manage: boolean }) {
  const list = useLoader(() => svcApi.drives(), [], 'Unable to load drives.')
  const [edit, setEdit] = useState<Drive | 'new' | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Card>
      <CardHeader title="Drives" action={manage && <Button size="sm" leftIcon={<Plus className="size-4" />} onClick={() => setEdit('new')}>New drive</Button>} />
      {list.loading && !list.data ? <Skeleton className="m-5 h-24" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : !list.data?.length
        ? <EmptyState icon={<Briefcase className="size-6" />} title="No drives yet" description="Add a company, then create a drive." />
        : (
          <div className={table.wrap}>
            <table className={table.table}>
              <thead><tr><th className={table.th}>Company</th><th className={table.th}>Role</th><th className={table.th}>Package</th><th className={table.th}>Apply by</th><th className={table.th}>Applicants</th><th className={table.th}>Selected</th><th className={table.th}>Status</th></tr></thead>
              <tbody>{list.data.map((d) => (
                <tr key={d.id} className={`${table.row} cursor-pointer`} onClick={() => setOpen(d.id)}>
                  <td className={table.td}><b>{d.company}</b></td><td className={table.td}>{d.roleTitle}</td><td className={table.td}>{pkg(d)}</td><td className={table.td}>{d.applyByDate}</td>
                  <td className={table.td}>{d.applicants}</td><td className={table.td}>{d.selected}</td><td className={table.td}><StatusBadge status={d.status} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      {edit && <DriveDialog drive={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload() }} />}
      {open && <DriveManage id={open} manage={manage} onClose={() => setOpen(null)} onEdit={(d) => { setOpen(null); setEdit(d) }} onChanged={list.reload} />}
    </Card>
  )
}

function DriveManage({ id, manage, onClose, onEdit, onChanged }: { id: string; manage: boolean; onClose: () => void; onEdit: (d: Drive) => void; onChanged: () => void }) {
  const toast = useToast()
  const det = useLoader(() => svcApi.drive(id), [id], 'Unable to load the drive.')
  const [picked, setPicked] = useState<string[]>([])
  const [round, setRound] = useState<number | ''>('')
  async function act(f: () => Promise<unknown>, msg: string) { try { await f(); toast.success(msg); setPicked([]); det.reload(); onChanged() } catch (e) { toast.error(errorMessage(e, 'That did not work.')) } }
  const x = det.data
  const d = x?.drive
  function select(a: Applicant) {
    const v = window.prompt('Offer in lakhs per annum', String(a.offerCtcLpa ?? d?.ctcLpa ?? ''))
    if (v === null) return
    void act(() => svcApi.applicationStatus(a.id, { status: 'SELECTED', roundSeq: round || null, offerCtcLpa: v ? Number(v) : null }), `${a.name} selected.`)
  }
  return (
    <Dialog open onClose={onClose} size="lg" variant="drawer" title={d ? `${d.company} · ${d.roleTitle}` : 'Drive'} description={d ? `${pkg(d)} · apply by ${d.applyByDate}${d.location ? ` · ${d.location}` : ''}` : undefined}>
      {det.loading && !x ? <Skeleton className="h-48" /> : det.error || !x || !d ? <ErrorState description={det.error ?? ''} onRetry={det.reload} /> : (
        <div className="flex flex-col gap-4 text-[13px]">
          <div className="flex flex-wrap items-center gap-2"><StatusBadge status={d.status} /><span>Eligible: {d.courses ?? 'all courses'}{d.minPercent != null ? ` · min ${d.minPercent}%` : ''}{d.maxBacklogs != null ? ` · max ${d.maxBacklogs} backlog(s)` : ''}</span></div>
          {x.rounds.length > 0 && <div>Rounds: {x.rounds.map((r) => `${r.seq}. ${r.name}${r.date ? ` (${r.date})` : ''}`).join(' → ')}</div>}
          {d.description && <p className="whitespace-pre-wrap text-ink-secondary">{d.description}</p>}
          {manage && (
            <div className="flex flex-wrap gap-2">
              {(d.status === 'DRAFT' || d.status === 'CLOSED') && <Button size="sm" onClick={() => void act(() => svcApi.driveStatus(id, 'OPEN').then((r) => toast.success(`${r.notified} eligible student(s) notified.`)), 'Drive opened.')}>Open for applications</Button>}
              {d.status === 'OPEN' && <Button size="sm" variant="secondary" onClick={() => void act(() => svcApi.driveStatus(id, 'CLOSED'), 'Applications closed.')}>Close applications</Button>}
              {(d.status === 'OPEN' || d.status === 'CLOSED') && <Button size="sm" variant="secondary" onClick={() => void act(() => svcApi.driveStatus(id, 'COMPLETED'), 'Drive completed.')}>Mark completed</Button>}
              {d.status !== 'COMPLETED' && d.status !== 'CANCELLED' && <Button size="sm" variant="ghost" leftIcon={<Pencil className="size-4" />} onClick={() => onEdit(d)}>Edit</Button>}
              {d.status !== 'COMPLETED' && d.status !== 'CANCELLED' && <Button size="sm" variant="ghost" onClick={() => window.confirm('Cancel this drive? Applicants are notified.') && void act(() => svcApi.driveStatus(id, 'CANCELLED'), 'Drive cancelled.')}>Cancel drive</Button>}
            </div>
          )}
          <Card>
            <CardHeader title={`Applicants (${x.applications?.length ?? 0})`} action={(x.applications?.length ?? 0) > 0 && (
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" leftIcon={<Download className="size-4" />} onClick={() => void svcApi.exportApplicants(id, 'csv').catch((e) => toast.error(errorMessage(e, 'Export failed.')))}>CSV</Button>
                <Button size="sm" variant="secondary" leftIcon={<FileSpreadsheet className="size-4" />} onClick={() => void svcApi.exportApplicants(id, 'xlsx').catch((e) => toast.error(errorMessage(e, 'Export failed.')))}>Excel</Button>
              </div>
            )} />
            {manage && picked.length > 0 && (
              <div className="flex flex-wrap items-end gap-2 border-b border-line px-5 pb-3">
                <span className="pb-2">{picked.length} selected:</span>
                <Field label="Round"><select className={inputCls} value={round} onChange={(e) => setRound(e.target.value ? Number(e.target.value) : '')}><option value="">—</option>{x.rounds.map((r) => <option key={r.seq} value={r.seq}>{r.seq}. {r.name}</option>)}</select></Field>
                <Button size="sm" onClick={() => void act(() => svcApi.bulkStatus(picked, 'SHORTLISTED', round || null), 'Shortlisted.')}>Shortlist</Button>
                <Button size="sm" variant="secondary" onClick={() => void act(() => svcApi.bulkStatus(picked, 'IN_PROCESS', round || null), 'Moved to round.')}>Move to round</Button>
                <Button size="sm" variant="ghost" onClick={() => void act(() => svcApi.bulkStatus(picked, 'REJECTED', round || null), 'Marked not selected.')}>Not selected</Button>
              </div>
            )}
            {!x.applications?.length ? <EmptyState icon={<Briefcase className="size-6" />} title="No applicants yet" /> : (
              <div className={table.wrap}>
                <table className={table.table}>
                  <thead><tr>{manage && <th className={table.th} />}<th className={table.th}>Student</th><th className={table.th}>Class</th><th className={table.th}>Result</th><th className={table.th}>Status</th><th className={table.th}>Round</th><th className={table.th}>Résumé</th>{manage && <th className={table.th} />}</tr></thead>
                  <tbody>{x.applications.map((a) => (
                    <tr key={a.id} className={table.row}>
                      {manage && <td className={table.td}><input type="checkbox" aria-label={`Select ${a.name}`} disabled={a.status === 'WITHDRAWN' || a.status.startsWith('OFFER')} checked={picked.includes(a.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, a.id] : picked.filter((p) => p !== a.id))} /></td>}
                      <td className={table.td}><b>{a.name}</b><div className="text-[12px] text-ink-tertiary">{a.rollNo} · {a.email}</div></td>
                      <td className={table.td}>{a.division}</td>
                      <td className={table.td}>{a.percent != null ? `${a.percent}%` : '—'}{a.backlogs > 0 && <span className="text-red-600"> · {a.backlogs} backlog(s)</span>}</td>
                      <td className={table.td}><StatusBadge status={a.status} />{a.offerCtcLpa != null && <div className="text-[12px]">{a.offerCtcLpa} LPA</div>}</td>
                      <td className={table.td}>{a.roundSeq ? x.rounds.find((r) => r.seq === a.roundSeq)?.name ?? a.roundSeq : '—'}</td>
                      <td className={table.td}>{a.hasResume && <button type="button" className="text-brand-700 underline" onClick={() => void svcApi.downloadResume(a.id, `${a.name}.pdf`).catch((e) => toast.error(errorMessage(e, 'Download failed.')))}>PDF</button>}</td>
                      {manage && <td className={table.td}>{!a.status.startsWith('OFFER') && a.status !== 'WITHDRAWN' && <Button size="sm" variant="secondary" onClick={() => select(a)}>Select</Button>}</td>}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </Dialog>
  )
}

function DriveDialog({ drive, onClose, onSaved }: { drive: Drive | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const meta = useAcadMeta()
  const companies = useLoader(() => svcApi.companies(), [], '')
  const detail = useLoader(() => drive ? svcApi.drive(drive.id) : Promise.resolve(null), [drive?.id], '')
  const [f, setF] = useState<DriveInput | null>(drive ? null : { companyId: 0, roleTitle: '', description: '', jobType: 'FULL_TIME', ctcLpa: null, stipendPm: null, location: '', minPercent: null, maxBacklogs: null, applyByDate: '', driveDate: null, courses: [], rounds: [{ name: 'Aptitude test' }, { name: 'Interview' }] })
  const [busy, setBusy] = useState(false)
  const form: DriveInput | null = f ?? (drive && detail.data ? {
    companyId: drive.companyId, roleTitle: drive.roleTitle, description: drive.description ?? '', jobType: drive.jobType, ctcLpa: drive.ctcLpa, stipendPm: drive.stipendPm, location: drive.location ?? '',
    minPercent: drive.minPercent, maxBacklogs: drive.maxBacklogs, applyByDate: drive.applyByDate, driveDate: drive.driveDate,
    courses: detail.data.courses.map((c) => ({ courseId: c.courseId, yearOfStudy: c.yearOfStudy })), rounds: detail.data.rounds.map((r) => ({ name: r.name, date: r.date })),
  } : null)
  if (!form) return <Dialog open onClose={onClose} title="Edit drive"><Skeleton className="h-40" /></Dialog>
  const set = (p: Partial<DriveInput>) => setF({ ...form, ...p })
  const num = (v: string) => (v === '' ? null : Number(v))
  async function save() {
    setBusy(true)
    try { await svcApi.saveDrive(drive?.id ?? null, { ...form!, rounds: form!.rounds.filter((r) => r.name.trim()) }); toast.success(drive ? 'Drive updated.' : 'Drive created as a draft. Open it when ready.'); onSaved() }
    catch (e) { toast.error(errorMessage(e, 'The drive was not saved.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} size="lg" title={drive ? 'Edit drive' : 'New placement drive'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!form.companyId || !form.roleTitle.trim() || !form.applyByDate} onClick={() => void save()}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Company"><select className={inputCls} value={form.companyId} onChange={(e) => set({ companyId: Number(e.target.value) })}><option value={0}>Choose…</option>{companies.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Role"><input className={inputCls} maxLength={150} value={form.roleTitle} onChange={(e) => set({ roleTitle: e.target.value })} /></Field>
        <Field label="Type"><select className={inputCls} value={form.jobType} onChange={(e) => set({ jobType: e.target.value })}><option value="FULL_TIME">Full-time</option><option value="INTERNSHIP">Internship</option></select></Field>
        {form.jobType === 'FULL_TIME'
          ? <Field label="Package (LPA)"><input type="number" step="0.1" min={0} className={inputCls} value={form.ctcLpa ?? ''} onChange={(e) => set({ ctcLpa: num(e.target.value) })} /></Field>
          : <Field label="Stipend per month (₹)"><input type="number" min={0} className={inputCls} value={form.stipendPm ?? ''} onChange={(e) => set({ stipendPm: num(e.target.value) })} /></Field>}
        <Field label="Location"><input className={inputCls} maxLength={150} value={form.location ?? ''} onChange={(e) => set({ location: e.target.value })} /></Field>
        <Field label="Last date to apply"><input type="date" className={inputCls} value={form.applyByDate} onChange={(e) => set({ applyByDate: e.target.value })} /></Field>
        <Field label="Drive date (optional)"><input type="date" className={inputCls} value={form.driveDate ?? ''} onChange={(e) => set({ driveDate: e.target.value || null })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Minimum %"><input type="number" min={0} max={100} className={inputCls} value={form.minPercent ?? ''} onChange={(e) => set({ minPercent: num(e.target.value) })} /></Field>
          <Field label="Max backlogs"><input type="number" min={0} className={inputCls} value={form.maxBacklogs ?? ''} onChange={(e) => set({ maxBacklogs: num(e.target.value) })} /></Field>
        </div>
        <div className="sm:col-span-2">
          <div className="mb-1 text-[13px] font-medium">Eligible courses (none ticked = all)</div>
          <div className="flex flex-wrap gap-3">
            {meta.data?.courses.filter((c) => c.isActive).map((c) => {
              const cur = form.courses.find((x) => x.courseId === c.id)
              return (
                <span key={c.id} className="flex items-center gap-1 text-[13px]">
                  <input type="checkbox" checked={!!cur} onChange={(e) => set({ courses: e.target.checked ? [...form.courses, { courseId: c.id, yearOfStudy: null }] : form.courses.filter((x) => x.courseId !== c.id) })} /> {c.code}
                  {cur && <select className="h-7 rounded border border-line px-1 text-[12px]" value={cur.yearOfStudy ?? ''} onChange={(e) => set({ courses: form.courses.map((x) => (x.courseId === c.id ? { ...x, yearOfStudy: e.target.value ? Number(e.target.value) : null } : x)) })}>
                    <option value="">any year</option>{Array.from({ length: c.durationYears }, (_, k) => <option key={k} value={k + 1}>year {k + 1}</option>)}
                  </select>}
                </span>
              )
            })}
          </div>
        </div>
        <div className="sm:col-span-2">
          <div className="mb-1 text-[13px] font-medium">Rounds</div>
          {form.rounds.map((r, k) => (
            <div key={k} className="mb-1 flex gap-2">
              <input className={cn(inputCls, 'flex-1')} maxLength={100} value={r.name} onChange={(e) => set({ rounds: form.rounds.map((x, j) => (j === k ? { ...x, name: e.target.value } : x)) })} aria-label={`Round ${k + 1}`} />
              <input type="date" className={inputCls} value={r.date ?? ''} onChange={(e) => set({ rounds: form.rounds.map((x, j) => (j === k ? { ...x, date: e.target.value || null } : x)) })} aria-label={`Round ${k + 1} date`} />
              <Button variant="ghost" size="sm" aria-label="Remove round" onClick={() => set({ rounds: form.rounds.filter((_, j) => j !== k) })}><X className="size-4" /></Button>
            </div>
          ))}
          <Button variant="ghost" size="sm" leftIcon={<Plus className="size-4" />} onClick={() => set({ rounds: [...form.rounds, { name: '' }] })}>Add round</Button>
        </div>
        <div className="sm:col-span-2"><Field label="Job description"><textarea className={`${inputCls} h-28 py-2`} maxLength={4000} value={form.description ?? ''} onChange={(e) => set({ description: e.target.value })} /></Field></div>
      </div>
    </Dialog>
  )
}

function Companies({ manage }: { manage: boolean }) {
  const toast = useToast()
  const list = useLoader(() => svcApi.companies(), [], 'Unable to load companies.')
  const [edit, setEdit] = useState<Company | 'new' | null>(null)
  const empty = { name: '', industry: '', website: '', contactName: '', contactEmail: '', contactPhone: '' }
  const [f, setF] = useState(empty)
  const [busy, setBusy] = useState(false)
  function start(c: Company | 'new') { setEdit(c); setF(c === 'new' ? empty : { name: c.name, industry: c.industry ?? '', website: c.website ?? '', contactName: c.contactName ?? '', contactEmail: c.contactEmail ?? '', contactPhone: c.contactPhone ?? '' }) }
  async function save() {
    setBusy(true)
    try {
      const b = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null])) as Omit<Company, 'id' | 'drives'>
      await svcApi.saveCompany(edit === 'new' ? null : edit!.id, b); setEdit(null); list.reload()
    } catch (e) { toast.error(errorMessage(e, 'Not saved.')) } finally { setBusy(false) }
  }
  return (
    <Card>
      <CardHeader title="Companies" action={manage && <Button size="sm" leftIcon={<Plus className="size-4" />} onClick={() => start('new')}>Add company</Button>} />
      {list.loading && !list.data ? <Skeleton className="m-5 h-24" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : !list.data?.length
        ? <EmptyState icon={<Building2 className="size-6" />} title="No companies yet" />
        : (
          <div className={table.wrap}>
            <table className={table.table}>
              <thead><tr><th className={table.th}>Company</th><th className={table.th}>Industry</th><th className={table.th}>Contact</th><th className={table.th}>Drives</th>{manage && <th className={table.th} />}</tr></thead>
              <tbody>{list.data.map((c) => (
                <tr key={c.id} className={table.row}>
                  <td className={table.td}><b>{c.name}</b>{c.website && <div className="text-[12px]"><a className="text-brand-700 underline" href={c.website} target="_blank" rel="noreferrer noopener">{c.website}</a></div>}</td>
                  <td className={table.td}>{c.industry ?? '—'}</td><td className={table.td}>{[c.contactName, c.contactEmail, c.contactPhone].filter(Boolean).join(' · ') || '—'}</td><td className={table.td}>{c.drives}</td>
                  {manage && <td className={table.td}><Button size="sm" variant="ghost" aria-label="Edit" onClick={() => start(c)}><Pencil className="size-4" /></Button></td>}
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      {edit && (
        <Dialog open onClose={() => setEdit(null)} title={edit === 'new' ? 'Add company' : 'Edit company'}
          footer={<><Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button><Button loading={busy} disabled={!f.name.trim()} onClick={() => void save()}>Save</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            {([['name', 'Company name'], ['industry', 'Industry'], ['website', 'Website (https://…)'], ['contactName', 'Contact person'], ['contactEmail', 'Contact email'], ['contactPhone', 'Contact phone']] as const).map(([k, l]) => (
              <Field key={k} label={l}><input className={inputCls} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
            ))}
          </div>
        </Dialog>
      )}
    </Card>
  )
}

function Stats() {
  const s = useLoader(() => svcApi.placementStats(), [], 'Unable to load statistics.')
  const d = s.data
  if (s.loading && !d) return <Skeleton className="h-40" />
  if (s.error || !d) return <ErrorState description={s.error ?? ''} onRetry={s.reload} />
  const tiles: [string, string][] = [
    ['Students placed', String(d.totals.studentsPlaced)], ['Students applied', String(d.totals.studentsApplied)], ['Offers', String(d.totals.offers)],
    ['Highest package', d.totals.highestLpa != null ? `${d.totals.highestLpa} LPA` : '—'], ['Average package', d.totals.averageLpa != null ? `${d.totals.averageLpa} LPA` : '—'],
    ['Median package', d.medianLpa != null ? `${d.medianLpa} LPA` : '—'], ['Drives', String(d.totals.drives)], ['Companies', String(d.totals.companies)],
  ]
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-4">{tiles.map(([k, v]) => <Card key={k} className="p-4"><div className="text-[12px] text-ink-secondary">{k}</div><div className="mt-1 text-xl font-semibold">{v}</div></Card>)}</div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardHeader title="By company" />
          <div className={table.wrap}><table className={table.table}><thead><tr><th className={table.th}>Company</th><th className={table.th}>Applications</th><th className={table.th}>Selected</th><th className={table.th}>Highest</th></tr></thead>
            <tbody>{d.byCompany.map((c) => <tr key={c.company} className={table.row}><td className={table.td}>{c.company}</td><td className={table.td}>{c.applications}</td><td className={table.td}>{c.selected}</td><td className={table.td}>{c.highestLpa != null ? `${c.highestLpa} LPA` : '—'}</td></tr>)}</tbody></table></div>
        </Card>
        <Card><CardHeader title="By course (full-time offers)" />
          <div className={table.wrap}><table className={table.table}><thead><tr><th className={table.th}>Course</th><th className={table.th}>Students</th><th className={table.th}>Placed</th><th className={table.th}>%</th></tr></thead>
            <tbody>{d.byCourse.map((c) => <tr key={c.course} className={table.row}><td className={table.td}>{c.course}</td><td className={table.td}>{c.students}</td><td className={table.td}>{c.placed}</td><td className={table.td}>{c.students ? Math.round((100 * c.placed) / c.students) : 0}%</td></tr>)}</tbody></table></div>
        </Card>
      </div>
    </div>
  )
}
