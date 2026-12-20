import { useRef, useState, type KeyboardEvent } from 'react'
import { ArrowUp, ChevronLeft, LoaderCircle, Phone, Video } from 'lucide-react'
import { chatApi, newClientId, type Conversation } from '../../api/chat'
import { useToast } from '../../components/ui/Toast'
import { errorMessage } from '../../api/types'
import { ConversationAvatar } from './ChatParts'
import { useCalls } from './CallProvider'

/** A colleague picked from search, favourites or a member list, before any message exists. */
export type DraftPerson = { id: string; name: string }

/**
 * 25 Nov 2026: a new one-to-one chat that exists only on screen. Nothing is saved and the person does not appear in the
 * Chats list until the first message is sent (or a call is placed): only then is the conversation created
 * (POST /chat/direct, which returns the existing one for these two people, so there are never duplicates).
 */
export function DraftChat({ person, onBack, onStarted }: { person: DraftPerson; onBack: () => void; onStarted: (c: Conversation) => void }) {
  const toast = useToast()
  const calls = useCalls()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const look = { type: 'DIRECT' as const, name: person.name, imageId: null, other: { id: person.id, name: person.name, code: null, department: null, designation: null, presence: null } }

  // Create the conversation (or get the existing one), then hand over to the normal chat view.
  const start = async (then: (c: Conversation) => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try {
      const c = await chatApi.direct(person.id)
      await then(c)
      const fresh = await chatApi.conversation(c.id).then((d) => d.conversation, () => c)
      onStarted(fresh)
    } catch (e) {
      toast.error(errorMessage(e, 'That did not work. Please try again.'))
      setBusy(false)
    }
  }
  const send = () => {
    const body = text.trim()
    if (!body) return
    void start((c) => chatApi.send(c.id, body, newClientId()))
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  return (
    <section className="relative flex h-full min-w-0 flex-1 flex-col bg-white" aria-label={`New chat with ${person.name}`} data-testid="chat-draft">
      <header className="ios-bar ios-hairline-b relative z-10 flex h-[56px] shrink-0 items-center gap-1 px-1.5 max-md:h-auto max-md:min-h-[74px] max-md:py-1 sm:px-3">
        <button type="button" onClick={onBack} aria-label="Back to chats" className="flex h-11 shrink-0 items-center pr-1 text-[17px] text-[var(--ios-blue)] active:opacity-50 md:hidden" data-testid="chat-back">
          <ChevronLeft className="size-[30px]" strokeWidth={2.2} /> <span className="-ml-1 max-[380px]:hidden">Chats</span>
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1 py-1 max-md:flex-col max-md:gap-0.5 max-md:text-center">
          <ConversationAvatar c={look} size={36} />
          <span className="min-w-0 max-md:w-full">
            <span className="block truncate text-[16px] font-semibold max-md:text-[13px] max-md:font-medium" data-testid="chat-title">{person.name}</span>
            <span className="block truncate text-[13px] text-[var(--ios-gray)] max-md:text-[11px]">New chat</span>
          </span>
        </div>
        {calls.enabled && (
          <button type="button" onClick={() => void start((c) => Promise.resolve(calls.start(c.id)))} disabled={busy || !!calls.active} aria-label="Audio call" title="Audio call" className="ios-icon-btn size-10 shrink-0" data-testid="chat-call">
            <Phone className="size-[21px]" strokeWidth={1.9} />
          </button>
        )}
        {calls.video && (
          <button type="button" onClick={() => void start((c) => Promise.resolve(calls.start(c.id, true)))} disabled={busy || !!calls.active} aria-label="Video call" title="Video call" className="ios-icon-btn size-10 shrink-0" data-testid="chat-video-call">
            <Video className="size-[22px]" strokeWidth={1.9} />
          </button>
        )}
      </header>

      <div className="oic-chat-wall flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center" data-testid="chat-messages">
        <ConversationAvatar c={look} size={72} />
        <p className="mt-2 text-[17px] font-semibold text-[var(--ios-label)]">{person.name}</p>
        <p className="max-w-[320px] text-[13.5px] text-[var(--ios-label2)]">No messages yet. Say hello 👋</p>
        <p className="max-w-[320px] text-[12px] text-[var(--ios-gray)]">This chat is added to your Chats list when you send the first message.</p>
      </div>

      <div className="ios-bar ios-hairline-t flex shrink-0 items-end gap-2 px-3 py-2" style={{ paddingBottom: 'max(0.5rem, var(--sab))' }}>
        <div className="relative flex min-w-0 flex-1 items-end rounded-[20px] bg-white shadow-[inset_0_0_0_1px_var(--ios-gray4)]">
          <textarea
            ref={box}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            rows={1}
            maxLength={4000}
            placeholder="Message"
            aria-label="Message"
            autoFocus
            className="ios-noring max-h-36 min-h-[38px] w-full resize-none bg-transparent px-4 py-[8px] text-[16px] leading-[22px] text-[var(--ios-label)] outline-none placeholder:text-[var(--ios-gray)] md:text-[15px]"
            data-testid="chat-input"
          />
        </div>
        <button
          type="button"
          onClick={send}
          disabled={busy || !text.trim()}
          aria-label="Send"
          className="mb-[2px] flex size-[34px] shrink-0 items-center justify-center rounded-full bg-[var(--ios-blue)] text-white disabled:opacity-40"
          data-testid="chat-send"
        >
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-[18px]" strokeWidth={2.6} />}
        </button>
      </div>
    </section>
  )
}
