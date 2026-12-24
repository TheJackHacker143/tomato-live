import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { connect, startLocalMongo } from './database.js'
import { createApp } from './app.js'
import { attachSockets } from './live.js'
import { startWorker } from './dispatch.js'

export async function startServer({ port = Number(process.env.PORT ?? 3000), worker = true } = {}) {
  if (
    !process.env.JWT_SECRET ||
    process.env.JWT_SECRET.length < 32 ||
    !process.env.WEBHOOK_SECRET
  ) {
    throw Error(
      'Set JWT_SECRET (32+ characters) and WEBHOOK_SECRET. For local use run npm run setup.'
    )
  }
  const radius = Number(process.env.DISPATCH_RADIUS_KM || 5)
  if (!(radius > 0 && radius <= 100)) throw Error('Set a dispatch radius between 0 and 100 km')

  const uri = process.env.MONGODB_URI
  if (!uri && process.env.NODE_ENV === 'production')
    throw Error('MONGODB_URI required in production')
  const local = uri ? null : await startLocalMongo()
  let db
  try {
    db = await connect(uri || local.getUri('tomato'))
    const server = createServer(createApp(db))
    const io = attachSockets(server, db)
    server.listen(port, '0.0.0.0')
    await once(server, 'listening')
    const stopWorker = worker ? startWorker(db, radius) : null
    const address = server.address()
    console.log('Tomato Live on port ' + address.port)

    async function close() {
      await stopWorker?.()
      server.closeAllConnections()
      await io.close()
      await db.client.close()
      await local?.stop({ doCleanup: false })
    }
    return { db, close, url: 'http://127.0.0.1:' + address.port }
  } catch (error) {
    await db?.client.close()
    await local?.stop({ doCleanup: false })
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await startServer()
  process.once('SIGINT', app.close)
  process.once('SIGTERM', app.close)
}
