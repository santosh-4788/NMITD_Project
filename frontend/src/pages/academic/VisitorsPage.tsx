import { useState, type ReactNode } from 'react'
import { DoorOpen, LogIn, LogOut, Plus, Printer, Search, UserPlus } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { todayYmd } from '../../api/academic'
import { svcApi, type VisitorInput, type VisitorPass } from '../../api/services'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { cn } from '../../lib/cn'
import { useLoader } from '../../lib/useLoader'
import { esc, Field, inputCls, localTime, printDocument, StaffSelect, StatusBadge } from './shared'

const ID_TYPES = [['', 'None'], ['AADHAAR', 'Aadhaar'], ['PAN', 'PAN'], ['DRIVING_LICENCE', 'Driving licence'], ['PASSPORT', 'Passport'], ['VOTER_ID', 'Voter ID'], ['COLLEGE_ID', 'College ID'], ['OTHER', 'Other']]

function printPass(p: VisitorPass) {
  printDocument(`Visitor pass ${p.code}`, `
    <div class="head"><div><h1>NMITD — Visitor pass</h1><div class="muted">Valid only on ${esc(p.visitDate)}</div></div><img src="/brand/des-logo.webp" alt="" height="56"></div>
    <div class="box"><div class="muted">Pass code</div><div class="big">${esc(p.code)}</div></div>
    <table>
      <tr><th>Visitor</th><td>${esc(p.visitorName)}${p.organisation ? ` (${esc(p.organisation)})` : ''}</td></tr>
      <tr><th>Meeting</th><td>${esc(p.hostName)}${p.hostDepartment ? `, ${esc(p.hostDepartment)}` : ''}</td></tr>
      <tr><th>Purpose</th><td>${esc(p.purpose)}</td></tr>
      <tr><th>People</th><td>${esc(p.peopleCount)}</td></tr>
      <tr><th>Date / time</th><td>${esc(p.visitDate)} ${esc(p.expectedTime ?? '')}</td></tr>
      ${p.vehicleNo ? `<tr><th>Vehicle</th><td>${esc(p.vehicleNo)}</td></tr>` : ''}
    </table>
    <p class="muted">Show this pass at the gate. Please carry a photo ID.</p>`)
}

/** /academic/visitors — staff register their visitors; the gate desk registers walk-ins and checks visitors in and out. */
export default function VisitorsPage() {
  const { can } = useAuth()
  const [params] = useSearchParams()
  const tabs = [...(can('visitors.invite') ? [{ id: 'mine' as const, label: 'My visitors' }] : []), ...(can('visitors.desk') ? [{ id: 'desk' as const, label: 'Gate desk' }] : [])]
  const [tab, setTab] = useState<'mine' | 'desk'>(params.get('tab') === 'desk' && can('visitors.desk') ? 'desk' : tabs[0]?.id ?? 'mine')
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Visitors" description="Register visitors in advance (they are approved at once), approve walk-ins who ask for you at the gate, and print visitor passes." />
      {tabs.length > 1 && <Tabs idPrefix="vis" label="Visitors" value={tab} onChange={setTab} tabs={tabs} />}
      {tab === 'mine' ? <MyVisitors /> : <GateDesk />}
    </div>
  )
}

function MyVisitors() {
  const toast = useToast()
  const list = useLoader(() => svcApi.visitors('mine'), [], 'Unable to load visitors.')
  const [open, setOpen] = useState(false)
  async function act(code: string, action: 'approve' | 'reject' | 'cancel') {
    const comment = action === 'reject' ? window.prompt('Reason (optional, shown to the gate desk)') ?? undefined : undefined
    try { await svcApi.visitorAction(code, action, comment); toast.success('Updated.'); list.reload() } catch (e) { toast.error(errorMessage(e, 'Not updated.')) }
  }
  return (
    <Card>
      <CardHeader title="Visitors for me" subtitle="Last 30 days and upcoming" action={<Button size="sm" leftIcon={<UserPlus className="size-4" />} onClick={() => setOpen(true)}>Register a visitor</Button>} />
      <PassTable list={list} actions={(p) => (
        <div className="flex flex-wrap gap-1">
          {p.displayStatus === 'REQUESTED' && <><Button size="sm" onClick={() => void act(p.code, 'approve')}>Approve</Button><Button size="sm" variant="secondary" onClick={() => void act(p.code, 'reject')}>Reject</Button></>}
          {(p.displayStatus === 'APPROVED') && <Button size="sm" variant="secondary" leftIcon={<Printer className="size-4" />} onClick={() => printPass(p)}>Pass</Button>}
          {(p.displayStatus === 'APPROVED' || p.displayStatus === 'REQUESTED') && <Button size="sm" variant="ghost" onClick={() => void act(p.code, 'cancel')}>Cancel</Button>}
        </div>
      )} />
      {open && <VisitorDialog onClose={() => setOpen(false)} onDone={(code) => { setOpen(false); toast.success(`Visitor registered. Pass ${code}.`); list.reload() }} />}
    </Card>
  )
}

function GateDesk() {
  const toast = useToast()
  const [date, setDate] = useState(todayYmd())
  const list = useLoader(() => svcApi.visitors('desk', date), [date], 'Unable to load visitors.')
  const [code, setCode] = useState('')
  const [found, setFound] = useState<VisitorPass | null>(null)
  const [walkIn, setWalkIn] = useState(false)
  async function find() {
    try { setFound(await svcApi.visitor(code.trim().toUpperCase())) } catch (e) { setFound(null); toast.error(errorMessage(e, 'Pass not found.')) }
  }
  async function act(p: VisitorPass, action: 'checkin' | 'checkout') {
    try {
      if (action === 'checkin') await svcApi.visitorCheckin(p.code, window.prompt('Badge number (optional)') ?? undefined)
      else await svcApi.visitorAction(p.code, 'checkout')
      toast.success(action === 'checkin' ? `${p.visitorName} checked in. The host has been told.` : `${p.visitorName} checked out.`)
      list.reload(); setFound(null); setCode('')
    } catch (e) { toast.error(errorMessage(e, 'Not updated.')) }
  }
  const deskActions = (p: VisitorPass) => (
    <div className="flex gap-1">
      {p.status === 'APPROVED' && p.visitDate === todayYmd() && <Button size="sm" leftIcon={<LogIn className="size-4" />} onClick={() => void act(p, 'checkin')}>Check in</Button>}
      {p.status === 'CHECKED_IN' && <Button size="sm" variant="secondary" leftIcon={<LogOut className="size-4" />} onClick={() => void act(p, 'checkout')}>Check out</Button>}
      {p.status === 'REQUESTED' && <span className="text-[12px] text-ink-tertiary">Waiting for {p.hostName}</span>}
    </div>
  )
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Pass code"><input className={cn(inputCls, 'w-40 font-mono uppercase')} value={code} maxLength={10} placeholder="VP…" onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void find()} /></Field>
          <Button variant="secondary" leftIcon={<Search className="size-4" />} disabled={code.trim().length < 4} onClick={() => void find()}>Find pass</Button>
          <Button className="ml-auto" leftIcon={<Plus className="size-4" />} onClick={() => setWalkIn(true)}>Walk-in visitor</Button>
        </div>
        {found && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-4 text-[13px]">
            <div>
              <div className="text-[15px] font-semibold">{found.visitorName}{found.organisation ? ` · ${found.organisation}` : ''}</div>
              <div>Meeting {found.hostName} · {found.purpose} · {found.peopleCount} person(s)</div>
              <div className="text-ink-secondary">{found.visitDate} {found.expectedTime ?? ''} · Mobile {found.mobile}{found.idProofType ? ` · ${found.idProofType} ending ${found.idProofLast4}` : ''}</div>
            </div>
            <div className="flex items-center gap-2"><StatusBadge status={found.displayStatus} />{deskActions(found)}</div>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="Visitors" action={<input type="date" className={inputCls} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Date" />} />
        <PassTable list={list} showMobile actions={deskActions} />
      </Card>
      {walkIn && <VisitorDialog desk onClose={() => setWalkIn(false)} onDone={(c) => { setWalkIn(false); toast.success(`Walk-in registered (${c}). The host has been asked to approve.`); list.reload() }} />}
    </div>
  )
}

function PassTable({ list, actions, showMobile }: { list: ReturnType<typeof useLoader<VisitorPass[]>>; actions: (p: VisitorPass) => ReactNode; showMobile?: boolean }) {
  if (list.loading && !list.data) return <Skeleton className="m-5 h-24" />
  if (list.error) return <ErrorState description={list.error} onRetry={list.reload} />
  if (!list.data?.length) return <EmptyState icon={<DoorOpen className="size-6" />} title="No visitors" />
  return (
    <div className={table.wrap}>
      <table className={table.table}>
        <thead><tr><th className={table.th}>Pass</th><th className={table.th}>Visitor</th><th className={table.th}>Meeting</th><th className={table.th}>When</th><th className={table.th}>Status</th><th className={table.th} /></tr></thead>
        <tbody>
          {list.data.map((p) => (
            <tr key={p.code} className={table.row}>
              <td className={cn(table.td, 'font-mono')}>{p.code}</td>
              <td className={table.td}><b>{p.visitorName}</b>{p.organisation && <div className="text-[12px] text-ink-tertiary">{p.organisation}</div>}{showMobile && <div className="text-[12px] text-ink-tertiary">{p.mobile}</div>}</td>
              <td className={table.td}>{p.hostName}<div className="text-[12px] text-ink-tertiary">{p.purpose}</div></td>
              <td className={table.td}>{p.visitDate} {p.expectedTime ?? ''}{p.checkInUtc && <div className="text-[12px] text-ink-tertiary">In {localTime(p.checkInUtc)}{p.badgeNo ? ` · badge ${p.badgeNo}` : ''}</div>}{p.checkOutUtc && <div className="text-[12px] text-ink-tertiary">Out {localTime(p.checkOutUtc)}</div>}</td>
              <td className={table.td}><StatusBadge status={p.displayStatus} /></td>
              <td className={table.td}>{actions(p)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function VisitorDialog({ desk, onClose, onDone }: { desk?: boolean; onClose: () => void; onDone: (code: string) => void }) {
  const toast = useToast()
  const [f, setF] = useState<VisitorInput & { hostName?: string }>({ visitorName: '', mobile: '', purpose: '', visitDate: todayYmd(), peopleCount: 1 })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      const b: VisitorInput = { ...f, organisation: f.organisation || undefined, idProofType: f.idProofType || undefined, idProofLast4: f.idProofLast4 || undefined, vehicleNo: f.vehicleNo || undefined, expectedTime: f.expectedTime || undefined }
      delete (b as { hostName?: string }).hostName
      onDone((await svcApi.createVisitor(b)).code)
    } catch (e) { toast.error(errorMessage(e, 'The visitor was not registered.')) } finally { setBusy(false) }
  }
  const set = (k: keyof VisitorInput, v: string | number) => setF({ ...f, [k]: v })
  return (
    <Dialog open onClose={onClose} size="lg" title={desk ? 'Walk-in visitor' : 'Register a visitor'} description={desk ? 'The person being visited is asked to approve before entry.' : 'Your visitor is approved at once; print or share the pass code.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.visitorName.trim() || !f.mobile.trim() || !f.purpose.trim() || (desk && !f.hostEmployeeId)} onClick={() => void save()}>Register</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Visitor name"><input className={inputCls} maxLength={150} value={f.visitorName} onChange={(e) => set('visitorName', e.target.value)} /></Field>
        <Field label="Mobile"><input className={inputCls} inputMode="tel" maxLength={15} value={f.mobile} onChange={(e) => set('mobile', e.target.value)} /></Field>
        <Field label="Organisation (optional)"><input className={inputCls} maxLength={150} value={f.organisation ?? ''} onChange={(e) => set('organisation', e.target.value)} /></Field>
        <Field label="Number of people"><input type="number" min={1} max={50} className={inputCls} value={f.peopleCount ?? 1} onChange={(e) => set('peopleCount', Number(e.target.value))} /></Field>
        <div className="sm:col-span-2"><Field label="Purpose"><input className={inputCls} maxLength={300} value={f.purpose} onChange={(e) => set('purpose', e.target.value)} /></Field></div>
        {desk && <div className="sm:col-span-2"><StaffSelect label="Wants to meet" value={f.hostEmployeeId ?? ''} initialName={f.hostName} onChange={(id, name) => setF({ ...f, hostEmployeeId: id, hostName: name })} /></div>}
        <Field label="Visit date"><input type="date" className={inputCls} min={todayYmd()} value={f.visitDate} onChange={(e) => set('visitDate', e.target.value)} /></Field>
        <Field label="Expected time (optional)"><input type="time" className={inputCls} value={f.expectedTime ?? ''} onChange={(e) => set('expectedTime', e.target.value)} /></Field>
        <Field label="ID shown (optional)"><select className={inputCls} value={f.idProofType ?? ''} onChange={(e) => set('idProofType', e.target.value)}>{ID_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Last 4 characters of the ID"><input className={inputCls} maxLength={4} value={f.idProofLast4 ?? ''} onChange={(e) => set('idProofLast4', e.target.value.toUpperCase())} placeholder="Only the last 4 are kept" /></Field>
        <Field label="Vehicle number (optional)"><input className={inputCls} maxLength={20} value={f.vehicleNo ?? ''} onChange={(e) => set('vehicleNo', e.target.value.toUpperCase())} /></Field>
      </div>
    </Dialog>
  )
}
