import { useEffect, useState } from 'react'
import { Archive, Download, FileSpreadsheet, FolderPlus, Megaphone, Plus, Upload, Wrench } from 'lucide-react'
import { acadApi, todayYmd, type Analytics, type NotificationPrefs, type Notice, type Ticket } from '../../api/academic'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader, StatCard } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { Alert, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { useLoader } from '../../lib/useLoader'
import { Field, formatBytes, inputCls, localTime, StaffSelect, StatusBadge, useAcadMeta } from './shared'

// ---- Maintenance -------------------------------------------------------------------------------------------------
const CATEGORIES = ['AC', 'FAN', 'PROJECTOR', 'SMART_BOARD', 'COMPUTER', 'FURNITURE', 'NETWORK', 'ELECTRICAL', 'OTHER']

/** /academic/maintenance — report classroom problems with a photo; maintenance staff work the queue. */
export function MaintenancePage() {
  const { can } = useAuth()
  const toast = useToast()
  const meta = useAcadMeta()
  const scopes = [{ id: 'mine' as const, label: 'My tickets' }, ...(can('maintenance.resolve') ? [{ id: 'assigned' as const, label: 'Assigned to me' }] : []), ...(can('maintenance.manage') ? [{ id: 'all' as const, label: 'All tickets' }] : [])]
  const [scope, setScope] = useState<'mine' | 'assigned' | 'all'>(can('maintenance.manage') ? 'all' : can('maintenance.resolve') ? 'assigned' : 'mine')
  const list = useLoader(() => acadApi.tickets(scope), [scope], 'Unable to load tickets.')
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState<Ticket | null>(null)
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Maintenance" description="Report a classroom problem; the maintenance team is notified, and you are told when it is fixed."
        actions={can('maintenance.report') && <Button leftIcon={<Plus className="size-4" />} onClick={() => setOpen(true)}>Report a problem</Button>} />
      {scopes.length > 1 && <Tabs idPrefix="mt" label="Tickets" value={scope} onChange={setScope} tabs={scopes} />}
      <Card>
        {list.loading && !list.data ? <Skeleton className="m-5 h-32" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : list.data?.length === 0
          ? <EmptyState icon={<Wrench className="size-6" />} title="No tickets" />
          : (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead><tr><th className={table.th}>Ticket</th><th className={table.th}>Room</th><th className={table.th}>Problem</th><th className={table.th}>Priority</th><th className={table.th}>Assigned</th><th className={table.th}>Status</th></tr></thead>
                <tbody>
                  {list.data?.map((t) => (
                    <tr key={t.code} className={`${table.row} cursor-pointer`} onClick={() => setSel(t)}>
                      <td className={table.td}><b>{t.code}</b><div className="text-[12px] text-ink-tertiary">{localTime(t.createdUtc)}</div></td>
                      <td className={table.td}>{t.roomCode}</td>
                      <td className={table.td}>{t.category.replace('_', ' ').toLowerCase()}: {t.description}</td>
                      <td className={table.td}><StatusBadge status={t.priority} /></td>
                      <td className={table.td}>{t.assignedTo ?? '—'}</td>
                      <td className={table.td}><StatusBadge status={t.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>
      {open && meta.data && <TicketDialog rooms={meta.data.rooms} onClose={() => setOpen(false)} onDone={(code) => { setOpen(false); toast.success(`Ticket ${code} reported.`); list.reload() }} />}
      {sel && <TicketDetail t={sel} onClose={() => setSel(null)} onChanged={() => { setSel(null); list.reload() }} />}
    </div>
  )
}

function TicketDialog({ rooms, onClose, onDone }: { rooms: { id: number; code: string; name: string }[]; onClose: () => void; onDone: (code: string) => void }) {
  const toast = useToast()
  const [f, setF] = useState({ roomId: 0, category: 'PROJECTOR', priority: 'MEDIUM', description: '' })
  const [photo, setPhoto] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    const form = new FormData()
    Object.entries(f).forEach(([k, v]) => form.set(k, String(v)))
    if (photo) form.set('photo', photo)
    setBusy(true)
    try { onDone((await acadApi.createTicket(form)).code) } catch (e) { toast.error(errorMessage(e, 'The ticket could not be reported.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title="Report a problem" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.roomId || !f.description.trim()} onClick={() => void save()}>Report</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Room"><select className={inputCls} value={f.roomId} onChange={(e) => setF({ ...f, roomId: Number(e.target.value) })}><option value={0}>Choose…</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.code} — {r.name}</option>)}</select></Field>
        <Field label="Category"><select className={inputCls} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{c.replace('_', ' ').toLowerCase()}</option>)}</select></Field>
        <Field label="Priority"><select className={inputCls} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High (notifies at once)</option></select></Field>
        <Field label="Photo (optional)"><input type="file" accept="image/png,image/jpeg,image/webp" className="text-[13px]" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} /></Field>
        <div className="sm:col-span-2"><Field label="What is wrong?"><textarea className={`${inputCls} h-24 py-2`} maxLength={1000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
      </div>
    </Dialog>
  )
}

function TicketDetail({ t, onClose, onChanged }: { t: Ticket; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth()
  const toast = useToast()
  const history = useLoader(() => acadApi.ticketHistory(t.code), [t.code], '')
  const [assignee, setAssignee] = useState({ id: t.assignedToId ?? '', name: t.assignedTo ?? '' })
  const [remarks, setRemarks] = useState('')
  async function act(f: () => Promise<unknown>) { try { await f(); toast.success('Ticket updated.'); onChanged() } catch (e) { toast.error(errorMessage(e, 'Not updated.')) } }
  const next = t.status === 'ASSIGNED' || t.status === 'OPEN' ? 'IN_PROGRESS' : t.status === 'IN_PROGRESS' ? 'RESOLVED' : t.status === 'RESOLVED' ? 'CLOSED' : null
  return (
    <Dialog open onClose={onClose} size="lg" variant="drawer" title={`${t.code} · ${t.roomCode}`} description={`${t.category.replace('_', ' ').toLowerCase()} · reported by ${t.reportedBy}`}>
      <div className="flex flex-col gap-4 text-[13px]">
        <p>{t.description}</p>
        {t.hasPhoto && <img src={acadApi.ticketPhotoUrl(t.code)} alt="Reported problem" className="max-h-64 rounded-lg border border-line object-contain" />}
        {can('maintenance.manage') && t.status !== 'CLOSED' && (
          <div className="flex items-end gap-2">
            <div className="flex-1"><StaffSelect label="Assign to" value={assignee.id} initialName={assignee.name} onChange={(id, name) => setAssignee({ id, name })} /></div>
            <Button disabled={!assignee.id} onClick={() => void act(() => acadApi.assignTicket(t.code, assignee.id))}>Assign</Button>
          </div>
        )}
        {next && (can('maintenance.resolve') || can('maintenance.manage') || next === 'CLOSED') && (
          <div className="flex items-end gap-2">
            <div className="flex-1"><Field label="Remarks"><input className={inputCls} maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field></div>
            <Button onClick={() => void act(() => acadApi.ticketStatus(t.code, next, remarks || undefined))}>Mark {next.replace('_', ' ').toLowerCase()}</Button>
          </div>
        )}
        <div>
          <h3 className="mb-2 font-semibold">History</h3>
          <ol className="flex flex-col gap-1.5">
            {history.data?.map((h, i) => <li key={i}><StatusBadge status={h.status} /> {h.byName} · {localTime(h.utc)}{h.remarks && ` — ${h.remarks}`}</li>)}
          </ol>
        </div>
      </div>
    </Dialog>
  )
}

// ---- Resources ---------------------------------------------------------------------------------------------------
/** /academic/resources — folders of notes and files; files can be limited to a department or a class. */
export function ResourcesPage() {
  const { can } = useAuth()
  const toast = useToast()
  const meta = useAcadMeta()
  const folders = useLoader(() => acadApi.folders(), [], 'Unable to load folders.')
  const [folderId, setFolderId] = useState<number | undefined>()
  const files = useLoader(() => acadApi.files(folderId), [folderId], 'Unable to load files.')
  const [upload, setUpload] = useState(false)
  async function newFolder() {
    const name = window.prompt('Folder name')
    if (!name?.trim()) return
    try { const r = await acadApi.createFolder({ name: name.trim() }); folders.reload(); setFolderId(r.id) } catch (e) { toast.error(errorMessage(e, 'Not created.')) }
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Resource library" description="Notes, slides and documents. Files marked for a class are visible only to that class and its faculty."
        actions={can('resources.manage') && <div className="flex gap-2"><Button variant="secondary" leftIcon={<FolderPlus className="size-4" />} onClick={() => void newFolder()}>New folder</Button><Button leftIcon={<Upload className="size-4" />} disabled={!folderId} onClick={() => setUpload(true)}>Upload</Button></div>} />
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Card className="p-2">
          <button type="button" className={`w-full rounded-md px-3 py-2 text-left text-[13px] ${folderId === undefined ? 'bg-brand-50 font-semibold' : ''}`} onClick={() => setFolderId(undefined)}>All files</button>
          {folders.data?.map((f) => (
            <button key={f.id} type="button" className={`w-full rounded-md px-3 py-2 text-left text-[13px] ${folderId === f.id ? 'bg-brand-50 font-semibold' : ''}`} onClick={() => setFolderId(f.id)}>
              {f.name} <span className="text-ink-tertiary">({f.fileCount})</span>
            </button>
          ))}
        </Card>
        <Card>
          {files.loading && !files.data ? <Skeleton className="m-5 h-32" /> : files.error ? <ErrorState description={files.error} onRetry={files.reload} /> : files.data?.length === 0
            ? <EmptyState title="No files here" description={can('resources.manage') ? 'Choose a folder and upload a file.' : undefined} />
            : (
              <ul className="divide-y divide-line">
                {files.data?.map((f) => (
                  <li key={f.id} className="flex items-center gap-3 px-5 py-3 text-[13px]">
                    <div className="min-w-0 flex-1"><div className="truncate font-semibold">{f.fileName}</div><div className="text-ink-secondary">{formatBytes(f.sizeBytes)} · {f.visibility === 'DIVISION' ? f.division : f.visibility === 'DEPARTMENT' ? `Department ${f.departmentCode}` : 'Everyone'} · {localTime(f.uploadedUtc)}</div></div>
                    <Button size="sm" variant="secondary" leftIcon={<Download className="size-4" />} onClick={() => acadApi.downloadResource(f).catch((e) => toast.error(errorMessage(e, 'Download failed.')))}>Download</Button>
                    {f.isMine && <Button size="sm" variant="ghost" onClick={() => acadApi.deleteFile(f.id).then(files.reload).catch((e) => toast.error(errorMessage(e, 'Not removed.')))}>Remove</Button>}
                  </li>
                ))}
              </ul>
            )}
        </Card>
      </div>
      {upload && folderId && meta.data && <UploadDialog folderId={folderId} divisions={meta.data.divisions} onClose={() => setUpload(false)} onDone={() => { setUpload(false); files.reload(); folders.reload() }} />}
    </div>
  )
}

function UploadDialog({ folderId, divisions, onClose, onDone }: { folderId: number; divisions: { id: number; label: string }[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [file, setFile] = useState<File | null>(null)
  const [visibility, setVisibility] = useState('ALL')
  const [divisionId, setDivisionId] = useState(0)
  const [busy, setBusy] = useState(false)
  async function save() {
    if (!file) return
    const form = new FormData()
    form.set('folderId', String(folderId)); form.set('visibility', visibility); if (divisionId) form.set('divisionId', String(divisionId)); form.set('file', file)
    setBusy(true)
    try { await acadApi.uploadFile(form); toast.success('Uploaded.'); onDone() } catch (e) { toast.error(errorMessage(e, 'Upload failed.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title="Upload a file" description="PDF, Office (docx/xlsx/pptx without macros), images, text, CSV or ZIP, up to 25 MB."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!file || (visibility === 'DIVISION' && !divisionId)} onClick={() => void save()}>Upload</Button></>}>
      <div className="flex flex-col gap-3">
        <input type="file" className="text-[13px]" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="File" />
        <Field label="Who can see it"><select className={inputCls} value={visibility} onChange={(e) => setVisibility(e.target.value)}><option value="ALL">Everyone in the college</option><option value="DEPARTMENT">My department</option><option value="DIVISION">One class</option></select></Field>
        {visibility === 'DIVISION' && <Field label="Class"><select className={inputCls} value={divisionId} onChange={(e) => setDivisionId(Number(e.target.value))}><option value={0}>Choose…</option>{divisions.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>}
      </div>
    </Dialog>
  )
}

// ---- Notices -----------------------------------------------------------------------------------------------------
const NOTICE_CATEGORIES = ['COLLEGE', 'DEPARTMENT', 'EXAM', 'TIMETABLE', 'EVENT', 'EMERGENCY']

/** /notices — the college notice board, plus each person's notification settings. */
export function NoticesPage() {
  const { can } = useAuth()
  const toast = useToast()
  const [tab, setTab] = useState<'board' | 'settings'>('board')
  const [category, setCategory] = useState('')
  const list = useLoader(() => acadApi.notices(category || undefined), [category], 'Unable to load notices.')
  const [edit, setEdit] = useState<Notice | 'new' | null>(null)
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Notice board" description="College, department, exam, timetable and event notices. Emergency notices reach everyone at once."
        actions={can('notices.publish') && <Button leftIcon={<Megaphone className="size-4" />} onClick={() => setEdit('new')}>Publish notice</Button>} />
      <Tabs idPrefix="nb" label="Notices" value={tab} onChange={setTab} tabs={[{ id: 'board', label: 'Notices' }, { id: 'settings', label: 'My notification settings' }]} />
      {tab === 'board' ? (
        <>
          <div className="flex flex-wrap gap-2">
            {['', ...NOTICE_CATEGORIES].map((c) => <Button key={c} size="sm" variant={category === c ? 'primary' : 'secondary'} onClick={() => setCategory(c)}>{c ? c.toLowerCase() : 'All'}</Button>)}
          </div>
          {list.loading && !list.data ? <Skeleton className="h-40" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : list.data?.length === 0 ? <Card><EmptyState title="No notices" /></Card> : (
            <div className="flex flex-col gap-3">
              {list.data?.map((n) => (
                <Card key={n.id} className={`p-5 ${n.category === 'EMERGENCY' ? 'border-danger' : ''}`}>
                  <div className="flex flex-wrap items-start gap-2">
                    <StatusBadge status={n.category === 'EMERGENCY' ? 'EMERGENCY' : 'DRAFT'}>{n.category.toLowerCase()}</StatusBadge>
                    <h2 className="flex-1 text-[15px] font-semibold">{n.title}</h2>
                    {can('notices.publish') && <><Button size="sm" variant="ghost" onClick={() => setEdit(n)}>Edit</Button><Button size="sm" variant="ghost" leftIcon={<Archive className="size-4" />} onClick={() => acadApi.archiveNotice(n.id).then(list.reload).catch((e) => toast.error(errorMessage(e, 'Not archived.')))}>Archive</Button></>}
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-[13.5px]">{n.body}</p>
                  <p className="mt-2 text-[12px] text-ink-tertiary">{n.publishedBy} · {localTime(n.publishedUtc)}{n.departmentName && ` · ${n.departmentName}`}{n.expiresUtc && ` · until ${localTime(n.expiresUtc)}`}</p>
                </Card>
              ))}
            </div>
          )}
        </>
      ) : <PrefsCard />}
      {edit && <NoticeDialog notice={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); list.reload() }} />}
    </div>
  )
}

function NoticeDialog({ notice, onClose, onDone }: { notice: Notice | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ category: notice?.category ?? 'COLLEGE', title: notice?.title ?? '', body: notice?.body ?? '', departmentCode: notice?.departmentCode ?? '', expiresDate: '' })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try { await acadApi.saveNotice(notice?.id ?? null, { ...f, departmentCode: f.departmentCode || null, expiresDate: f.expiresDate || null }); toast.success(notice ? 'Notice updated.' : 'Notice published.'); onDone() }
    catch (e) { toast.error(errorMessage(e, 'Not saved.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={notice ? 'Edit notice' : 'Publish notice'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.title.trim() || !f.body.trim()} onClick={() => void save()}>{notice ? 'Save' : 'Publish'}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Category"><select className={inputCls} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as Notice['category'] })}>{NOTICE_CATEGORIES.map((c) => <option key={c} value={c}>{c.toLowerCase()}</option>)}</select></Field>
        <Field label="Department code (blank = whole college)"><input className={inputCls} value={f.departmentCode} onChange={(e) => setF({ ...f, departmentCode: e.target.value.toUpperCase() })} /></Field>
        <div className="sm:col-span-2"><Field label="Title"><input className={inputCls} maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
        <div className="sm:col-span-2"><Field label="Notice"><textarea className={`${inputCls} h-32 py-2`} maxLength={4000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field></div>
        <Field label="Show until (optional)"><input type="date" className={inputCls} value={f.expiresDate} onChange={(e) => setF({ ...f, expiresDate: e.target.value })} /></Field>
      </div>
      {f.category === 'EMERGENCY' && <div className="mt-3"><Alert tone="danger">Emergency notices ignore everyone's notification settings and quiet hours.</Alert></div>}
    </Dialog>
  )
}

function PrefsCard() {
  const toast = useToast()
  const prefs = useLoader(() => acadApi.prefs(), [], 'Unable to load settings.')
  const [f, setF] = useState<NotificationPrefs | null>(null)
  useEffect(() => { if (prefs.data) setF(prefs.data) }, [prefs.data])
  if (!f) return prefs.error ? <ErrorState description={prefs.error} onRetry={prefs.reload} /> : <Skeleton className="h-40" />
  const box = (k: keyof NotificationPrefs, label: string) => (
    <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={f[k] as boolean} onChange={(e) => setF({ ...f, [k]: e.target.checked })} /> {label}</label>
  )
  return (
    <Card className="flex max-w-xl flex-col gap-3 p-5">
      <CardHeader className="px-0 pt-0" title="Notification settings" subtitle="Choose which Smart Class notifications you get. Emergency notices always arrive." />
      {box('timetableOn', 'Timetable, room changes and lecture updates')}
      {box('meetingsOn', 'Online class invitations')}
      {box('approvalsOn', 'Approvals (bookings, substitutions, moderation)')}
      {box('maintenanceOn', 'Maintenance tickets')}
      <div className="border-t border-line pt-3">{box('quietEnabled', 'Quiet hours (notifications are kept in the bell but not pushed live)')}</div>
      {f.quietEnabled && (
        <div className="flex gap-3">
          <Field label="From"><input type="time" className={inputCls} value={f.quietStart} onChange={(e) => setF({ ...f, quietStart: e.target.value })} /></Field>
          <Field label="To"><input type="time" className={inputCls} value={f.quietEnd} onChange={(e) => setF({ ...f, quietEnd: e.target.value })} /></Field>
        </div>
      )}
      <div><Button onClick={() => acadApi.savePrefs(f).then(() => toast.success('Saved.')).catch((e) => toast.error(errorMessage(e, 'Not saved.')))}>Save</Button></div>
    </Card>
  )
}

// ---- Exams -------------------------------------------------------------------------------------------------------
/** /academic/exams — exams and events: rooms, automatic seating (alternating classes), invigilators, publish. */
export function ExamsPage() {
  const toast = useToast()
  const meta = useAcadMeta()
  const list = useLoader(() => acadApi.exams(), [], 'Unable to load exams.')
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState<number | null>(null)
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Exams & events" description="Choose classes and rooms, generate seating, then publish: students see their room and seat, invigilators their duty."
        actions={<Button leftIcon={<Plus className="size-4" />} onClick={() => setOpen(true)}>New exam or event</Button>} />
      <Card>
        {list.loading && !list.data ? <Skeleton className="m-5 h-32" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : list.data?.length === 0 ? <EmptyState title="No exams yet" /> : (
          <div className={table.wrap}>
            <table className={table.table}>
              <thead><tr><th className={table.th}>Name</th><th className={table.th}>When</th><th className={table.th}>Rooms</th><th className={table.th}>Seated</th><th className={table.th}>Status</th></tr></thead>
              <tbody>
                {list.data?.map((x) => (
                  <tr key={x.id} className={`${table.row} cursor-pointer`} onClick={() => setSel(x.id)}>
                    <td className={table.td}><b>{x.name}</b> <span className="text-ink-tertiary">({x.kind.toLowerCase()})</span></td>
                    <td className={table.td}>{x.date} {x.startTime}–{x.endTime}</td>
                    <td className={table.td}>{x.roomCount}</td>
                    <td className={table.td}>{x.seated}/{x.students}</td>
                    <td className={table.td}><StatusBadge status={x.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {open && meta.data && <ExamDialog meta={meta.data} onClose={() => setOpen(false)} onDone={(id) => { setOpen(false); list.reload(); setSel(id) }} />}
      {sel && <ExamDetailDialog id={sel} onClose={() => setSel(null)} onChanged={() => { list.reload() }} toastError={(e) => toast.error(e)} />}
    </div>
  )
}

function ExamDialog({ meta, onClose, onDone }: { meta: NonNullable<ReturnType<typeof useAcadMeta>['data']>; onClose: () => void; onDone: (id: number) => void }) {
  const toast = useToast()
  const [f, setF] = useState({ name: '', kind: 'EXAM', date: todayYmd(), startTime: '10:00', endTime: '12:00' })
  const [divs, setDivs] = useState<number[]>([])
  const [rooms, setRooms] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const toggle = (arr: number[], v: number) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])
  async function save() {
    setBusy(true)
    try { onDone((await acadApi.createExam({ ...f, divisionIds: divs, roomIds: rooms })).id) } catch (e) { toast.error(errorMessage(e, 'Not created.')) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} size="lg" title="New exam or event" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.name.trim() || !divs.length || !rooms.length} onClick={() => void save()}>Create</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Name"><input className={inputCls} maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field></div>
        <Field label="Kind"><select className={inputCls} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="EXAM">Exam</option><option value="SEMINAR">Seminar</option><option value="WORKSHOP">Workshop</option><option value="EVENT">Event</option></select></Field>
        <Field label="Date"><input type="date" className={inputCls} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Start"><input type="time" className={inputCls} value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
        <Field label="End"><input type="time" className={inputCls} value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        <fieldset className="flex flex-col gap-1 text-[13px]"><legend className="mb-1 font-medium">Classes</legend>{meta.divisions.map((d) => <label key={d.id}><input type="checkbox" checked={divs.includes(d.id)} onChange={() => setDivs(toggle(divs, d.id))} /> {d.label} ({d.studentCount})</label>)}</fieldset>
        <fieldset className="flex flex-col gap-1 text-[13px]"><legend className="mb-1 font-medium">Rooms</legend>{meta.rooms.filter((r) => r.status === 'ACTIVE').map((r) => <label key={r.id}><input type="checkbox" checked={rooms.includes(r.id)} onChange={() => setRooms(toggle(rooms, r.id))} /> {r.code} ({r.capacity} seats)</label>)}</fieldset>
      </div>
    </Dialog>
  )
}

function ExamDetailDialog({ id, onClose, onChanged, toastError }: { id: number; onClose: () => void; onChanged: () => void; toastError: (m: string) => void }) {
  const toast = useToast()
  const d = useLoader(() => acadApi.exam(id), [id], 'Unable to load the exam.')
  async function act(f: () => Promise<unknown>, ok: string) { try { await f(); toast.success(ok); d.reload(); onChanged() } catch (e) { toastError(errorMessage(e, 'The action failed.')) } }
  const x = d.data
  return (
    <Dialog open onClose={onClose} size="xl" title={x?.exam.name ?? 'Exam'} description={x ? `${x.exam.date} ${x.exam.startTime}–${x.exam.endTime} · ${x.divisions.map((v) => v.label).join(', ')}` : undefined}
      footer={x && x.exam.status === 'DRAFT' ? (
        <>
          <Button variant="secondary" onClick={() => void act(() => acadApi.seatExam(id), 'Seating generated.')}>Generate seating</Button>
          <Button variant="danger" onClick={() => void act(() => acadApi.examAction(id, 'cancel'), 'Cancelled.')}>Cancel exam</Button>
          <Button disabled={x.seats.length === 0} onClick={() => void act(() => acadApi.examAction(id, 'publish'), 'Published. Students and invigilators were notified.')}>Publish</Button>
        </>
      ) : x?.exam.status === 'PUBLISHED' ? <Button variant="danger" onClick={() => void act(() => acadApi.examAction(id, 'cancel'), 'Cancelled.')}>Cancel exam</Button> : undefined}>
      {!x ? <Skeleton className="h-40" /> : (
        <div className="flex flex-col gap-4 text-[13px]">
          <div><StatusBadge status={x.exam.status} /></div>
          {x.rooms.map((r) => {
            const seats = x.seats.filter((s) => s.examRoomId === r.id)
            const cols = Math.ceil(Math.sqrt(r.capacity))
            return (
              <Card key={r.id} className="p-4">
                <div className="mb-2 font-semibold">{r.roomCode} · {r.seatsUsed}/{r.capacity} seats · Invigilator: {r.invigilator ?? 'none free'}</div>
                {seats.length > 0 && (
                  <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
                    {seats.map((s) => <div key={`${s.rowNo}-${s.colNo}`} className="rounded border border-line px-1.5 py-1 text-[11px]" style={{ gridRow: s.rowNo, gridColumn: s.colNo }} title={s.name}><b>{s.rollNo}</b> {s.division.split('-').pop()}</div>)}
                  </div>
                )}
              </Card>
            )
          })}
        </div>
      )}
    </Dialog>
  )
}

// ---- Analytics ---------------------------------------------------------------------------------------------------
/** /academic/analytics — planned vs completed lectures, workload, rooms, substitutions, bookings; CSV / Excel export. */
export function AnalyticsPage() {
  const toast = useToast()
  const [range, setRange] = useState({ from: '', to: '' })
  const a = useLoader(() => acadApi.analytics(range.from || undefined, range.to || undefined), [range], 'Unable to load analytics.')
  const d: Analytics | null = a.data
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Academic analytics" description="Lecture completion, faculty workload, room utilisation and requests for the chosen period (default: last 30 days)."
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" leftIcon={<Download className="size-4" />} onClick={() => acadApi.exportAnalytics('csv', range.from || undefined, range.to || undefined).catch((e) => toast.error(errorMessage(e, 'Export failed.')))}>CSV</Button>
            <Button variant="secondary" leftIcon={<FileSpreadsheet className="size-4" />} onClick={() => acadApi.exportAnalytics('xlsx', range.from || undefined, range.to || undefined).catch((e) => toast.error(errorMessage(e, 'Export failed.')))}>Excel</Button>
          </div>
        } />
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <Field label="From"><input type="date" className={inputCls} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
        <Field label="To"><input type="date" className={inputCls} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
        {d && <span className="pb-2 text-[13px] text-ink-secondary">{d.from} to {d.to}</span>}
      </Card>
      {a.loading && !d ? <Skeleton className="h-60" /> : a.error ? <ErrorState description={a.error} onRetry={a.reload} /> : d && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Planned lectures" value={d.planned} icon={<Megaphone className="size-5" />} />
            <StatCard label={`Completed (${d.completionRate}%)`} value={d.completed} icon={<Megaphone className="size-5" />} accent="success" />
            <StatCard label="Cancelled / rescheduled" value={d.cancelled + d.rescheduled} icon={<Megaphone className="size-5" />} accent="warning" />
            <StatCard label="Not marked" value={d.notMarked} icon={<Megaphone className="size-5" />} accent="navy" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Room utilisation % (weekly)" value={d.roomUtilisation} icon={<Megaphone className="size-5" />} accent="cyan" />
            <StatCard label="Online classes" value={d.onlineClasses} icon={<Megaphone className="size-5" />} accent="violet" />
            <StatCard label="Open maintenance tickets" value={d.maintenanceOpen} icon={<Wrench className="size-5" />} accent="warning" footnote={d.avgResolutionHours != null ? `Avg. fix time ${d.avgResolutionHours} h` : undefined} />
            <StatCard label="Resolved tickets" value={d.maintenanceResolved} icon={<Wrench className="size-5" />} accent="success" />
          </div>
          <Card>
            <CardHeader title="Planned vs completed per day" />
            <DailyBars daily={d.daily} />
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="Faculty workload" />
              <div className={table.wrap}><table className={table.table + ' min-w-0'}><thead><tr><th className={table.th}>Faculty</th><th className={table.th}>Weekly</th><th className={table.th}>Completed</th><th className={table.th}>Subs taken</th></tr></thead>
                <tbody>{d.workload.map((w) => <tr key={w.faculty}><td className={table.td}>{w.faculty}<div className="text-[12px] text-ink-tertiary">{w.department}</div></td><td className={table.td}>{w.weeklyLectures}</td><td className={table.td}>{w.completed}</td><td className={table.td}>{w.substitutionsTaken}</td></tr>)}</tbody></table></div>
            </Card>
            <Card>
              <CardHeader title="Rooms" />
              <div className={table.wrap}><table className={table.table + ' min-w-0'}><thead><tr><th className={table.th}>Room</th><th className={table.th}>Weekly periods</th><th className={table.th}>Utilisation</th><th className={table.th}>Bookings</th></tr></thead>
                <tbody>{d.rooms.map((r) => <tr key={r.room}><td className={table.td}>{r.room}</td><td className={table.td}>{r.weeklyUsed}</td><td className={table.td}><Meter pct={r.utilisation} /></td><td className={table.td}>{r.bookings}</td></tr>)}</tbody></table></div>
            </Card>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-5"><h3 className="mb-2 font-semibold">Substitutions</h3>{d.substitutions.length ? d.substitutions.map((s) => <div key={s.status} className="flex justify-between text-[13px]"><StatusBadge status={s.status} /><b>{s.count}</b></div>) : <p className="text-[13px] text-ink-tertiary">None</p>}</Card>
            <Card className="p-5"><h3 className="mb-2 font-semibold">Room bookings</h3>{d.bookings.length ? d.bookings.map((s) => <div key={s.status} className="flex justify-between text-[13px]"><StatusBadge status={s.status} /><b>{s.count}</b></div>) : <p className="text-[13px] text-ink-tertiary">None</p>}</Card>
          </div>
        </>
      )}
    </div>
  )
}

function Meter({ pct }: { pct: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded-full bg-surface-muted" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Utilisation">
        <div className="h-full rounded-full bg-brand-500" style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <span className="text-[12px] tabular-nums">{pct}%</span>
    </div>
  )
}

function DailyBars({ daily }: { daily: Analytics['daily'] }) {
  const max = Math.max(1, ...daily.map((x) => x.planned))
  return (
    <div className="px-5 pb-5">
      <div className="flex h-40 items-end gap-[3px]" role="img" aria-label="Planned and completed lectures per day">
        {daily.map((x) => (
          <div key={x.date} className="relative flex h-full flex-1 items-end" title={`${x.date}: ${x.completed}/${x.planned} completed, ${x.cancelled} cancelled`}>
            <div className="absolute bottom-0 w-full rounded-t bg-brand-100" style={{ height: `${(x.planned / max) * 100}%` }} />
            <div className="absolute bottom-0 w-full rounded-t bg-brand-600" style={{ height: `${(x.completed / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-4 text-[12px] text-ink-secondary">
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-brand-100" />Planned</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-brand-600" />Completed</span>
      </div>
    </div>
  )
}
