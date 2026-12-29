import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

const require = createRequire(import.meta.url)
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sage-side-chat-'))
const html = path.resolve('.side-chat-' + process.pid + '.html')
function mockChat() {
  const list = async () => []
  const listeners = {}
  const events = Object.fromEntries(['Token', 'ToolCall', 'ToolResult', 'ModelInfo', 'Attachments', 'Done', 'Error',
    'ToolApprovalRequest', 'ToolApprovalCancelled', 'PrepareQuit'].map(name => {
    const set = listeners[name] = new Set()
    return ['on' + name, fn => { set.add(fn); return () => set.delete(fn) }]
  }))
  window.sent = []
  window.saved = []
  window.emit = (name, data) => listeners[name].forEach(fn => fn(data))
  window.electronAPI = {
    ...events, listModels: list, listSkills: list, getModelConfig: async () => ({}),
    projects: { list }, agents: { list }, kb: { list }, automation: { list }, workspaces: { list },
    task: { list, onUpdate: () => () => {} }, rag: { onStatus: () => () => {} },
    approvalMode: { getSettings: async () => ({ regular: 'auto' }) },
    storage: {
      list: async () => [{ id: 'main', title: '项目说明', createdAt: Date.now(), updatedAt: Date.now() }],
      page: async () => ({ messages: [
        { id: 'q', role: 'user', content: '介绍项目' },
        { id: 'a', role: 'assistant', content: '项目背景、代码来源及采集流程。' },
      ] }),
      save: async (meta, messages) => window.saved.push({ meta, messages }),
      updateMeta: async () => {}, getActive: async () => 'main', setActive: async id => { window.active = id }, summarizeTitle: async () => null,
    },
    sendMessage: async (history, text, id) => window.sent.push({ history, text, id }),
    abortChat: conversationId => window.emit('Done', { conversationId, status: 'aborted' }),
  }
}

async function verify(url, output) {
  const { app, BrowserWindow } = require('electron')
  const assert = require('node:assert/strict')
  app.disableHardwareAcceleration()
  app.setPath('userData', output)
  await app.whenReady()
  const win = new BrowserWindow({ show: false, frame: false, width: 1000, height: 600, webPreferences: { sandbox: true, backgroundThrottling: false } })
  const errors = []
  win.webContents.on('console-message', (_, level, message) => { if (level >= 3) { errors.push(message); console.error(message) } })
  const js = code => win.webContents.executeJavaScript(code)
  const wait = async () => { await win.webContents.capturePage(); await new Promise(resolve => setTimeout(resolve, 100)) }
  const key = async (key, code) => {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',
      { type, key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' && type === 'keyDown' ? '\r' : undefined })
    await wait()
  }
  await win.loadURL(url)
  win.webContents.debugger.attach('1.3')
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  const select = async selector => {
    await js(`(() => { const node = document.querySelector('${selector}').firstChild
      getSelection().setBaseAndExtent(node, 0, node, 4) })()`)
    await wait()
  }
  const click = async label => {
    await js(`document.querySelector('[aria-label="${label}"]').click()`)
    await wait()
  }
  const launchChat = async () => {
    const shortcut = 'document.querySelector("[role=tabpanel]:not([hidden]) h3 + div button")'
    assert.equal(await js(shortcut + '.textContent'), '侧边聊天')
    await js(shortcut + '.focus()')
    await key('Enter', 13)
    assert.equal(await js('document.activeElement === ' + side), true)
    assert.equal(await js('document.querySelector("[role=tab][aria-selected=true]").textContent'), '侧边聊天')
  }
  const capture = async file => require('node:fs').writeFileSync(require('node:path').join(output, file + '.png'), (await win.webContents.capturePage()).toPNG())
  const main = 'document.querySelector("[aria-label=消息输入框]")'
  const side = 'document.querySelector("[aria-label=侧边聊天输入框]")'
  const draftQuote = 'document.querySelector("[aria-label=侧边聊天] [aria-label=待发送引用] summary")'
  const sentQuote = 'document.querySelector("[aria-label=侧边聊天消息] [aria-label=消息引用] summary")'
  const menu = 'document.querySelector("[aria-label=引用选中文本]")'
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await js('localStorage.setItem("sage-appearance", JSON.stringify({theme:"dark"}))')
      await win.loadURL(url)
    }
    for (let i = 0; i < 80 && !await js('!!document.querySelector(".markdown-body p")'); i++) await wait()
    await js(`import('/src/renderer/src/appearance.ts').then(module => { module.updateAppearance({theme: "${theme}"}) })`)
    assert.equal(await js('document.documentElement.dataset.theme'), theme)
    await click('展开工作区')
    await capture(theme + '-home')
    await launchChat()
    assert.ok(await js('document.body.innerText.includes("这里继续提问，不会打断主聊天")'))
    assert.equal(await js(side + '.value'), '')
    assert.equal(await js('!!' + draftQuote), false)
    assert.equal(await js('saved.length'), 0)
    await capture(theme + '-empty')
    await win.webContents.insertText('切换标签保留草稿')
    await click('新建标签页')
    await launchChat()
    assert.equal(await js(side + '.value'), '切换标签保留草稿')
    assert.equal(await js('document.querySelectorAll("[role=tab][title=侧边聊天]").length'), 1)
    await js(side + '.select()')
    await key('Backspace', 8)
    await click('关闭标签页 侧边聊天')
    assert.equal(await js('document.activeElement.textContent'), '新标签页')
    await click('收起工作区')
    await select('[data-chat-text]')
    await key('Escape', 27)
    assert.equal(await js('!!' + menu), false)
    await select('.markdown-body p')
    const pos = await js(`(() => { const r=${menu}.firstElementChild.getBoundingClientRect();return {x:r.left+8,y:r.top+8} })()`)
    require('node:fs').writeFileSync(require('node:path').join(output, theme + '-selection.png'), (await win.webContents.capturePage()).toPNG())
    for (const type of ['mousePressed','mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
      { ...pos, type, button: 'left', clickCount: 1 })
    await wait()
    assert.equal(await js(main + '.value'), '')
    assert.equal(await js('document.querySelector("[aria-label=待发送引用] summary").textContent'), '项目背景')
    await select('[data-chat-text]')
    await key('Tab', 9)
    assert.equal(await js('document.activeElement.textContent'), '添加到对话')
    await key('ArrowRight', 39)
    assert.equal(await js('document.activeElement.textContent'), '在侧边聊天中提问')
    await key('Enter', 13)
    assert.equal(await js('document.activeElement === ' + side), true)
    assert.equal(await js(side + '.value'), '')
    assert.equal(await js(draftQuote + '.textContent'), '介绍项目')
    require('node:fs').writeFileSync(require('node:path').join(output, theme + '-draft.png'), (await win.webContents.capturePage()).toPNG())
    assert.equal(await js('saved.length'), 0)
    assert.ok(await js(`(() => {
      const chip = ${draftQuote}.getBoundingClientRect()
      const field = ${side}.getBoundingClientRect()
      const send = document.querySelector('[aria-label=发送侧边消息]').getBoundingClientRect()
      const add = document.querySelector('[aria-label=侧边聊天] [aria-label=添加图片]').getBoundingClientRect()
      return chip.bottom <= field.top && field.bottom <= send.top && Math.abs(send.top - add.top) < 2
    })()`))
    await js(draftQuote + '.focus()')
    await key('Enter', 13)
    assert.ok(await js(draftQuote + '.parentElement.open'))
    await key('Enter', 13)
    assert.equal(await js(draftQuote + '.parentElement.open'), false)
    await js(side + '.focus()')
    await win.webContents.insertText('请举例')
    await select('.markdown-body p')
    await js(menu + '.lastElementChild.click()')
    await wait()
    assert.equal(await js(draftQuote + '.closest("[role=group]").children.length'), 2)
    await js(`document.querySelector('[aria-label=侧边聊天] [aria-label="移除引用 项目背景"]').focus()`)
    await key('Enter', 13)
    await wait()
    assert.equal(await js(side + '.value'), '请举例')
    assert.equal(await js(draftQuote + '.textContent'), '介绍项目')
    await key('Enter', 13)
    const first = await js('sent[0]')
    assert.notEqual(first.id, 'main')
    assert.equal(first.text, '> 介绍项目\n\n请举例')
    assert.deepEqual(first.history, [])
    assert.equal(await js('saved[0].meta.id'), first.id)
    assert.equal(await js('!!' + draftQuote), false)
    assert.equal(await js(sentQuote + '.textContent'), '介绍项目')
    assert.equal(await js('document.querySelector("[aria-label=侧边聊天消息] [data-chat-text]").textContent'), '请举例')
    await js("emit('Token',{conversationId:'main',token:'干扰'});for(const token of '示例回答') emit('Token',{conversationId:sent[0].id,token});emit('Done',{conversationId:sent[0].id})")
    await wait()
    await select('[aria-label=侧边聊天消息] .markdown-body p')
    await js(menu + '.lastElementChild.click()')
    await wait()
    assert.equal(await js(draftQuote + '.textContent'), '示例回答')
    assert.equal(await js(side + '.value'), '')
    win.setContentSize(1920, 900)
    await wait()
    require('node:fs').writeFileSync(require('node:path').join(output, theme + '-wide.png'), (await win.webContents.capturePage()).toPNG())
    win.setContentSize(1000, 600)
    await wait()
    await win.webContents.insertText('具体一点')
    await key('Enter', 13)
    assert.equal(await js('sent[1].id'), first.id)
    assert.equal(await js('sent[1].history.at(-1).content'), '示例回答')
    await js("emit('Error',{conversationId:sent[1].id,error:'测试错误'})")
    await wait()
    await js('document.querySelector("[aria-label=重新编辑问题]").click()')
    await wait()
    assert.equal(await js(side + '.value'), '具体一点')
    assert.equal(await js(draftQuote + '.textContent'), '示例回答')
    await win.webContents.insertText('长文本'.repeat(200))
    await wait()
    for (const field of [main, side]) assert.ok(await js(`(() => {const r=${field}.getBoundingClientRect();return r.width>80 && r.right<=innerWidth && r.bottom<=innerHeight})()`))
    require('node:fs').writeFileSync(require('node:path').join(output, theme + '.png'), (await win.webContents.capturePage()).toPNG())
    await key('Escape', 27)
    assert.equal(await js('document.activeElement === ' + main), true)
    assert.equal(await js(main + '.value'), '')
    assert.equal(await js('document.querySelector("[aria-label=待发送引用] summary").textContent'), '项目背景')
    assert.equal(await js('window.active'), 'main')
    await js('document.querySelector("[aria-label=重新打开侧边聊天]").click()')
    await wait()
    assert.ok(await js(side + '.value.length > 500'))
    await key('Enter', 13)
    await js(main + '.focus()')
    await key('Enter', 13)
    assert.equal(await js('sent[2].id'), first.id)
    assert.equal(await js('sent[3].id'), 'main')
    await js('document.querySelector("[aria-label=停止侧边回复]").click()')
    await wait()
    assert.ok(await js('!!document.querySelector("[aria-label=停止生成]")'))
    assert.ok(await js('!!document.querySelector("[aria-label=发送侧边消息]")'))
    await js("emit('Done',{conversationId:'main'})")
    await wait()
    await click('收起工作区')
    await click('新对话')
    await click('展开工作区')
    await launchChat()
    await win.webContents.insertText('独立的问题')
    await key('Enter', 13)
    assert.equal(await js('sent[4].text'), '独立的问题')
    assert.deepEqual(await js('sent[4].history'), [])
    assert.equal(await js('window.active'), null)
    await js("emit('Done',{conversationId:sent[4].id})")
    await wait()
    await js(main + '.focus()')
    await win.webContents.insertText('开始主聊天')
    await key('Enter', 13)
    assert.notEqual(await js('sent[5].id'), await js('sent[4].id'))
    assert.ok(await js('document.querySelector("[aria-label=侧边聊天消息]").innerText.includes("独立的问题")'))
  }
  assert.deepEqual(errors, [])
  console.log('Side chat UI checks passed', output)
}

const server = await createServer({ configFile: false, plugins: [react()], server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
try {
  fs.writeFileSync(html, `<!doctype html><meta charset="UTF-8"><div id="root"></div><script>(${mockChat})()</script><script type="module" src="/src/renderer/src/main.tsx"></script>`)
  await server.listen()
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/' + path.basename(html)
  const file = path.join(output, 'check.cjs')
  fs.writeFileSync(file, `(${verify})(${JSON.stringify(url)},${JSON.stringify(output)}).then(()=>require('electron').app.exit(0),e=>{console.error(e);require('electron').app.exit(1)})`)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const code = await new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [file], { env, windowsHide: true, stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', resolve)
  })
  if (code !== 0) throw new Error('Side chat checks failed')
} finally {
  await server.close()
  fs.unlinkSync(html)
}
