import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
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
