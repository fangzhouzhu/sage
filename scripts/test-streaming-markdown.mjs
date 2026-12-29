import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Add --show for a paced visual replay. No Sage main process, preload, model or database.
const show = process.argv.includes('--show')
if (process.versions.electron) {
  const { app, BrowserWindow } = await import('electron')
  const dir = process.argv[2]
  app.setPath('userData', path.join(dir, 'profile'))
  app.whenReady().then(async () => {
    const win = new BrowserWindow({
      width: 1000, height: 600, useContentSize: true, show,
      webPreferences: { sandbox: true, backgroundThrottling: false },
    })
    win.webContents.on('console-message', ({ level, message }) => {
      if (message === 'Tab into table' || message === 'Tab into sources') {
        win.webContents.focus()
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
      }
      if (message.startsWith('Stream timing')) console.log(message)
      if (level === 'error') console.error(message)
    })
    try {
      const { createTsLoader } = await import('./lib/load-typescript.mjs')
      const { previewLink } = createTsLoader({
        './reportImageRequest': { requestReportImage: async url => {
          if (url !== 'https://example.test/') throw new Error('blocked')
          return new Response('<title>Test &amp; demo</title><h1>Preview</h1>', { headers: { 'content-type': 'text/html' } })
        } },
      })('src/main/runtime/linkPreview.ts')
      const preview = await previewLink('https://example.test/')
      if (preview?.title !== 'Test & demo' || !preview.image.startsWith('data:image/jpeg;')) throw new Error('static page thumbnail')
      await win.loadFile(path.join(dir, 'index.html'))
      const error = await win.webContents.executeJavaScript(`window.runTests(${show}, ${JSON.stringify(preview)}).catch(error => error.stack)`)
      if (error) throw new Error(error)
      console.log('Streaming Markdown UI passed')
      app.exit(0)
    } catch (error) {
      console.error(error)
      app.exit(1)
    }
  })
} else {
  const { build } = await import('vite')
  const { default: electron } = await import('electron')
  const dir = mkdtempSync(path.join(tmpdir(), 'sage-markdown-'))
  try {
    await build({
      define: { 'process.env.NODE_ENV': JSON.stringify('production') }, configFile: false, publicDir: false, logLevel: 'error',
      build: {
        outDir: dir, minify: false,
        lib: { entry: 'scripts/fixtures/streaming-markdown.jsx', formats: ['iife'], name: 'Fixture', fileName: () => 'fixture.js' },
      },
    })
    writeFileSync(path.join(dir, 'index.html'), `<!doctype html><meta charset="utf-8">
      <link rel="stylesheet" href="style.css"><div id="root" style="display:flex"></div>
      <script src="fixture.js"></script>`)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electron, [fileURLToPath(import.meta.url), dir, ...(show ? ['--show'] : [])], {
      env, windowsHide: true, stdio: 'inherit', timeout: 60000,
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

