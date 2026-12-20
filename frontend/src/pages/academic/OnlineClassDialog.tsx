import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { acadApi, type AcadMeta } from '../../api/academic'
import { errorMessage } from '../../api/types'
import { Button } from '../../components/ui/Button'
import { Alert } from '../../components/ui/Feedback'
import { Dialog } from '../../components/ui/Overlay'
import { useToast } from '../../components/ui/Toast'
import { Field, inputCls } from './shared'

/**
 * "Create Online Class": the backend creates a meeting with the faculty as host and only the class's students as invitees,
 * then posts an invitation card (no join link or code) in the class channel and notifies the students.
 */
export function OnlineClassDialog({ open, onClose, meta, initial, onCreated }: {
  open: boolean
  onClose: () => void
  meta: AcadMeta
  initial?: { date?: string; startTime?: string; endTime?: string; divisionId?: number; subjectId?: number }
  onCreated?: () => void
}) {
  const toast = useToast()
  const navigate = useNavigate()
  const [f, setF] = useState({ divisionId: initial?.divisionId ?? 0, subjectId: initial?.subjectId ?? 0, date: initial?.date ?? '', startTime: initial?.startTime ?? '', endTime: initial?.endTime ?? '', title: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const division = meta.divisions.find((d) => d.id === f.divisionId)
  const subjects = meta.subjects.filter((s) => division && s.courseId === division.courseId && s.yearOfStudy === division.yearOfStudy)

  async function create() {
    setBusy(true)
    setError(null)
    try {
      const r = await acadApi.createOnlineClass({ divisionId: f.divisionId, subjectId: f.subjectId || null, date: f.date, startTime: f.startTime, endTime: f.endTime, title: f.title || undefined })
      toast.success(`Online class created. ${r.invited} student${r.invited === 1 ? '' : 's'} invited in the class channel.`)
      onCreated?.()
      onClose()
      if (r.conversationId) navigate(`/chat?c=${r.conversationId}`)
    } catch (e) {
      setError(errorMessage(e, 'The online class could not be created.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title="Create online class"
      description="Students of the class get an invitation card in their class channel. Only they and you can join; the card carries no shareable link."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button loading={busy} disabled={!f.divisionId || !f.date || !f.startTime || !f.endTime} onClick={() => void create()}>Create and invite</Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="danger">{error}</Alert></div>}
        <Field label="Class">
          <select className={inputCls} value={f.divisionId} onChange={(e) => setF({ ...f, divisionId: Number(e.target.value), subjectId: 0 })}>
            <option value={0}>Choose…</option>
            {meta.divisions.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </Field>
        <Field label="Subject (optional)">
          <select className={inputCls} value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: Number(e.target.value) })}>
            <option value={0}>—</option>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
          </select>
        </Field>
        <Field label="Date"><input type="date" className={inputCls} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Start"><input type="time" className={inputCls} value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
          <Field label="End"><input type="time" className={inputCls} value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Title (optional)"><input className={inputCls} maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Unit 3 revision" /></Field>
        </div>
      </div>
    </Dialog>
  )
}
