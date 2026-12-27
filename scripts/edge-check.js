// Smoke test the deployable Worker module with the local D1-compatible adapter.
import { connectSQLite } from '../server/sqlite.js'
import { testSettings } from './test-db.js'
import worker from '../dist/server/index.js'
import { runDemo } from '../client/src/demo.js'
import assert from 'node:assert/strict'
const env = { DB: connectSQLite(':memory:'), ...testSettings() }
const pending = new Set()
const ctx = {
  waitUntil(p) {
    pending.add(p)
    p.finally(() => pending.delete(p))
  }
}
const original = globalThis.fetch
globalThis.fetch = (url, options) => worker.fetch(new Request(url, options), env, ctx)
let stage = 0
try {
  for (const path of ['/', '/docs', '/openapi.json', '/health', '/docs/swagger-ui-bundle.js']) {
    assert.equal((await fetch('https://demo.local' + path)).status, 200)
  }
  await runDemo(
    (change) => {
      if (change.stage) stage = change.stage
    },
    () => {},
    'https://demo.local'
  )
  assert.equal(stage, 5)
  console.log('Bundled dashboard simulation passed all five checks')
} finally {
  globalThis.fetch = original
  await Promise.all(pending)
  env.DB.close()
}
