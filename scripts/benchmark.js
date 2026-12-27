import { isolatedDB } from './test-db.js'
import { startServer } from '../server/index.js'
import { randomUUID } from 'node:crypto'

// Use an isolated SQL database for this benchmark.
process.env.JWT_SECRET = randomUUID()
process.env.WEBHOOK_SECRET = randomUUID()
process.env.ENABLE_EVAL = 'true'
let app
try {
  app = await startServer({ port: 0, db: await isolatedDB() })
  process.env.BASE_URL = app.url
  await import('./simulate.js')
} finally {
  await app?.close()
}
