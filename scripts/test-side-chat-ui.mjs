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
  const planListeners = new Set()
  window.refreshPlans = () => planListeners.forEach(listener => listener())
  const taskListeners = new Set()
  window.runs = []
  window.pushRun = task => {
    window.runs = [task, ...window.runs.filter(run => run.id !== task.id)]
    taskListeners.forEach(listener => listener(task))
  }
  window.sent = []
  window.saved = []
  window.emit = (name, data) => listeners[name].forEach(fn => fn(data))
  window.electronAPI = {
    ...events, listModels: list, listSkills: list, getModelConfig: async () => ({}),
    projects: { list }, agents: { list }, kb: { list }, automation: { list, onChange: fn => { planListeners.add(fn); return () => planListeners.delete(fn) } }, workspaces: { list },
    task: { list: async () => window.runs, get: async id => window.runs.find(run => run.id === id), onUpdate: fn => { taskListeners.add(fn); return () => taskListeners.delete(fn) } }, rag: { onStatus: () => () => {} },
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
    await js("emit('Done',{conversationId:sent[5].id})")
    await wait()
    await js(`window.plan = { id: 'brief', name: '每日简报', prompt: '汇总今天的新闻', frequency: 'daily', time: '10:00', enabled: false }
      window.electronAPI.automation.list = async () => [plan]
      const now = Date.now()
      window.oldRun = { id: 'first', scheduleId: plan.id, title: plan.name, prompt: plan.prompt, status: 'completed',
        createdAt: now - 86400000, updatedAt: now - 86400000 + 39000,
        attempts: [{startedAt: now - 86400000, endedAt: now - 86400000 + 39000}],
        steps: [], outputFiles: [], result: '昨天的**简报**' }
      window.runs = [oldRun]`)
    await click('定时任务')
    await wait()
    await js('Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="打开聊天").focus()')
    await key('Enter', 13)
    assert.equal(await js('window.active'), 'schedule-brief')
    const currentClock = 'document.querySelector("#recent-list button[aria-current=page] [aria-label=定时任务]")'
    const assertTaskMark = async (row, label) => {
      assert.ok(await js(`(() => {
        const row = document.querySelector('${row}')
        const icon = row.querySelector('[role=img][aria-label="${label}"]')
        if (!icon || icon !== row.lastElementChild || icon.tabIndex >= 0) return false
        const bounds = row.getBoundingClientRect()
        const mark = icon.getBoundingClientRect()
        return mark.width === 12 && mark.height === 12 &&
          Math.abs(bounds.top + bounds.height / 2 - mark.top - mark.height / 2) < 1 &&
          bounds.right - mark.right >= 0 && bounds.right - mark.right <= 10 &&
          icon.previousElementSibling.getBoundingClientRect().right <= mark.left
      })()`), label + '图标应在会话行右侧居中，且不遮挡其他状态')
    }
    const currentRow = '#recent-list button[aria-current=page]'
    await assertTaskMark(currentRow, '定时任务')
    assert.ok(await js('document.body.innerText.includes("由定时任务发送") && document.body.innerText.includes("用时 39秒")'))
    assert.equal(await js('document.querySelector(".markdown-body strong").textContent'), '简报')
    await js('window.nextRun = {...oldRun, id:"second", createdAt:Date.now(), updatedAt:Date.now(), status:"running", attempts:[], steps:[{id:"plan", type:"plan", label:"制定执行计划",content:"收集新闻并汇总"}], result:""};pushRun(nextRun)')
    await wait()
    const hasTaskControls = '!!document.querySelector("[aria-label=任务操作]")'
    assert.ok(await js(hasTaskControls))
    assert.ok(await js('document.body.innerText.includes("制定执行计划") && document.body.innerText.includes("已用时") && !document.body.innerText.includes("后台任务已创建")'))
    const summary = 'Array.from(document.querySelectorAll("details[aria-label=回答过程] > summary")).at(-1)'
    await js(summary + '.scrollIntoView({block:"center"})')
    await wait()
    await capture(theme + '-schedule-collapsed')
    await js(summary + '.focus()')
    await key('Enter', 13)
    await key('Tab', 9)
    await key('Enter', 13)
    assert.ok(await js('document.body.innerText.includes("收集新闻并汇总")'))
    assert.equal(await js('document.body.innerText.split("制定执行计划").length'), 2)
    await capture(theme + '-schedule-progress')
    await key('Escape', 27)
    assert.ok(await js('!document.body.innerText.includes("收集新闻并汇总")'))
    await js('window.doneRun = {...nextRun, updatedAt:Date.now(), status:"completed",result:"今天的简报"}; pushRun(doneRun); pushRun(doneRun)')
    await wait()
    assert.equal(await js('document.body.innerText.split("由定时任务发送").length'), 3)
    assert.equal(await js('document.querySelectorAll("[data-chat-text]").length'), 2)
    assert.ok(await js('document.body.innerText.includes("今天的简报")'))
    assert.ok(await js(hasTaskControls))
    await js(summary + '.click()')
    await wait()
    assert.ok(await js(hasTaskControls))
    assert.ok(await js('document.body.innerText.includes("制定执行计划")'))
    await js(summary + '.click()')
    assert.equal(await js('saved.at(-1).meta.id'), 'schedule-brief')
    await js(main + '.focus()')
    await win.webContents.insertText('对比两天的新闻')
    await key('Enter', 13)
    assert.equal(await js('sent.at(-1).id'), 'schedule-brief')
    assert.equal(await js('sent.at(-1).history.at(-1).content'), '今天的简报')
    await js('pushRun({...doneRun, id:"third", createdAt:Date.now(), updatedAt:Date.now(), result:"第三期简报"})')
    await wait()
    assert.ok(await js('!document.body.innerText.includes("第三期简报")'))
    await js('emit("Token",{conversationId:"schedule-brief",token:"对比完成"}); emit("Done",{conversationId:"schedule-brief"})')
    await wait()
    assert.ok(await js('document.body.innerText.includes("对比完成") && document.body.innerText.includes("第三期简报")'))
    await js('pushRun({...doneRun, id:"fourth", scheduleId:"weekly", title:"周报", result:"本周结果"})')
    await wait()
    assert.equal(await js('window.active'), 'schedule-brief')
    assert.ok(await js('document.querySelector("#recent-list").innerText.includes("周报")'))
    await js('Array.from(document.querySelectorAll("#recent-list button")).find(b=>b.textContent==="周报").click()')
    await wait()
    assert.equal(await js('window.active'), 'schedule-weekly')
    assert.ok(await js('document.body.innerText.includes("本周结果") && !document.body.innerText.includes("第三期简报")'))

    await click('新对话')
    const instruction = '每天上午10点帮我汇总AI和机器人相关的信息，后续执行结果就发到当前会话中'
    await js('window.createdPlans = []; window.electronAPI.automation.change = async change => { createdPlans.push(change);const created={...change.plan,id:"tech",conversationId:change.conversationId,next:Date.now()+86400000};electronAPI.automation.list=async()=>[plan,created];refreshPlans();return [created] };void 0')
    const sentBefore = await js('sent.length')
    await js(main + '.focus()')
    await win.webContents.insertText(instruction)
    await key('Enter', 13)
    assert.ok(await js('document.querySelector("dialog[open]").textContent.includes("每天 10:00")'))
    await key('Escape', 27)
    assert.equal(await js(main + '.value'), instruction)
    assert.equal(await js('createdPlans.length'), 0)
    await js(main + '.focus()')
    await key('Enter', 13)
    await key('Tab', 9)
    assert.equal(await js('document.activeElement.textContent'), '创建并启用')
    await key('Enter', 13)
    assert.equal(await js('createdPlans.length'), 1)
    assert.equal(await js('createdPlans[0].plan.prompt'), '汇总AI和机器人相关的信息')
    const destination = await js('window.active')
    assert.ok(destination && destination !== 'schedule-tech')
    await assertTaskMark(currentRow, '定时任务')
    assert.equal(await js('createdPlans[0].conversationId'), destination)
    assert.equal(await js('sent.length'), sentBefore)
    assert.ok(await js('document.body.innerText.includes("已创建定时任务")'))
    await js('pushRun({...doneRun,id:"tech-1",scheduleId:"tech",scheduleConversationId:active,createdAt:Date.now(),updatedAt:Date.now(),prompt:createdPlans[0].plan.prompt,result:"今日机器人简报"})')
    await wait()
    assert.equal(await js('saved.at(-1).meta.id'), destination)
    assert.ok(await js('document.body.innerText.includes("今日机器人简报") && document.body.innerText.includes("已创建定时任务")'))
    await js('electronAPI.automation.list=async()=>[plan];refreshPlans()')
    await wait()
    assert.ok(await js('!' + currentClock))
    assert.ok(await js('!document.querySelector("#recent-list button[aria-current=page] [aria-label=后台任务]")'))
    assert.equal(await js(main + '.value'), '')
    await js('window.electronAPI.automation.change = async () => {throw new Error("无法保存计划")};void 0')
    await js(main + '.focus()')
    await win.webContents.insertText('每周一上午九点半整理本周计划')
    await key('Enter', 13)
    await key('Tab', 9)
    await key('Enter', 13)
    assert.equal(await js(main + '.value'), '每周一上午九点半整理本周计划')
    assert.ok(await js('document.body.innerText.includes("无法保存计划")'))
    assert.equal(await js('sent.length'), sentBefore)

    await js(`window.report = {id:'report', conversationId:'task-report', title:'普通报告', prompt:'请生成普通报告',
      createdAt:Date.now(), updatedAt:Date.now(), status:'running', steps:[], outputFiles:[], attempts:[], result:''}
      pushRun(report)`)
    await wait()
    assert.equal(await js('window.active'), destination)
    assert.ok(await js('document.querySelector("#recent-list").innerText.includes("普通报告")'))
    await js(`window.reportDone = {...report, updatedAt:Date.now(), status:'completed', result:'**报告结论**',
      attempts:[{startedAt:Date.now()-12000,endedAt:Date.now()}]};pushRun(reportDone);pushRun(reportDone)`)
    await wait()
    assert.equal(await js('window.active'), destination)
    const reportRow = '#recent-list button:has([aria-label=后台任务])'
    assert.ok(await js('document.querySelector("#recent-list button:has([aria-label=后台任务]) [title=有新回复未读]") !== null'))
    await assertTaskMark(reportRow, '后台任务')
    const togglePin = async () => {
      await js(`document.querySelector('${reportRow}').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))`)
      await wait()
      await js('Array.from(document.querySelectorAll("[role=menuitem]")).find(b=>b.textContent.includes("置顶")).click()')
      await wait()
    }
    await togglePin()
    assert.ok(await js('!!document.querySelector("#recent-list button:has([aria-label=后台任务]) [title=已置顶]")'))
    await assertTaskMark(reportRow, '后台任务')
    await togglePin()
    await js("document.querySelector('" + reportRow + "').focus()")
    await key('Enter', 13)
    assert.equal(await js('window.active'), 'task-report')
    assert.ok(await js('!' + currentClock))
    await assertTaskMark(currentRow, '后台任务')
    await capture(theme + '-task-marks')
    assert.ok(await js('document.body.innerText.includes("后台任务") && document.body.innerText.includes("用时 12秒")'))
    assert.equal(await js('document.querySelector(".markdown-body strong").textContent'), '报告结论')
    await js(main + '.select()')
    await win.webContents.insertText('详细说明结论')
    await key('Enter', 13)
    assert.equal(await js('sent.at(-1).id'), 'task-report')
    assert.equal(await js('sent.at(-1).history.at(-1).content'), '**报告结论**')
    await js('pushRun({...reportDone,updatedAt:Date.now(),result:"重跑后的结论"})')
    await wait()
    assert.ok(await js('!document.body.innerText.includes("重跑后的结论")'))
    await js('emit("Token",{conversationId:"task-report",token:"详细说明完成"});emit("Done",{conversationId:"task-report"})')
    await wait()
    assert.ok(await js('document.body.innerText.includes("重跑后的结论") && document.body.innerText.includes("详细说明完成")'))
    assert.equal(await js('document.body.innerText.split("后台任务").length'), 2)

    // A chat-originated task can emit events before task.create resolves.
    await js(`electronAPI.task.create = async (prompt, agent, source, conversationId) => {
        if (source !== 'chat' || conversationId !== 'task-report') throw Error('任务来源不匹配')
        window.background = {...report,id:'additional',conversationId,prompt,title:prompt,createdAt:Date.now(),updatedAt:Date.now()}
        pushRun(background)
        return background.id
      }
      void 0`)
    await js(main + '.focus()')
    await win.webContents.insertText('请后台整理资料')
    await key('Enter', 13)
    await wait()
    assert.ok(await js('!!document.querySelector("[aria-label=暂停任务]")'))
    await click('定时任务')
    await js('document.querySelector("[aria-label^=查看活动任务]").click()')
    await wait()
    await js('Array.from(document.querySelectorAll("[aria-label=活动任务] button")).find(b=>b.textContent.includes("请后台整理资料")).click()')
    await wait()
    assert.equal(await js('window.active'), 'task-report')
    await js('electronAPI.task.pause=async id=>{pushRun({...background,updatedAt:Date.now(),status:"paused"});return true};document.querySelector("[aria-label=暂停任务]").click()')
    await wait()
    assert.ok(await js('!!document.querySelector("[aria-label=继续任务]")'))
    await js('electronAPI.task.resume=async id=>{pushRun({...background,updatedAt:Date.now(),status:"running"});return true};document.querySelector("[aria-label=继续任务]").click()')
    await wait()
    assert.ok(await js('!!document.querySelector("[aria-label=停止执行]")'))
    await js('electronAPI.task.cancel=async id=>{pushRun({...background,updatedAt:Date.now(),status:"cancelled"});return true};document.querySelector("[aria-label=停止执行]").click()')
    await wait()
    await js('document.querySelector("dialog[open] footer button:last-child").click()')
    await wait()
    assert.ok(await js('document.body.innerText.includes("任务已取消")'))
    assert.equal(await js('window.active'), 'task-report')
    assert.equal(await js('document.body.innerText.split("后台任务").length'), 2)
    assert.equal(await js('document.querySelectorAll("[data-chat-text]").length'), 3)
    assert.equal(await js('document.querySelector("#recent-list").innerText.includes("请后台整理资料")'), false)
    await js(main + '.focus()')
    await win.webContents.insertText('独立生成文档')
    await click('添加文件或新建后台任务')
    await key('ArrowDown', 40)
    await key('Enter', 13)
    assert.equal(await js('document.activeElement.value'), '独立生成文档')
    await js('window.createRun=electronAPI.task.create;electronAPI.task.create=async()=>{throw Error("暂时无法创建")};void 0')
    await js('document.querySelector("dialog[open] button[type=submit]").click()')
    await wait()
    assert.ok(await js('document.querySelector("dialog [role=alert]").innerText.includes("暂时无法创建")'))
    assert.equal(await js('document.querySelector("#edit-task-goal").value'), '独立生成文档')
    await js('electronAPI.task.create=window.createRun;void 0')
    await key('Escape', 27)
    assert.equal(await js('document.activeElement.getAttribute("aria-label")'), '添加文件或新建后台任务')
    await js(`electronAPI.storage.delete = async id => { window.deleted = id }
      document.querySelector('#recent-list button[aria-current=page]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))`)
    await wait()
    await js('Array.from(document.querySelectorAll("[role=menuitem]")).find(b=>b.textContent.includes("删除")).click()')
    await wait()
    await js('Array.from(document.querySelectorAll("dialog[open] button")).find(b=>b.textContent==="删除").click()')
    await wait()
    assert.equal(await js('window.deleted'), 'task-report')
    await js('pushRun({...reportDone,updatedAt:Date.now(),result:"延迟的更新"})')
    await wait()
    assert.ok(await js('!document.querySelector("#recent-list").innerText.includes("普通报告")'))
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
