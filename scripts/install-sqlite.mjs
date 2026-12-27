import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

const require = createRequire(import.meta.url)
// better-sqlite3 13 ships Node-API binaries. Verify the actual Electron process,
// including a real transaction, without touching the user's profile.
const probe = spawnSync(require('electron'), ['-e', `
  const db = require('better-sqlite3')(':memory:')
  db.exec('BEGIN; CREATE TABLE probe(id INTEGER); INSERT INTO probe VALUES(1); COMMIT')
  if (db.prepare('SELECT id FROM probe').get().id !== 1) throw Error('SQLite probe failed')
  console.log('SQLite',db.prepare('SELECT sqlite_version()').pluck().get())
  db.close()
  console.log('SQLite verified on Electron', process.versions.electron, 'ABI', process.versions.modules)
`], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', windowsHide: true,
})
if (probe.error) throw probe.error
process.exitCode = probe.status ?? 1
