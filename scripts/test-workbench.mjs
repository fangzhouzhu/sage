import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTsLoader } from './lib/load-typescript.mjs'

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const load = createTsLoader()
const { prepareHistory, historyBudget } = load('src/shared/chatContext.ts')
const { createToolGuard } = load('src/main/runtime/toolGuard.ts')

test('group web support files without hiding other deliverables, edits, or standalone code', () => {
  const { groupWebFiles } = load('src/renderer/src/components/previewResources.ts')
  const names = ['app/index.html','app/style.css','app/game.js','app/README.md','app/report.md','app/other.html',
    'other/game.js','other/README.md','app/edited.js','app/deleted.css','app/icon.svg']
  const files = names.map(filePath => ({ filePath, operation: filePath.includes('edited') ? 'edited'
    : filePath.includes('deleted') ? 'deleted' : 'created' }))
  const { primary, supporting } = groupWebFiles(files)
  assert.deepEqual(Array.from(primary), [files[0], ...files.slice(4)])
  assert.deepEqual(Array.from(supporting), files.slice(1,4))
  assert.equal(groupWebFiles(files.slice(1,4)).supporting.length, 0)
  assert.equal(groupWebFiles([{ ...files[0], reverted:true }, ...files.slice(1,4)]).supporting.length, 0)
})

test('isolated HTML preview reads only intact sibling snapshots by ID and treats script text as data', async () => {
  const { snapshotDocument } = load('src/renderer/src/components/previewResources.ts')
  const entry = { id: 'html', filePath: 'D:\\project\\page\\index.html' }
  const script = { id: 'js', filePath: 'D:\\project\\page\\app.js' }
  const html = '<script defer src="./app.js"></script>'
  const assets = [{ name: 'app.js', tag: 'script' }]
  const calls = []
  const read = async id => {
    calls.push(id)
    return id === 'html' ? { kind: 'html', content: html }
      : { kind: 'text', name: 'app.js', content: 'const data="</script><script>unexpected()"' }
  }
  for (const siblings of [[], [{ ...script, filePath: 'D:\\project\\app.js' }],
    [{ ...script, reverted: true }], [{ ...script, operation: 'deleted' }]]) {
    await assert.rejects(snapshotDocument(html, entry, siblings, assets, read), /缺少同目录资源/)
  }
  await assert.rejects(snapshotDocument(html + 'changed', entry, [script], assets, read), /不一致/)
  assert.ok(calls.every(id => id === 'html'))
  const doc = await snapshotDocument(html, entry, [script], assets, read)
  assert.deepEqual(calls.slice(-2), ['html', 'js'])
  assert.ok(doc.endsWith(html))
  assert.doesNotMatch(doc, /<script>unexpected/)
  const css = { id: 'style', filePath: 'D:\\project\\page\\theme.css' }
  for (const content of ['@import "other.css";', 'html{background:url(../other.png)}']) {
    await assert.rejects(snapshotDocument(html, entry, [css], [{ tag: 'style', name: 'theme.css' }],
      id => id === 'html' ? read(id) : { kind: 'text', name: 'theme.css', content }), /引用其他资源/)
  }
})

test('history is bounded, preserves recent questions, and does not mutate the transcript', () => {
  const history = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', content: '消息' + i, attachments: [i]
  }))
  const result = prepareHistory(history)
  assert.equal(result.recent.length, 6)
  assert.match(result.recent[0].content, /消息12/)
  assert.doesNotMatch(result.notes, /消息13/)
  assert.equal(history[14].content, '消息14')
  assert.equal(result.recent.at(-1).attachments[0], 19)
  history[19].content = '文'.repeat(80000)
  const bounded = prepareHistory(history)
  assert.ok(bounded.characters <= historyBudget)
  assert.equal(bounded.characters, bounded.recent.reduce((sum,m) => sum + m.content.length, 0))
  assert.equal(bounded.recent[0].role, 'user')
  assert.match(bounded.recent.at(-1).content, /截短/)
})

test('repeat guard scopes equivalent arguments and permits configured read retries', () => {
  const guard = createToolGuard()
  guard('write_file', { a: 1, b: 2 })
  guard('write_file', { b: 2, a: 1 })
  assert.throws(() => guard('write_file', { a: 1, b: 2 }), /重复/)
  guard('write_file', { a: 2 })
  createToolGuard()('write_file', { a: 1, b: 2 })
  const readGuard = createToolGuard({ repeatableTools: ['read_file'] })
  for (let i = 0; i < 5; i++) readGuard('read_file', { filePath: 'index.html' })
})

test('explicit skill syntax has precedence over automatic keyword matches and ignores disabled skills', () => {
  const {matchSkillForInput} = load('src/main/skills.ts')
  const skill = {name:'review',enabled:true,priority:1,keywords:['check']}
  const skills = [skill,{...skill,name:'other',priority:99},{...skill,name:'disabled',enabled:false}]
  for(const prefix of ['/', '#', '@']) {
    const hit = matchSkillForInput(prefix+'review check',skills)
    assert.equal(hit.skill.name,'review')
    assert.match(hit.reason,/显式/)
  }
  assert.match(matchSkillForInput('check',skills).reason,/关键词/)
  assert.equal(matchSkillForInput('#disabled',skills),null)
})

test('PDF preview validates size and format before returning an embedded document', t => {
  const {readFilePreview} = load('src/main/runtime/filePreview.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'sage-preview-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file = path.join(dir,'test.PDF')
  fs.writeFileSync(file,'html')
  assert.throws(()=>readFilePreview(file),/格式无效/)
  fs.writeFileSync(file,'%PDF-1.7')
  assert.match(readFilePreview(file).dataUrl,/^data:application\/pdf;base64,/)
  fs.truncateSync(file,8388609)
  assert.throws(()=>readFilePreview(file),/8MB/)
})

test('explicit skill id wins and a deleted or disabled selection never falls back to an automatic match', () => {
  const {matchSkillForInput} = load('src/main/skills.ts')
  const skills = [{id:'qa',name:'QA-REVIEW-42',enabled:true,priority:1,keywords:[]},
    {id:'other',name:'other',enabled:true,priority:99,keywords:['检查']}]
  assert.equal(matchSkillForInput('#other 检查', skills, 'qa').skill.id,'qa')
  skills[0].enabled = false
  assert.throws(()=>matchSkillForInput('检查', skills, 'qa'),/停用/)
  assert.throws(()=>matchSkillForInput('检查', skills, 'missing'),/删除/)
})


test('query-aware history retains early constraints and scales recent turns with budget',()=>{
  const rows=Array.from({length:100},(_,i)=>({role:i%2?'assistant':'user',content:i?'entry '+i:'必须保留目标'}))
  const small=prepareHistory(rows,1600,'目标')
  assert.match(small.notes,/保留目标/)
  assert.ok(small.characters<=1600)
  assert.ok(prepareHistory(rows,8000,'目标').recent.length>small.recent.length)
})
