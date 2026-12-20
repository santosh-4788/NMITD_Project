import { useEffect, useState, type ReactNode } from 'react'
import { acadApi, DAY_NAMES, type AcadMeta, type TimetableEntry } from '../../api/academic'
import { http } from '../../api/http'
import { query } from '../../api/types'
import { Badge, type BadgeTone } from '../../components/ui/Feedback'
import { SelectField } from '../../components/ui/Form'
import { cn } from '../../lib/cn'
import { useDebounced, useLoader } from '../../lib/useLoader'

/** Pick lists for the academic pages (years, terms, classes, subjects, rooms, periods, holidays). */
export function useAcadMeta() {
  return useLoader(() => acadApi.meta(), [], 'Unable to load the academic set-up.')
}

export function currentTerm(meta: AcadMeta | null) {
  return meta?.terms.find((t) => t.isCurrent) ?? meta?.terms[0] ?? null
}

const tones: Record<string, BadgeTone> = {
  DRAFT: 'neutral', SUBMITTED: 'info', REJECTED: 'danger', PUBLISHED: 'success', SUPERSEDED: 'neutral',
  PENDING: 'warning', APPROVED: 'success', CANCELLED: 'neutral', REQUESTED: 'warning', ACCEPTED: 'info', DECLINED: 'danger',
  OPEN: 'warning', ASSIGNED: 'info', IN_PROGRESS: 'brand', RESOLVED: 'success', CLOSED: 'neutral',
  COMPLETED: 'success', RESCHEDULED: 'warning', SUBSTITUTED: 'info', LIVE: 'live', SCHEDULED: 'info', ENDED: 'neutral',
  HIGH: 'danger', MEDIUM: 'warning', LOW: 'neutral', EMERGENCY: 'danger', HIDDEN: 'danger', DISMISSED: 'neutral',
  PRESENT: 'success', ABSENT: 'danger', LATE: 'warning', EXCUSED: 'info', CHECKED_IN: 'live', CHECKED_OUT: 'neutral', EXPIRED: 'neutral',
  APPLIED: 'info', SHORTLISTED: 'info', IN_PROCESS: 'brand', SELECTED: 'success', WITHDRAWN: 'neutral', OFFER_ACCEPTED: 'success', OFFER_DECLINED: 'neutral',
}

export function StatusBadge({ status, children }: { status: string; children?: ReactNode }) {
  return <Badge tone={tones[status] ?? 'neutral'}>{children ?? status.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())}</Badge>
}

/** Weekly grid: working days down, periods across; breaks shown as narrow columns. */
export function WeekGrid({ meta, entries, renderCell, onEmpty }: {
  meta: AcadMeta
  entries: TimetableEntry[]
  renderCell?: (e: TimetableEntry) => ReactNode
  onEmpty?: (day: number, slotId: number) => void
}) {
  const slots = [...meta.timeSlots].sort((a, b) => a.sortOrder - b.sortOrder)
  return (
    <div className="scrollbar-thin overflow-x-auto">
      <table className="w-full min-w-[760px] border-collapse text-[12.5px]">
        <thead>
          <tr>
            <th className="w-16 border-b border-line bg-surface-muted p-2 text-left font-semibold text-ink-secondary">Day</th>
            {slots.map((s) => (
              <th key={s.id} className={cn('border-b border-l border-line bg-surface-muted p-2 text-left font-semibold text-ink-secondary', s.isBreak && 'w-14')}>
                <div>{s.label}</div>
                <div className="text-[11px] font-normal">{s.startTime}–{s.endTime}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {meta.workingDays.map((d) => (
            <tr key={d}>
              <th className="border-b border-line p-2 text-left font-semibold">{DAY_NAMES[d]}</th>
              {slots.map((s) => {
                if (s.isBreak) return <td key={s.id} className="border-b border-l border-line bg-surface-muted/60" aria-label="Break" />
                const cell = entries.filter((e) => e.dayOfWeek === d && e.timeSlotId === s.id)
                return (
                  <td key={s.id} className="h-16 border-b border-l border-line p-1 align-top">
                    {cell.length > 0
                      ? cell.map((e) => <div key={e.id}>{renderCell ? renderCell(e) : <EntryChip e={e} />}</div>)
                      : onEmpty && (
                          <button type="button" onClick={() => onEmpty(d, s.id)} className="size-full min-h-12 rounded-md border border-dashed border-line text-[11px] text-ink-tertiary hover:border-brand-500 hover:text-brand-600">
                            + Add
                          </button>
                        )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function EntryChip({ e, warn, onClick, showDivision }: { e: TimetableEntry; warn?: boolean; onClick?: () => void; showDivision?: boolean }) {
  const body = (
    <>
      <div className="font-semibold text-ink">{e.subjectCode}{showDivision && <span className="font-normal text-ink-secondary"> · {e.division}</span>}</div>
      <div className="truncate text-ink-secondary">{e.facultyName}</div>
      <div className="text-[11px] text-ink-tertiary">{e.isOnline ? 'Online' : e.roomCode ?? 'No room'}</div>
    </>
  )
  const cls = cn('block w-full rounded-md border px-2 py-1 text-left', warn ? 'border-warning bg-warning-soft' : 'border-brand-100 bg-brand-50/60')
  return onClick ? <button type="button" className={cn(cls, 'hover:border-brand-500')} onClick={onClick}>{body}</button> : <div className={cls}>{body}</div>
}

/** Staff picker backed by /employees/lookup?staff=true (students are never offered as faculty). */
export function StaffSelect({ label, value, onChange, initialName }: { label: string; value: string; onChange: (id: string, name: string) => void; initialName?: string }) {
  const [search, setSearch] = useState('')
  const q = useDebounced(search, 250)
  const [options, setOptions] = useState<{ id: string; displayName: string; department: string }[]>([])
  useEffect(() => {
    let live = true
    http<{ id: string; displayName: string; department: string }[]>(`/employees/lookup${query({ search: q, staff: true })}`).then((r) => live && setOptions(r)).catch(() => live && setOptions([]))
    return () => { live = false }
  }, [q])
  const list = value && initialName && !options.some((o) => o.id === value) ? [{ id: value, displayName: initialName, department: '' }, ...options] : options
  return (
    <div className="flex flex-col gap-1.5">
      <input
        className="h-9 rounded-lg border border-line bg-surface px-3 text-[13px]"
        placeholder="Search staff by name…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        aria-label={`Search ${label.toLowerCase()}`}
      />
      <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value, list.find((o) => o.id === e.target.value)?.displayName ?? '')}>
        <option value="">Choose…</option>
        {list.map((o) => <option key={o.id} value={o.id}>{o.displayName}{o.department ? ` — ${o.department}` : ''}</option>)}
      </SelectField>
    </div>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[13px] font-medium text-ink">
      {label}
      {children}
    </label>
  )
}

export const inputCls = 'h-9 rounded-lg border border-line bg-surface px-3 text-[13px] text-ink focus:border-brand-500 focus:outline-none'

export function formatBytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`
}

export function localTime(iso: string) {
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Escapes text for the small printable documents below (report card, visitor pass). */
export function esc(v: unknown) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** Opens a print window with a simple A4 document (body HTML must already be escaped with esc()). Uses the browser's own print / Save as PDF. */
export function printDocument(title: string, bodyHtml: string) {
  const w = window.open('', '_blank', 'width=820,height=900')
  if (!w) return false
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:Inter,Segoe UI,Arial,sans-serif;color:#111;margin:32px;font-size:13px}
    h1{font-size:20px;margin:0 0 4px} h2{font-size:15px;margin:18px 0 6px} .muted{color:#555}
    table{border-collapse:collapse;width:100%;margin-top:8px} th,td{border:1px solid #bbb;padding:6px 8px;text-align:left} th{background:#f1f3f6}
    .head{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #1d3b8b;padding-bottom:10px;margin-bottom:14px}
    .big{font-size:28px;font-weight:700;letter-spacing:2px} .box{border:2px dashed #1d3b8b;border-radius:10px;padding:16px;margin-top:12px}
    @media print{body{margin:12mm}}
  </style></head><body>${bodyHtml}</body></html>`)
  w.document.close()
  w.focus()
  setTimeout(() => w.print(), 300)
  return true
}
