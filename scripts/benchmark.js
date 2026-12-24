import { startLocalMongo } from '../server/database.js'
import { startServer } from '../server/index.js'
import { randomUUID } from 'node:crypto'

// A fresh local MongoDB keeps the benchmark away from any real deployment.
const replica = await startLocalMongo(true)
process.env.MONGODB_URI = replica.getUri('benchmark')
process.env.JWT_SECRET = randomUUID()
process.env.WEBHOOK_SECRET = randomUUID()
process.env.ENABLE_EVAL = 'true'
let app
try {
  app = await startServer({ port: 0 })
  process.env.BASE_URL = app.url
  await import('./simulate.js')
} finally {
  await app?.close()
  await replica.stop()
}
