import React from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ReplySource } from '../../src/renderer/src/components/ReplyLink'
import ChatArea from '../../src/renderer/src/components/ChatArea'
import styles from '../../src/renderer/src/components/ChatArea.module.css'
import '../../src/renderer/src/styles/global.css'

const host = document.getElementById('root')
const root = createRoot(host)
const query = selector => host.querySelector(selector)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const check = (ok, label) => { if (!ok) throw new Error(label) }
async function until(test, label) {
  for (let i = 0; i < 100; i++) {
    if (test()) return
    await wait(20)
  }
  throw new Error(label)
}

window.runTests = async (show, preview) => {
  const pause = () => wait(show ? 1200 : 0)
  let copied
  let code
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { code = value } } })
  for (const theme of ['light', 'dark']) {
    document.documentElement.dataset.theme = theme
    host.style.width = theme === 'dark' ? '420px' : '100%'
    let content = ''
    const render = (chunk, status = 'stream') => {
      content += chunk
      const message = {
        id: theme, role: 'assistant', content,
        ...(status === 'error' && { isError: true, replyError: { message: '连接中断', retryWithoutTools: false } }),
        isStreaming: status === 'stream', isStopped: status === 'stop',
      }
      flushSync(() => root.render(<ChatArea key={theme} messages={[message]} isLoading={message.isStreaming}
        onCopyMessage={m => { copied = m.content }} />))
    }
    // Compare continuous bursts with idle updates. Time from ChatArea input
    // to DOM mutation (not the monitor refresh), including batched chunks.
    if (theme === 'light') {
      for (const [kind, prefix] of [
        ['prose', '### 标题\n\n' + '中文段落 **强调**。\n\n'.repeat(40)],
        ['table', '|项目|说明|\n|---|---|\n' + '|北京|**测试**|\n'.repeat(120) + '|末行|'],
        ['code', '```js\n' + 'const value = 42;\n'.repeat(500)],
      ]) {
        content = ''
        render(prefix)
        await wait(180)
        const arrivals = []
        const lag = []
        let updates = 0
        const observer = new MutationObserver(() => {
          const end = query('.markdown-body')?.textContent.trimEnd().match(/标记(\d+)$/)
          if (!end || Number(end[1]) < lag.length) return
          const now = performance.now()
          while (lag.length <= Number(end[1])) lag.push(now - arrivals[lag.length])
          updates++
        })
        observer.observe(host, { subtree: true, characterData: true, childList: true })
        for (let i = 0; i < 24; i++) {
          arrivals.push(performance.now())
          render('标记' + i)
          await wait(10)
        }
        await until(() => lag.length === arrivals.length, kind + ' burst lost last chunk')
        observer.disconnect()
        lag.sort((a, b) => a - b)
        console.log('Stream timing burst ' + kind + ' commits ' + updates + ' / 24 median ' + lag[12].toFixed(1) + ' p95 ' + lag[22].toFixed(1) + ' ms')
        render('', 'done')
      }
      content = ''
    }
    render('开始')
    const latencies = []
    for (let i = 0; i < 5; i++) {
      await wait(90)
      const start = performance.now()
      render('继续')
      while (query('.markdown-body').textContent !== content) {
        if (performance.now() - start > 1500) throw new Error('missing streamed text')
        await wait(1)
      }
      latencies.push(performance.now() - start)
    }
    console.log('Stream timing ' + theme + ' idle update to DOM median ms ' + latencies.sort((a, b) => a - b)[2].toFixed(2))
    render('', 'done')
    content = ''
    render('<think>private</think>#')
    render('# Heading\r')
    render('\n\n- one\n- tw')
    await until(() => query('h2')?.textContent === 'Heading' && query('li:nth-child(2)')?.textContent === 'tw', 'heading and list')
    check(!host.textContent.includes('private'), 'hidden reasoning')
    await pause()
    render('o\n\n| A | B |\n| --')
    await until(() => query('.markdown-body').textContent.includes('| A'), 'incomplete table stays visible')
    render('- | --- |\n| x | y |\n\n``')
    await until(() => query('td:nth-child(2)')?.textContent === 'y', 'GFM table')
    await pause()
    render('`js\n# literal\n\n- item\n| a | b |\n``')
    await until(() => query('pre code')?.textContent.includes('- item'), 'open fence')
    check(!query('h1') && !query('[aria-label="复制代码"]'), 'literal code without Prism toolbar')
    await pause()
    render('`\n\n**bold')
    await until(() => query('.markdown-body p')?.textContent === '**bold', 'unclosed emphasis')
    render('**')
    await until(() => query('strong')?.textContent === 'bold', 'emphasis completed')
    await pause()
    render('', 'done')
    check(query('table') && query('h2') && query('strong'), 'final markdown')
    query('[aria-label="复制代码"]').click()
    check(code === '# literal\n\n- item\n| a | b |', 'copy code')
    query('[aria-label="复制消息"]').click()
    check(copied === content.replace('<think>private</think>', ''), 'copy visible source')
    await pause()

    content = ''
    render('## Long\n\n' + 'paragraph text '.repeat(180) + '\n\n~~~md\n\n# inside\n\n~~~\n\n- start')
    const scroll = query('.' + styles.scroll)
    render('\n- next\n\n' + 'line\n\n'.repeat(50) + 'end')
    await until(() => query('.markdown-body').textContent.endsWith('end') &&
      scroll.scrollHeight > scroll.clientHeight && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 2, 'follow delayed layout')
    check(query('pre code').textContent.includes('# inside') && !query('h1'), 'long prefix fence')
    const prefix = query('h2')
    scroll.scrollTop = 50
    // Hidden Electron windows can defer native scroll events until shown.
    scroll.dispatchEvent(new Event('scroll'))
    await wait(80)
    render('\n\n## More')
    await until(() => query('.markdown-body').textContent.endsWith('More'), 'long update')
    await wait(50)
    check(Math.abs(scroll.scrollTop - 50) < 2, 'preserve scrollback')
    check(query('h2') === prefix, 'reuse stable heading')
    render('\n\n```js\nconst x')
    render(' = 1', 'stop')
    await wait(150)
    check(host.textContent.includes('已停止生成') && query('.markdown-body').textContent.includes('const x = 1'), 'stop flushes last chunk')
    query('[aria-label="复制消息"]').click()
    check(copied === content, 'no synthetic closing fence')
    await pause()

    content = ''
    render('    indented\n\n\n\nnext', 'done')
    check(query('pre code')?.textContent === 'indented\n', 'preserve indented code')
    query('[aria-label="复制消息"]').click()
    check(copied === content, 'preserve whitespace on copy')

    content = ''
    render('| A | B | C | D |\n|---|---|---|---|\n|' + ('long-cell-'.repeat(14) + '|').repeat(4))
    const table = query('[aria-label="表格"]')
    check(table && table.scrollWidth > table.clientWidth && table.clientWidth <= host.clientWidth, 'wide table scrolls locally')
    const before = document.createElement('button')
    table.before(before)
    before.focus()
    console.log('Tab into table')
    await until(() => document.activeElement === table, 'Tab reaches streaming table')
    before.remove()
    render('\n| 1 | 2 | 3 | 4 |')
    await until(() => query('tbody tr:nth-child(2)'), 'append table row')
    check(document.activeElement === table, 'retain table focus')
    render('', 'done')
    check(query('tbody tr:nth-child(2) td:last-child').textContent === '4', 'complete table')

    content = ''
    render('**部分')
    render('正文')
    render('**', 'error')
    await wait(120)
    check(query('strong')?.textContent === '部分正文' && query('[role="alert"]') &&
      query('[aria-label="继续回答"]'), 'error preserves pending markdown and recovery')
    query('[aria-label="复制消息"]').click()
    check(copied === content, 'copy partial answer without error diagnostic')

    const failedSummary = {
      id: 'summary', role: 'assistant', content: '', isError: true,
      replyError: { message: 'ChatGPT 订阅请求失败 (HTTP 400)', retryWithoutTools: true },
      toolCalls: [{ toolName: 'generate_pdf', input: {} }],
    }
    const receipt = result => flushSync(() => root.render(<ChatArea key={theme} messages={[{
      ...failedSummary, toolResults: [{ toolName: 'generate_pdf', result }],
    }]} isLoading={false} />))
    receipt('PDF 已生成：C:/Sage/周报.pdf')
    check(query('[role="alert"]')?.textContent.includes('文件已生成，后续回复未完成') &&
      query('[aria-label="仅重试回复"]') && query('[title="C:/Sage/周报.pdf"]'), 'receipt survives failed summary')
    receipt('生成 PDF 失败：C:/Sage/周报.pdf')
    check(!host.textContent.includes('文件已生成') && !query('[title="C:/Sage/周报.pdf"]'), 'no success for failed write')

    const address = 'https://' + theme + '.example.test/news?article=123'
    const origin = new URL(address).origin
    const iconLoads = []
    let release
    const gate = new Promise(resolve => { release = resolve })
    let active = 0, peak = 0
    const favicon = color => 'data:image/svg+xml;base64,' + btoa(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="' +
      color + '"/><path d="M4 4h8L4 12h8" fill="none" stroke="white" stroke-width="2"/></svg>')
    let opened = ''
    let loads = 0
    window.electronAPI = { siteIcon: async key => {
      iconLoads.push(key)
      if (key === origin) return favicon('#fa7921')
      if (key === 'https://other.test') throw new Error('unavailable')
      peak = Math.max(++active, peak)
      await gate
      active--
      if (key.startsWith('https://b.')) return 'data:image/png;base64,AA=='
      if (key.startsWith('https://c.')) return null
      return favicon(key.startsWith('https://a.') ? '#008975' : '#415fff')
    }, previewLink: async url => {
      loads++
      if (url !== address) throw new Error('unavailable')
      return preview
    } }
    const searches = ['北京跨年活动', '预约时间', '地铁延时', '门票'.repeat(80)]
    const message = {
      id: 'web', role: 'assistant', durationMs: 32000,
      content: '[活动详情](' + address + ') [其他](https://other.test) [无效](javascript:alert)',
      toolCalls: searches.map(query => ({ toolName: 'web_search', input: { query } })),
      toolResults: searches.map(() => ({ toolName: 'web_search', result: '1. Example\n' + address +
        '\n\n2. 重复网页\n' + address + '\n\n3. 无效网址\nhttps://secret@example.test/' +
        Array.from({length: 9}, (_, i) => '\n\n' + (i + 4) + '. 北京跨年活动指南与交通安排 ' + (i + 1) +
          '\nhttps://' + 'aabcdefbc'[i] + '.' + theme + '.test/news/' + i).join('') })),
    }
    const openSide = url => { opened = url }
    const renderWeb = (update = message) => flushSync(() => root.render(<ReplySource.Provider value={openSide}>
      <ChatArea messages={[update]} isLoading={Boolean(update.isStreaming)} />
    </ReplySource.Provider>))
    renderWeb()
    const link = query('.markdown-body a')
    const popover = () => query('[aria-label="网页预览"]:popover-open')
    check(host.querySelectorAll('.markdown-body a').length === 2 && !loads && !iconLoads.length, 'valid links only, no prefetch')
    link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await until(() => popover()?.querySelector('a > img')?.naturalWidth, 'hover thumbnail')
    await until(() => popover()?.querySelector('span img[width="16"]')?.naturalWidth, 'popover site icon')
    check(iconLoads.length === 1 && iconLoads[0] === origin, 'request only the origin of a visible preview')
    const bounds = popover().getBoundingClientRect()
    check(bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight &&
      popover().textContent.includes('Test & demo'), 'preview title and bounds')
    popover().querySelector('strong').click()
    check(opened === address, 'card opens side panel')
    await wait(30)
    const second = host.querySelectorAll('.markdown-body a')[1]
    second.focus()
    second.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await until(() => popover()?.textContent.includes('暂无网页缩略图'), 'fallback')
    popover().querySelector('a').focus()
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await until(() => !popover() && document.activeElement === second, 'Escape restores focus')
    second.click()
    check(opened === 'https://other.test/', 'link opens side panel without thumbnail')
    const timeline = query('[aria-label="回答过程"]')
    check(timeline.querySelector('summary').textContent === '用时 32秒', 'elapsed heading')
    timeline.querySelector('summary').click()
    await until(() => timeline.querySelector('details[open]'), 'search group')
    const group = timeline.querySelector('details')
    check(group.querySelector('summary').textContent.includes('已搜索网页 4 次') &&
      group.querySelectorAll('details').length === 4 && group.scrollWidth <= group.clientWidth + 1, 'queries grouped')
    check(!iconLoads.some(key => key.endsWith('.' + theme + '.test')), 'collapsed searches request no icons')
    const trigger = group.querySelector('details').querySelector('summary')
    const openGrid = () => new Promise((resolve, reject) => {
      const started = performance.now()
      const observer = new MutationObserver(() => {
        if (!group.querySelector('[aria-label="搜索来源"] a')) return
        observer.disconnect()
        clearTimeout(timeout)
        resolve(performance.now() - started)
      })
      const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('source grid timeout')) }, 2000)
      observer.observe(group, { childList: true, subtree: true })
      trigger.click()
    })
    const ready = await openGrid()
    check(group.querySelector('details').open, 'show individual results')
    opened = ''
    const grid = () => group.querySelector('[aria-label="搜索来源"]')
    let source = grid().querySelector('a')
    grid().scrollIntoView({block: 'center'})
    check(source.textContent === 'Example' && group.scrollWidth <= group.clientWidth + 1, 'source title fits narrow layout')
    check(group.querySelectorAll('[aria-label="搜索来源"] a').length === 10, 'deduplicate and reject unsafe sources')
    check(group.querySelector('details').scrollWidth <= group.clientWidth, 'source pills wrap')
    await until(() => active === 4, 'visible origins share four slots')
    const originCount = () => iconLoads.filter(key => key.endsWith('.' + theme + '.test')).length
    check(originCount() === 4 && grid().querySelectorAll('svg').length === 0, 'no fallback while loading')
    const gridHeight = grid().getBoundingClientRect().height
    trigger.click()
    await until(() => !grid(), 'unmount pending sources')
    release()
    await wait(90)
    check(originCount() === 4 && active === 0, 'drop hidden queue')
    trigger.click()
    await until(() => grid(), 'reopen sources')
    grid().scrollIntoView({block: 'center'})
    await until(() => grid().querySelectorAll('img').length === 6 && grid().querySelectorAll('svg').length === 4,
      'broken and missing icons use globe')
    check(grid().getBoundingClientRect().height === gridHeight && peak === 4, 'fixed slots, bounded work')
    const count = iconLoads.length
    check(originCount() === 6 && iconLoads.filter(key => key === origin).length === 1,
      'coalesce same-site pills, reuse preview icon')
    trigger.click()
    await until(() => !grid(), 'collapse warmed sources')
    const warm = await openGrid()
    await until(() => grid()?.querySelectorAll('img').length === 6, 'warm sources')
    console.log('Stream timing sources', theme, '10 pills, text by', ready.toFixed(1), 'ms, warm by',
      warm.toFixed(1), 'ms, peak', peak, 'warm IPC', iconLoads.length - count)
    await wait(80)
    check(iconLoads.length === count && grid().querySelectorAll('svg').length === 4,
      'successful and failed icons both cached')
    source = grid().querySelector('a')
    trigger.focus()
    console.log('Tab into sources')
    await until(() => document.activeElement === source, 'keyboard focus enters source grid')
    source.click()
    check(opened === address, 'search source in side panel')
    group.querySelector('summary').click()
    check(!group.open, 'collapse queries')
    await pause()

    // Stream into a reply with all four queries expanded. No source DOM or requests
    // should be recreated while only the answer changes.
    const liveWeb = text => renderWeb({ ...message, id: 'web-live', content: text, isStreaming: true })
    liveWeb('整理中')
    const livePanel = query('[aria-label="回答过程"]')
    livePanel.querySelector('summary').click()
    await until(() => livePanel.querySelectorAll('[aria-label="执行过程"] details details').length === 4, 'live searches')
    livePanel.querySelectorAll('[aria-label="执行过程"] details details > summary').forEach(item => item.click())
    const liveLinks = () => livePanel.querySelectorAll('[aria-label="搜索来源"] a')
    await until(() => liveLinks().length === 40, 'expanded sources')
    const firstIcon = liveLinks()[0].querySelector('img')
    const samples = []
    for (let i = 1; i <= 40; i++) {
      const t = performance.now()
      liveWeb('汇总' + '内容'.repeat(i))
      samples.push(performance.now() - t)
    }
    samples.sort((a, b) => a - b)
    await wait(80)
    check(firstIcon && firstIcon === liveLinks()[0]?.querySelector('img') && iconLoads.length === count,
      'stream preserves icons without extra requests')
    console.log('Stream timing 40 expanded source links', theme, '40 updates, median', samples[19].toFixed(2),
      'p95', samples[37].toFixed(2), 'ms, extra IPC', iconLoads.length - count)

    // A tool-assisted reply may deliver the entire answer after verification.
    const renderActivity = (body, streaming, thread = 'activity') => {
      const message = {
        id: 'activity', role: 'assistant', content: body, isStreaming: streaming,
        toolCalls: [{ toolName: 'run_project_command', input: { note: '我会检查页面。', command: 'verify_html demo.html' } }],
        toolResults: [{ toolName: 'run_project_command', result: JSON.stringify({ status: 'completed', output: '检查通过' }) }],
      }
      flushSync(() => root.render(<ChatArea key={thread + theme} messages={[message]} isLoading={streaming} />))
    }
    renderActivity('', true)
    renderActivity('## 结果\n\n' + '检查记录\n\n'.repeat(80), false)
    const view = query('.' + styles.scroll)
    const heading = query('h2').getBoundingClientRect()
    check(heading.top >= view.getBoundingClientRect().top && heading.bottom <= view.getBoundingClientRect().bottom,
      'one-shot answer starts in view')
    check(query('[aria-label="滚动到最新消息"]'), 'can jump to the end of a long result')
    renderActivity('', true, 'before-done')
    const verified = '## 已验证\n\n' + '检查记录\n\n'.repeat(80)
    renderActivity(verified, true, 'before-done')
    renderActivity(verified, false, 'before-done')
    check(query('h2').getBoundingClientRect().top >= 0, 'keep start when the last token arrives before completion')
    renderActivity('', true, 'focus')
    const focusView = query('.' + styles.scroll)
    check(query('[aria-label="回答过程"]').textContent.includes('我会检查页面。'), 'introduction visible before opening tool details')
    await until(() => query('[aria-label="回答过程"] details'), 'inline tool details available')
    const details = query('[aria-label="回答过程"] details')
    details.open = true
    details.querySelector('summary').focus()
    const position = focusView.scrollTop
    renderActivity('## 结果\n\n' + '更多内容\n\n'.repeat(90), true, 'focus')
    await wait(100)
    check(details.open && document.activeElement === details.querySelector('summary') && focusView.scrollTop === position,
      'keep focus and position while reading tool output')
  }
}
