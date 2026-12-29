import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { createTsLoader } from './lib/load-typescript.mjs'

const times = {}
const mark = key => { times[key] ??= performance.now() }
const load = createTsLoader({}, {
  async fetch(...args) {
    mark('fetch')
    const response = await fetch(...args)
    mark('headers')
    return response
  },
  TextDecoder: class extends TextDecoder {
    decode(input, options) {
      if (input?.length) mark('firstBytes')
      return super.decode(input, options)
    }
  },
})
const { createAssistantTextStream } = load('src/shared/assistantText.ts')
const { streamOpenAICompatibleChat } = load('src/main/openaiCompatible.ts')
const chunk = '中文分片'
for (const size of [2000, 8000, 16000]) {
  const samples = []
  for (let i = 0; i < 5; i++) {
    let received = ''
    const stream = createAssistantTextStream(token => { received += token })
    const start = performance.now()
    for (let n = 0; n < size; n++) stream.append(chunk)
    const result = stream.finish()
    samples.push(performance.now() - start)
    assert.equal(result, chunk.repeat(size))
    assert.equal(received, result)
  }
  console.log(size, 'chunks, median filter ms', samples.sort((a, b) => a - b)[2].toFixed(2))
}

// Local clock on both sides. Injected waits stand in for a provider, never contact a real model.
const frame = delta => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'
const server = createServer(async (req, res) => {
  mark('request')
  req.resume()
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.flushHeaders()
  await wait(80)
  mark('reasoning')
  res.write(frame({ reasoning_content: 'hidden' }))
  await wait(40)
  mark('write')
  const bytes = Buffer.from(frame({ content: '你好' }))
  const split = bytes.indexOf('好') + 1
  res.write(bytes.subarray(0, split))
  res.write(bytes.subarray(split))
  for (let i = 0; i < 10; i++) {
    await wait(10)
    res.write(frame({ content: chunk }))
  }
  mark('end')
  res.end('data: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  let received = ''
  mark('start')
  const answer = await streamOpenAICompatibleChat({
    settings: { baseUrl: 'http://127.0.0.1:' + server.address().port, apiKey: 'test' },
    model: 'fixture', messages: [{ role: 'user', content: 'test' }],
    onToken(token) { mark('visible'); received += token },
  })
  mark('done')
  assert.equal(answer, '你好' + chunk.repeat(10))
  assert.equal(received, answer)
  assert.ok(times.visible < times.end)
  console.log('loopback milestones ms from start', Object.fromEntries(
    Object.entries(times).map(([key, time]) => [key, +(time - times.start).toFixed(2)])))
} finally {
  server.close()
  server.closeAllConnections()
}
