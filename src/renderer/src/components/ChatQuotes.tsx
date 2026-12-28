import React from 'react'
import AppIcon from './AppIcon'
import styles from './ChatQuotes.module.css'

// Keep the existing Markdown wire format so saved conversations and model history agree.
export function withQuotes(quotes: string[], question: string) {
  return [...quotes.map(text => text.replace(/\r\n?/g, '\n').replace(/^/gm, '> ')), question].filter(Boolean).join('\n\n')
}

export function splitQuotes(content: string) {
  const quotes: string[] = []
  let question = content
  while (question.startsWith('> ')) {
    const end = question.indexOf('\n\n')
    const block = end < 0 ? question : question.slice(0, end)
    if (!block.split('\n').every(line => line.startsWith('> '))) break
    quotes.push(block.replace(/^> /gm, ''))
    question = end < 0 ? '' : question.slice(end + 2)
  }
  return { quotes, question }
}

export function ChatQuotes({ quotes, onRemove }: { quotes: string[]; onRemove?: (index: number) => void }) {
  if (!quotes.length) return null
  return <div className={styles.row} role="group" aria-label={onRemove ? '待发送引用' : '消息引用'}>
    {quotes.map((text, index) => (
      <div className={styles.chip} key={index}>
        <details>
          <summary title={text}><AppIcon name="chat" size={14} /><span>{text}</span></summary>
          <div className={styles.full}>{text}</div>
        </details>
        {onRemove && <button type="button" title="移除引用" aria-label={'移除引用 ' + text.slice(0, 32)}
          onClick={() => onRemove(index)}><AppIcon name="close" size={13} /></button>}
      </div>
    ))}
  </div>
}
