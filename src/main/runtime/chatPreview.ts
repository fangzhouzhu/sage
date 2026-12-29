import { createAssistantTextStream } from '../../shared/assistantText'

// A tool-enabled round may become an action. Only send provisional public
// text to the renderer. Never append these snapshots to the final answer.
export function createChatPreview(publish: (text: string) => void, signal?: AbortSignal) {
  const interval = 32
  const stream = createAssistantTextStream(() => {})
  let last = ''
  let next = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  function flush() {
    timer = undefined
    if (closed || signal?.aborted) return
    next = Date.now() + interval
    // Keep raw tool envelopes, JSON and interactive UI instructions private.
    // Markdown links at line start and ordinary fenced code are public text.
    const text = stream.visible().split(
      /<\s*\/?\s*(?:[|｜]|arg_|tool_|function_|invoke|parameter)|^[ \t]*(?:\{|\[(?![^\]\n]*\]\()|(?:\x60{3,}|~{3,})\s*(?:json|openui|sage-ui|tool)|root\s*=\s*Stack\s*\()/im, 1
    )[0].trim()
    if (text && text !== last) {
      last = text
      publish(text)
    }
  }

  return {
    append(chunk: string) {
      if (closed || signal?.aborted || !chunk) return
      stream.append(chunk)
      if (timer !== undefined) return
      const remaining = next - Date.now()
      if (remaining <= 0) flush()
      else timer = setTimeout(flush, remaining)
    },
    close() {
      closed = true
      clearTimeout(timer)
    },
  }
}
