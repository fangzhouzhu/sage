import React, { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { Conversation } from '../types/conversation'
import { FormTextarea } from './FormField'
import { createComposerDraft } from './InputBar'
import { DraftAction } from './MessageBlocks'
import MessageBubble from './MessageBubble'
import { UIHost } from './OpenUISurface'
import { Action } from './Workbench'
import desk from './Workbench.module.css'
import styles from './SideChat.module.css'

export interface SideSession {
  id?: string
  store: ReturnType<typeof createComposerDraft>
  open: boolean
  focus: number
}

export default function SideChat({ session, conversation, busy, onSend, onClose, onOpen, children }: {
  session: SideSession
  conversation?: Conversation
  busy: boolean
  onSend: (text: string) => void
  onClose: () => void
  onOpen: () => void
  children?: React.ReactNode
}) {
  const { store } = session
  const { input } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const field = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const messages = conversation?.messages
  const last = messages?.at(-1)
  const setInput = (value: string) => store.update(draft => ({ ...draft, input: value }))
  const scroll = () => {
    if (follow.current && history.current) history.current.scrollTop = history.current.scrollHeight
  }
  useLayoutEffect(scroll, [messages, input])
  useLayoutEffect(() => {
    const node = field.current
    if (!node) return
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
    node.scrollTop = node.scrollHeight
  }, [session.focus])

  const send = () => {
    if (!input.trim() || busy) return
    follow.current = true
    onSend(input.trim())
    setInput('')
    field.current?.focus()
  }

  return <aside className={styles.side} aria-label="侧边聊天" onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) onClose()
  }}>
    <header className={desk.toolbar}>
      <strong>侧边聊天</strong>
      {conversation && <Action icon="openExternal" label="在主窗口打开对话" onClick={onOpen} />}
      <Action icon="close" label="关闭侧边聊天" onClick={onClose} />
    </header>
    <div ref={history} className={styles.history} role="log" aria-label="侧边聊天消息"
      onScroll={event => {
        const element = event.currentTarget
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40
      }}>
      <UIHost.Provider value={null}>
        <DraftAction.Provider value={null}>
          {messages?.map(message => <MessageBubble key={message.id} readOnly message={message}
            projectMode={Boolean(conversation?.projectId)} isLoading={busy} isLast={message === last}
            onStreamLayout={scroll} onCopy={() => {}} onEdit={() => {}} onRegenerate={() => {}} />)}
        </DraftAction.Provider>
      </UIHost.Provider>
      {!messages?.length && <p className={desk.muted}>发送后会保存为独立对话。</p>}
      {last?.isError && !busy && <Action label="重新编辑问题" onClick={() => {
        const question = messages?.at(-2)?.content
        if (question && !input.includes(question)) setInput(question + (input ? '\n' + input : ''))
        field.current?.focus()
      }} />}
    </div>
    {children}
    <div className={styles.composer}>
      <FormTextarea ref={field} variant="quiet" aria-label="侧边聊天输入框" rows={3}
        placeholder="继续提问…" value={input} onChange={event => setInput(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            send()
          }
        }} />
      {busy && session.id ? <Action icon="stop" label="停止侧边回复" onClick={() => window.electronAPI.abortChat(session.id ?? null)} />
        : <Action icon="send" label="发送侧边消息" disabled={!input.trim()} onClick={send} />}
    </div>
  </aside>
}
