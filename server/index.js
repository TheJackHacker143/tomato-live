import express from 'express'
import swagger from 'swagger-ui-express'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { connectMySQL } from './database.js'
import { openapi } from './openapi.js'
import api from './app.js'
import { drain } from './dispatch.js'

export async function startServer({
  port = Number(process.env.PORT || 3000),
  db,
  work = true,
  settings = process.env
} = {}) {
  if (!(settings.JWT_SECRET?.length >= 32 && settings.WEBHOOK_SECRET?.length >= 12))
    throw Error('Set the two signing keys first')
  if (!db) {
    if (settings.DB_DRIVER === 'sqlite') {
      const { connectSQLite } = await import('./sqlite.js')
      db = connectSQLite(settings.SQLITE_PATH)
    } else db = await connectMySQL(settings.MYSQL_URL)
  }
  const env = { ...settings, DB: db }
  const app = express()
  app.disable('x-powered-by')
  app.get('/docs/openapi.json', (_, res) => res.json(openapi))
  app.use('/docs', swagger.serve, swagger.setup(openapi))
  app.use(express.static('client/dist'))

  // Preserve authorization headers and the unparsed body for webhook verification.
  app.use(async (req, res) => {
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const headers = new Headers(req.headers)
    headers.set('cf-connecting-ip', req.ip)
    const init = { method: req.method, headers, signal: controller.signal }
    if (!['GET', 'HEAD'].includes(req.method))
      Object.assign(init, { body: Readable.toWeb(req), duplex: 'half' })
    const response = await api.fetch(new Request('http://localhost' + req.originalUrl, init), env)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (!response.body) return res.end()
    const body = Readable.fromWeb(response.body)
    res.on('close', () => body.destroy())
    body.on('error', () => res.destroy()).pipe(res)
  })
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err)
    res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Malformed request' } })
  })
  const server = app.listen(port)
  await once(server, 'listening')
  let timer,
    stopped = false
  // The queue runs independently of HTTP. Never assign a rider inside a status request.
  let current
  async function tick() {
    let n = 0
    try {
      n = await drain(env)
    } catch (e) {
      console.error('Queue error', e.code || e.name)
    }
    if (!stopped)
      timer = setTimeout(
        () => {
          current = tick()
        },
        n === 12 ? 0 : 120
      )
  }
  if (work) current = tick()
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    env,
    async close() {
      stopped = true
      clearTimeout(timer)
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await Promise.all([current, closed])
      await db.close()
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await startServer()
  console.log('Tomato Live', app.url, app.env.DB.kind)
  process.once('SIGTERM', () => app.close())
  process.once('SIGINT', () => app.close())
}
