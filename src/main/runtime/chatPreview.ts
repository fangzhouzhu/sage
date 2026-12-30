import { createAssistantTextStream, stripPrivateReasoning } from '../../shared/assistantText'

// Apply the same public-text boundary to a provisional preview and the
// completed introduction. Never use reasoning_content or a tool payload.
function publicProgress(text: string) {
  return text.split(
    /<\s*\/?\s*(?:[|｜]|arg_|tool_|function_|invoke|parameter)|^[ \t]*(?:\{|\[(?![^\]\n]*\]\()|(?:\x60{3,}|~{3,})\s*(?:json|openui|sage-ui|tool)|root\s*=\s*Stack\s*\()/im, 1
  )[0].trim()
}

export const progressPrompt = '需要调用工具时，在同一轮的公开正文中先用一两句自然的话告诉用户要做什么，再发出工具调用。首次说明将如何完成用户的具体目标，后续每个步骤用实际结果说明新发现或遇到的限制以及接下来做什么。并行的一组操作合并说明。不要披露内部推理、输出参数或提前宣称成功。直接回答和最终答复无需预告。'

export function stepNote(content: string, name: string, previous: string[], maxLength = 600) {
  const note = publicProgress(stripPrivateReasoning(content))
  if (note && note.length <= maxLength) return note
  const links = new Set(previous.flatMap(text => text.startsWith('搜索关键词') ? text.match(/^https?:\/\/\S+$/gm) ?? [] : []))
  const pages = previous.filter(text => /^网页标题[:：]/.test(text) && /^正文[:：]/m.test(text)).length
  const summary = links.size ? '找到了 ' + links.size + ' 条候选链接。'
    : pages ? '已读到 ' + pages + ' 个网页的正文。'
    : previous.length && previous.every(text => /^联网搜索失败/.test(text)) ? '这次没找到匹配的来源。'
    : previous.length && previous.every(text => /^网页抓取失败/.test(text)) ? '这些网页暂时打不开。' : ''
  const actions: Record<string, string> = {
    web_search: previous.length ? '我会继续查找相关来源。' : '我会先查找相关来源，再核对原文。',
    fetch_url: '我会查看原文，核对其中的关键信息。',
    run_project_command: '我会在隔离环境中处理数据。',
    generate_pdf: '我会把内容整理成 PDF。',
    generate_pptx: '我会把内容整理成演示文稿。',
    write_file: '我会把整理好的内容写入文件。', read_file: '我会先查看文件内容。',
    get_current_time: '我会先确认当前时间。', list_directory: '我会查看目录里的文件。',
    search_files: '我会查找相关文件。', search_file_content: '我会在文件里查找相关内容。',
    calculator: '我会先算出结果。', unit_convert: '我会先换算单位。',
  }
  return summary + (actions[name] ?? '')
}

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
    const text = publicProgress(stream.visible())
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
