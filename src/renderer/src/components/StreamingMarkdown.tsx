import { ScrollableTable } from './AnswerMarkdown'
import { withMessageBlocks } from './MessageBlocks'
import React, { useLayoutEffect, useRef } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Root } from 'mdast'
import styles from './MessageBubble.module.css'

// Keep links inert and avoid fetching images from a still-changing response.
// Plain pre/code also avoids running Prism on every update of an open fence.
const components: Components = {
  table: ScrollableTable,
  pre: withMessageBlocks(({ children }) => <pre>{children}</pre>, true),
  a: ({ children }) => <>{children}</>,
  img: ({ alt }) => <>{alt}</>,
}

export const StableMarkdown = React.memo(function StableMarkdown({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
})

const BLOCK_SIZE = 768

type Snapshot = { text: string; blocks: string[]; offset: number }

function prepareFrame(frame: Snapshot) {
  const tail = frame.text.slice(frame.offset)

  // Use the existing GFM parse to find top-level boundaries. Blank lines alone
  // can be inside lists, quotes or fences. Leave the last two nodes editable
  // while a partial marker can still change the preceding block.
  let boundary = 0
  function collectBoundary() {
    return (tree: Root) => {
      for (let i = tree.children.length - 2; i > 0; i--) {
        const start = tree.children[i].position?.start
        if (start?.column === 1 && start.offset && start.offset >= BLOCK_SIZE) {
          boundary = start.offset
          break
        }
      }
    }
  }

  const view = (
    <div className={styles.streaming}>
      {frame.blocks.map((block, index) => <StableMarkdown key={index} text={block} />)}
      <ReactMarkdown
        remarkPlugins={tail.length >= BLOCK_SIZE ? [remarkGfm, collectBoundary] : [remarkGfm]}
        components={components}
      >{tail}</ReactMarkdown>
    </div>
  )

  function advance(next: string): Snapshot {
    // Replacements and document-wide references need the entire source.
    if (!next.startsWith(frame.text) || /^ {0,3}\[.+?\]:/m.test(next)) {
      return { text: next, blocks: [], offset: 0 }
    }
    if (!boundary) return { ...frame, text: next }
    return { text: next, blocks: [...frame.blocks, tail.slice(0, boundary)], offset: frame.offset + boundary }
  }
  return { view, advance }
}

// App already batches incoming tokens by animation frame. Render that batch
// in this commit, without a second timer or a cascading state update. Only
// reuse boundaries from a committed parse, never an abandoned React render.
export default React.memo(function StreamingMarkdown({ text, onLayout }: { text: string; onLayout?: () => void }) {
  const previous = useRef<(next: string) => Snapshot>()
  const { view, advance } = prepareFrame(previous.current?.(text) ?? { text, blocks: [], offset: 0 })
  useLayoutEffect(() => {
    previous.current = advance
    onLayout?.()
  }, [advance, onLayout])
  return view
})
