export const truncatedReplyNotice = '输出已截断，已保留收到的正文。'
export type ReplyError = { message: string; retryWithoutTools: boolean }
const truncatedReplySuffix = '\n\n' + truncatedReplyNotice

export function markTruncatedReply(text: string): string {
  return text + truncatedReplySuffix
}

export function splitTruncatedReply(text: string): { text: string; truncated: boolean } {
  const truncated = text.endsWith(truncatedReplySuffix)
  return { text: truncated ? text.slice(0, -truncatedReplySuffix.length) : text, truncated }
}

export function stripPrivateReasoning(text: string): string {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)|<\/think>/gi, '')
}

// Keep a possible split tag private until its next characters arrive.
export function stripPendingTag(text: string, tags: string[]): string {
  const start = text.lastIndexOf('<')
  if (start < 0) return text
  const tail = text.slice(start).toLowerCase()
  return tags.some(tag => tag.startsWith(tail) && tag !== tail) ? text.slice(0, start) : text
}

// Retain only a possible split delimiter. Never rescan the accumulated answer
// or keep the hidden payload. Filter reasoning first, even inside a tool call.
function hideBlocks(open: string, close: string, stripOrphanClose = false) {
  const tags = stripOrphanClose ? [open, close] : [open]
  let pending = ''
  let hidden = false
  return (chunk: string, final = false) => {
    const input = pending + chunk
    pending = ''
    if (!input.includes('<')) return hidden ? '' : input

    let result = ''
    let start = 0
    for (let i = input.indexOf('<'); i >= 0; i = input.indexOf('<', start)) {
      if (!hidden) result += input.slice(start, i)
      const candidates = hidden ? [close] : tags
      const marker = input.slice(i, i + close.length).toLowerCase()
      const tag = candidates.find(candidate => marker.startsWith(candidate))
      if (tag) {
        hidden = tag === open
        start = i + tag.length
      } else if (!final && candidates.some(candidate => candidate.startsWith(marker))) {
        pending = input.slice(i)
        return result
      } else {
        if (!hidden) result += '<'
        start = i + 1
      }
    }
    return hidden ? result : result + input.slice(start)
  }
}

export function createAssistantTextStream(onToken: (token: string) => void) {
  const reasoning = hideBlocks('<think>', '</think>', true)
  const tools = hideBlocks('<tool_call>', '</tool_call>')
  let answer = ''
  function publish(text: string) {
    if (!text) return
    answer += text
    onToken(text)
  }
  return {
    visible: () => answer,
    append(chunk: string) {
      publish(tools(reasoning(chunk)))
    },
    finish(truncated = false) {
      publish(truncated ? markTruncatedReply('') : tools(reasoning('', true), true))
      return answer
    },
  }
}
