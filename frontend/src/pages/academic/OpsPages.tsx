import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, ShieldAlert, Video } from 'lucide-react'
import { acadApi } from '../../api/academic'
import { errorMessage } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { Button, ButtonLink } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { PageHeader, Tabs, table } from '../../components/ui/Data'
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback'
import { useToast } from '../../components/ui/Toast'
import { useLoader } from '../../lib/useLoader'
import { OnlineClassDialog } from './OnlineClassDialog'
import { localTime, StatusBadge, useAcadMeta } from './shared'

/** /academic/online-classes — faculty: create and revoke; students: their class's online classes with Join. */
export function OnlineClassesPage() {
  const { can } = useAuth()
  const toast = useToast()
  const meta = useAcadMeta()
  const list = useLoader(() => acadApi.onlineClasses(), [], 'Unable to load online classes.', 30000)
  const [open, setOpen] = useState(false)
  const canCreate = can('rooms.book') || can('lectures.track')
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Online classes" description="Classes held in the college's own video room. Only the class's students and the faculty member can join."
        actions={canCreate && meta.data && <Button leftIcon={<Plus className="size-4" />} onClick={() => setOpen(true)}>Create online class</Button>} />
      <Card>
        {list.loading && !list.data ? <Skeleton className="m-5 h-32" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : list.data?.length === 0
          ? <EmptyState icon={<Video className="size-6" />} title="No online classes yet" />
          : (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead><tr><th className={table.th}>When</th><th className={table.th}>Class</th><th className={table.th}>Title</th><th className={table.th}>Faculty</th><th className={table.th}>Status</th><th className={table.th} /></tr></thead>
                <tbody>
                  {list.data?.map((o) => {
                    const state = o.revokedUtc || o.meetingStatus === 'CANCELLED' ? 'CANCELLED' : o.meetingStatus === 'LIVE' ? 'LIVE' : new Date(o.expiresUtc) < new Date() || ['COMPLETED', 'EXPIRED', 'INCOMPLETE'].includes(o.meetingStatus) ? 'ENDED' : 'SCHEDULED'
                    return (
                      <tr key={o.id} className={table.row}>
                        <td className={table.td}>{localTime(o.startUtc)}</td>
                        <td className={table.td}>{o.division}</td>
                        <td className={table.td}>{o.title}</td>
                        <td className={table.td}>{o.facultyName}</td>
                        <td className={table.td}><StatusBadge status={state} /></td>
                        <td className={table.td}>
                          <div className="flex gap-2">
                            {(state === 'LIVE' || state === 'SCHEDULED') && <ButtonLink size="sm" to={`/meetings/${o.meetingId}/room`}>Join</ButtonLink>}
                            {state === 'SCHEDULED' && canCreate && <Button size="sm" variant="secondary" onClick={() => { if (window.confirm('Cancel this online class? Students are notified.')) acadApi.revokeOnlineClass(o.id).then(() => { toast.success('Cancelled.'); list.reload() }).catch((e) => toast.error(errorMessage(e, 'Not cancelled.'))) }}>Cancel</Button>}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
      </Card>
      {open && meta.data && <OnlineClassDialog open meta={meta.data} onClose={() => setOpen(false)} onCreated={list.reload} />}
    </div>
  )
}

/** /academic/substitutions — my requests, requests to me (accept/decline) and, for HODs, approvals. */
export function SubstitutionsPage() {
  const { can } = useAuth()
  const toast = useToast()
  const [scope, setScope] = useState<'mine' | 'all'>('mine')
  const list = useLoader(() => acadApi.substitutions(scope === 'all' ? 'all' : undefined), [scope], 'Unable to load substitutions.')
  async function act(id: string, action: 'accept' | 'decline' | 'approve' | 'reject' | 'cancel') {
    const comment = action === 'reject' || action === 'decline' ? window.prompt('Comment (optional)') ?? undefined : undefined
    try { await acadApi.substitutionAction(id, action, comment); toast.success('Done.'); list.reload() } catch (e) { toast.error(errorMessage(e, 'The action failed.')) }
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Substitutions" description={<>Request a substitute from <Link className="text-brand-600 underline" to="/my-timetable">My Timetable</Link> (Substitute on a lecture). The substitute accepts, then the HOD approves; students are told.</>} />
      {can('substitution.approve') && <Tabs idPrefix="subs" label="Scope" value={scope} onChange={setScope} tabs={[{ id: 'mine', label: 'Mine & waiting for approval' }, { id: 'all', label: 'All' }]} />}
      <Card>
        {list.loading && !list.data ? <Skeleton className="m-5 h-32" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : list.data?.length === 0
          ? <EmptyState title="No substitutions" />
          : (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead><tr><th className={table.th}>Code</th><th className={table.th}>Lecture</th><th className={table.th}>Original</th><th className={table.th}>Substitute</th><th className={table.th}>Reason</th><th className={table.th}>Status</th><th className={table.th} /></tr></thead>
                <tbody>
                  {list.data?.map((s) => (
                    <tr key={s.id} className={table.row}>
                      <td className={table.td}>{s.code}</td>
                      <td className={table.td}>{s.date} {s.slotLabel} ({s.startTime})<div className="text-[12px] text-ink-secondary">{s.subjectCode} · {s.division}</div></td>
                      <td className={table.td}>{s.originalFaculty}</td>
                      <td className={table.td}>{s.substituteFaculty ?? '—'}</td>
                      <td className={table.td}>{s.reason}{s.decisionComment && <div className="text-[12px] text-ink-tertiary">{s.decisionComment}</div>}</td>
                      <td className={table.td}><StatusBadge status={s.status} /></td>
                      <td className={table.td}>
                        <div className="flex flex-wrap gap-1.5">
                          {s.status === 'REQUESTED' && s.isMeSubstitute && <><Button size="sm" onClick={() => void act(s.id, 'accept')}>Accept</Button><Button size="sm" variant="secondary" onClick={() => void act(s.id, 'decline')}>Decline</Button></>}
                          {s.status === 'ACCEPTED' && can('substitution.approve') && <><Button size="sm" onClick={() => void act(s.id, 'approve')}>Approve</Button><Button size="sm" variant="danger" onClick={() => void act(s.id, 'reject')}>Reject</Button></>}
                          {(s.status === 'REQUESTED' || s.status === 'ACCEPTED') && s.isMeOriginal && <Button size="sm" variant="ghost" onClick={() => void act(s.id, 'cancel')}>Cancel</Button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>
    </div>
  )
}

/** /academic/moderation — reported group-chat messages (one-to-one chats are never reportable or visible here). */
export function ModerationPage() {
  const toast = useToast()
  const [status, setStatus] = useState<'OPEN' | 'ALL'>('OPEN')
  const list = useLoader(() => acadApi.reports(status === 'OPEN' ? 'OPEN' : undefined), [status], 'Unable to load reports.')
  async function act(id: number, action: 'hide' | 'dismiss') {
    try { await acadApi.moderate(id, action); toast.success(action === 'hide' ? 'Message hidden for everyone.' : 'Report dismissed.'); list.reload() } catch (e) { toast.error(errorMessage(e, 'The action failed.')) }
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Chat moderation" description="Messages members reported in class channels and groups. Private one-to-one chats cannot be reported and are never shown here. Every action is audited." />
      <Tabs idPrefix="mod" label="Status" value={status} onChange={setStatus} tabs={[{ id: 'OPEN', label: 'Open' }, { id: 'ALL', label: 'All' }]} />
      <Card>
        {list.loading && !list.data ? <Skeleton className="m-5 h-32" /> : list.error ? <ErrorState description={list.error} onRetry={list.reload} /> : list.data?.length === 0
          ? <EmptyState icon={<ShieldAlert className="size-6" />} title="Nothing to review" />
          : (
            <ul className="divide-y divide-line">
              {list.data?.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start gap-4 px-5 py-4 text-[13px]">
                  <div className="min-w-0 flex-1">
                    <div className="text-ink-secondary">{r.conversationName} · {r.senderName} · {localTime(r.messageUtc)}</div>
                    <div className="my-1 rounded-lg bg-surface-muted px-3 py-2">{r.deletedUtc ? <i>Message hidden</i> : r.kind === 'FILE' ? <i>Attachment {r.body ? `— ${r.body}` : ''}</i> : r.body}</div>
                    <div>Reported by {r.reportedBy}: “{r.reason}”{r.reportCount > 1 && ` (+${r.reportCount - 1} more)`}</div>
                  </div>
                  <StatusBadge status={r.status} />
                  {r.status === 'OPEN' && <div className="flex gap-2"><Button size="sm" variant="danger" onClick={() => void act(r.id, 'hide')}>Hide message</Button><Button size="sm" variant="secondary" onClick={() => void act(r.id, 'dismiss')}>Dismiss</Button></div>}
                </li>
              ))}
            </ul>
          )}
      </Card>
    </div>
  )
}
