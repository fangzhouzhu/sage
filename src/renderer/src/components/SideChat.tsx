import SelectionActions from './SelectionActions'
import React, { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { Conversation } from '../types/conversation'
import { splitQuotes } from './ChatQuotes'
import type { ConversationModel } from '../../../shared/conversationModel'
import { ChatComposer, createComposerDraft } from './InputBar'
import { DraftAction } from './MessageBlocks'
import MessageBubble from './MessageBubble'
import { UIHost } from './OpenUISurface'
import { Action } from './Workbench'
import AppIcon from './AppIcon'
import styles from './SideChat.module.css'

export interface SideSession {
  id?: string
  store: ReturnType<typeof createComposerDraft>
  model?: ConversationModel
  open: boolean
  focus: number
}

export default function SideChat({ session, conversation, busy, composer, onQuote, onClose, children }: {
  session: SideSession
  conversation?: Conversation
  busy: boolean
  composer: Pick<React.ComponentProps<typeof ChatComposer>, 'onSend' | 'onSchedule' | 'projects' | 'selectedProjectId' |
    'modelConfig' | 'modelSelection' | 'localModels' | 'onlineModelCandidates' | 'skills' | 'onUpdateRoute' |
    'onApplyOnlineProfile' | 'onUpdateModelThinking'>
  onQuote: (quote: string, side: boolean) => void
  onClose: () => void
  children?: React.ReactNode
}) {
  const { store } = session
  const { input, quotes } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const field = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const messages = conversation?.messages
  const last = messages?.at(-1)
  const scroll = () => {
    if (follow.current && history.current) history.current.scrollTop = history.current.scrollHeight
  }
  useLayoutEffect(scroll, [messages, input, quotes])
  useLayoutEffect(() => {
    const node = field.current
    if (!node) return
    // The workbench may still be revealing an existing hidden tab in this commit.
    queueMicrotask(() => {
      if (!node.isConnected || !node.offsetWidth) return
      node.focus()
      node.setSelectionRange(node.value.length, node.value.length)
      node.scrollTop = node.scrollHeight
    })
  }, [session.focus])

  return <aside className={styles.side} aria-label="侧边聊天" onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing &&
        event.currentTarget.contains(event.target as Node) && !event.currentTarget.querySelector('[aria-expanded="true"]')) onClose()
  }}>
    <SelectionActions scroll={history} onQuote={onQuote} />
    <div ref={history} tabIndex={-1} className={styles.history} role="log" aria-label="侧边聊天消息"
      onScroll={event => {
        const element = event.currentTarget
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40
      }}>
      {!messages?.length && <div className={styles.empty}>
        <AppIcon name="chatPlus" size={28} aria-hidden="true" />
        <h2>侧边聊天</h2>
        <p>这里继续提问，不会打断主聊天</p>
      </div>}
      <UIHost.Provider value={null}>
        <DraftAction.Provider value={null}>
          {messages?.map((message, index) => <MessageBubble request={message.isStreaming ? messages[index - 1] : undefined} key={message.id} readOnly message={message}
            projectMode={Boolean(conversation?.projectId)} isLoading={busy} isLast={message === last}
            onStreamLayout={scroll} onCopy={() => {}} onEdit={() => {}} onRegenerate={() => {}} />)}
        </DraftAction.Provider>
      </UIHost.Provider>
      {last?.isError && !busy && <Action label="重新编辑问题" onClick={() => {
        const previous = messages?.at(-2)
        if (previous?.role !== 'user') return
        const restored = splitQuotes(previous.content)
        store.update(draft => ({
          ...draft,
          quotes: [...new Set([...restored.quotes, ...(draft.quotes ?? [])])],
          input: draft.input.includes(restored.question) ? draft.input : [restored.question, draft.input].filter(Boolean).join('\n'),
          imageAttachments: [...new Map([...(previous.attachments ?? []), ...draft.imageAttachments].map(item => [item.id, item])).values()].slice(0, 6),
        }))
        field.current?.focus()
      }} />}
    </div>
    {children}
    <ChatComposer {...composer} sideChat store={store} inputRef={field}
      isLoading={busy} modelSelectionDisabled={busy}
      isRagProcessing={false} ragFiles={[]} ragStatusText=""
      onSend={(...args) => {
        follow.current = true
        composer.onSend(...args)
      }}
      onAbort={() => { if (session.id) window.electronAPI.abortChat(session.id) }} />
  </aside>
}
