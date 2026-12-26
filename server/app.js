import express from 'express'
import swagger from 'swagger-ui-express'
import { openapi } from './openapi.js'
import { check, validate, handleError } from './validation.js'
import { loginRequired, ownRider, allow, rateLimit } from './auth.js'
import { createActors, updateLocation } from './actors.js'
import { publicOrder, readOrder, placeOrder, changeStatus } from './orders.js'
import { processPayment, payDemoOrder } from './payments.js'
import { acceptOffer, inbox } from './dispatch.js'
import { snapshot, riderRoute } from './tracking.js'
import { streamOrder } from './live.js'
import { ask } from './support.js'
import { audit, delays } from './ops.js'

export function createApp(db) {
  const app = express()
  const evaluation = process.env.ENABLE_EVAL === 'true'
  app.disable('x-powered-by')
  app.get(['/openapi.json', '/docs/openapi.json'], (req, res) => res.json(openapi))
  app.use('/docs', swagger.serve, swagger.setup(openapi))
  app.get('/health', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    await db.client.db().command({ ping: 1 })
    const storage = process.env.MONGODB_URI ? 'external' : 'local'
    res.json({ status: 'ok', evaluation, storage })
  })

  // Signature ko original bytes chahiye. Isliye webhook express.json() se pehle hai.
  const raw = express.raw({ type: () => true, limit: '32kb', inflate: false })
  app.post('/api/payments/webhook', raw, async (req, res) => {
    res.json(await processPayment(db, req.body, req.get('X-Signature')))
  })

  app.use('/api', express.json({ limit: '32kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    req.body ??= {}
    validate(!Array.isArray(req.body) && typeof req.body === 'object', 'Expected a JSON object')
    next()
  })

  async function evalOnly(req, res, next) {
    check(evaluation, 404, 'DISABLED', 'Evaluation is disabled')
    await rateLimit(db, 'seed:' + req.ip, 120)
    next()
  }
  app.post('/api/eval/actors', evalOnly, async (req, res) => {
    res.json(await createActors(db, req.body))
  })
  app.post('/api/demo', evalOnly, async (req, res) => {
    const input = {
      riders: 1,
      restaurants: 1,
      customers: 1,
      rider_capacity: 2,
      near: { lat: 20.2961, lng: 85.8245 }
    }
    res.json(await createActors(db, input, true))
  })

  // All routes below this line require a valid JWT.
  app.use('/api', loginRequired)
  app.post('/api/demo/pay', async (req, res) => {
    check(evaluation, 404, 'DISABLED', 'Evaluation is disabled')
    res.json(await payDemoOrder(db, req.user, req.body.order_id))
  })
  app.post('/api/orders', async (req, res) => {
    const result = await placeOrder(db, req.user, req.get('Idempotency-Key'), req.body)
    res.status(result.status).json(result.order)
  })
  app.post('/api/orders/:id/status', async (req, res) => {
    res.json(await changeStatus(db, req.user, req.params.id, req.body.status))
  })
  app.get('/api/orders/:id', async (req, res) => {
    const order = await readOrder(db, req.params.id, req.user)
    res.json({ ...publicOrder(order), tracking: await snapshot(db, order) })
  })
  app.get('/api/orders/:id/timeline', async (req, res) => {
    const order = await readOrder(db, req.params.id, req.user)
    const events = order.history.map((entry, index) => ({ ...entry, version: index + 1 }))
    res.json({ order_id: order._id, events })
  })
  app.get('/api/orders/:id/track', (req, res) => streamOrder(db, req, res))

  app.post('/api/riders/:id/location', ownRider, async (req, res) => {
    res.json(await updateLocation(db, req.params.id, req.body))
  })
  app.get('/api/riders/:id/offers', ownRider, async (req, res) => {
    res.json(await inbox(db, req.params.id))
  })
  app.get('/api/riders/:id/route', ownRider, async (req, res) => {
    res.json(await riderRoute(db, req.params.id))
  })
  app.post('/api/riders/:id/offers/:offerId/accept', ownRider, async (req, res) => {
    res.json(await acceptOffer(db, req.params.id, req.params.offerId))
  })

  app.post('/api/support/ask', async (req, res) => {
    await rateLimit(db, 'support:' + req.user.sub, 30)
    res.json(await ask(db, req.user, req.body))
  })
  app.get('/api/ops/delays', async (req, res) => {
    allow(req.user, 'admin')
    res.json(await delays(db))
  })
  app.get('/api/ops/dispatch', async (req, res) => {
    allow(req.user, 'admin')
    res.json(await audit(db))
  })

  app.use(express.static('client/dist'))
  app.use((req, res) =>
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown path' } })
  )
  app.use(handleError)
  return app
}
