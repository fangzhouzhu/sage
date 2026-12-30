import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import PDFDocument from 'pdfkit'
import fs from 'node:fs'
import os from 'node:os'
import { createTsLoader } from './lib/load-typescript.mjs'

const load = createTsLoader({ './skills': { matchSkillForInput: () => null }, './workspaces': { assertWorkspaceAccess: file => file } })
const { planChatDelivery } = load('src/main/runtime/chatDelivery.ts')
const { resolveRouteDecision } = load('src/main/routing.ts')

test('background language is ordinary chat and only explicit deliverables get checks', () => {
  for (const prompt of ['请后台整理资料', 'Run this in the background', '整理成 Markdown', '如何生成 PDF 文件？',
    '不要联网，整理以上报告', '请创建文件夹', '你好']) assert.equal(planChatDelivery(prompt, true), undefined, prompt)
  for (const prompt of ['请调研三个产品并对比价格', '生成 PDF 文件', '保存为 Markdown 文件']) {
    assert.ok(resolveRouteDecision(prompt).useTools, prompt)
    assert.equal(resolveRouteDecision(prompt, { useRag: true }).useTools, false)
    assert.ok(planChatDelivery(prompt, true))
    assert.equal(planChatDelivery(prompt, false), undefined)
  }
})

test('file acceptance requires a matching tool receipt and valid bytes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-delivery-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'data.json')
  const plan = planChatDelivery('请生成 JSON 文件', true)
  const finish = () => plan.finish('已保存到 ' + file, assert.fail)
  fs.writeFileSync(file, '{}')
  await plan.receipt('web_search', '文件写入成功：' + file)
  assert.match(await finish(), /文件验收未通过/)
  await plan.receipt('write_file', '文件写入成功：' + file)
  assert.equal(await finish(), '已保存到 ' + file)
  fs.writeFileSync(file, '{')
  assert.match(await finish(), /文件验收未通过/)
})

test('PDF delivery checks citations inside the file input and keeps chat focused on verified output', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-report-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'report.pdf')
  const { planChatDelivery } = createTsLoader({
    electron: { app: { getPath: () => dir } },
    './workspaces': { assertWorkspaceAccess: file => file },
  })('src/main/runtime/chatDelivery.ts')
  const plan = planChatDelivery('调研两家公司，整理成一份结构清晰的 PDF 报告，保存到桌面。', true)
  assert.ok(plan.pdfOnly)
  assert.equal(planChatDelivery('生成 PDF，并在对话里完整列出全文', true).pdfOnly, false)
  const content = '## Analysis\n[One](https://one.example/) [Two](https://two.example/)'
  const data = await new Promise((resolve, reject) => {
    const document = new PDFDocument()
    const chunks = []
    document.on('data', chunk => chunks.push(chunk))
    document.on('end', () => resolve(Buffer.concat(chunks)))
    document.on('error', reject)
    document.text(content).addPage().text('Details').end()
  })
  fs.writeFileSync(file, data)
  for (const url of ['https://one.example/', 'https://two.example/']) {
    await plan.receipt('fetch_url', '网页标题：产品详情\n链接：' + url + '\n正文：' + '产品公开参数'.repeat(15))
  }
  const receipt = 'PDF 已生成：' + file
  const brief = '这份报告对比了两家公司的新产品。'
  assert.match(await plan.finish('已生成。', assert.fail), /文件验收未通过/)
  await plan.receipt('generate_pdf', receipt, { title: '新品对比', content })
  assert.equal(await plan.finish(brief, assert.fail), '**2 页 PDF 报告已保存到桌面。**\n\n' + brief + '\n\n本次查阅了 one.example、two.example 的 2 篇原文。')
  const acknowledgement = await plan.finish('已完成联网调研并生成中文 PDF 报告，涵盖两款产品。仍有一项指标待核实。', assert.fail)
  assert.match(acknowledgement, /涵盖两款产品。仍有一项指标待核实/)
  assert.doesNotMatch(acknowledgement, /并生成/)
  const summary = await plan.finish('已生成中文 PDF 简报，比较了三项关键指标。', assert.fail)
  assert.match(summary, /桌面。\*\*\n\n比较了三项关键指标。/)
  const verbose = await plan.finish('已生成 99 页 PDF。\n' + '1. 逐条详情\n'.repeat(40), assert.fail)
  assert.match(verbose, /2 页 PDF.*桌面[\s\S]*新品对比/)
  assert.doesNotMatch(verbose, /99 页|逐条详情|https:/)
  const lead = '两款产品适合不同团队，主要差异在于协作方式。'
  await plan.receipt('generate_pdf', receipt, { title: '新品对比', content: '## 新品对比\n\n**' + lead + '**\n\n' + content })
  assert.ok((await plan.finish('已保存到 C:/reports/products.pdf', assert.fail)).includes(lead))
  await plan.receipt('generate_pdf', receipt, { title: '新品对比', content: lead + '\nhttps://unverified.example/' })
  assert.ok(!(await plan.finish('', assert.fail)).includes(lead))
  assert.match(await plan.finish(content, assert.fail), /报告来源尚未通过核对/)
  fs.writeFileSync(file, 'invalid')
  assert.match(await plan.finish(brief, assert.fail), /^文件验收未通过/)
})

test('strict replies are repaired once and cancellation wins', async () => {
  const plan = planChatDelivery('只返回 JSON 数组', false)
  assert.equal(await plan.finish('{}', async () => '[1]'), '[1]')
  let calls = 0
  assert.match(await plan.finish('{}', async () => { calls++; return '{}' }), /尚未通过核对/)
  assert.equal(calls, 1)
  assert.match(await plan.finish('草稿', async () => { throw new Error('timeout') }), /自动修正失败[\s\S]*草稿/)
  const stop = new AbortController()
  await assert.rejects(plan.finish('invalid', async () => { stop.abort(); return '[]' }, stop.signal), /abort/i)
})

test('search snippets cannot satisfy evidence checks, and citations must match fetched links', async () => {
  const plan = planChatDelivery('调研两家厂商并生成对比报告', true)
  const page = url => '网页标题：产品详情\n链接：' + url + '\n正文：' + '产品公开参数'.repeat(15)
  await plan.receipt('web_search', page('https://example.org/'))
  assert.equal(plan.sources.length, 0)
  assert.match(await plan.finish('据称已经查证', assert.fail), /尚未通过核对/)
  for (const url of ['https://one.example/', 'https://two.example/']) await plan.receipt('fetch_url', page(url))
  const answer = '对比结果 [甲](https://one.example/) [乙](https://two.example/)'
  assert.equal(await plan.finish('https://invented.example/', async () => answer), answer)
})
