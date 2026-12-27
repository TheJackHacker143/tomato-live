import {
  check,
  identifier,
  json,
  Problem,
  rawBody,
  parse,
  delay,
  limit,
  sql
} from './validation.js'
import { authenticate, role, self } from './auth.js'
import { ping, seed } from './actors.js'
import { createOrder, payment, readOrder, transition, visible } from './orders.js'
import { accept, drain, inbox } from './dispatch.js'
import { snapshot } from './tracking.js'
import { ask, ops } from './support.js'
import { timeline, riderRoute } from './routes.js'
import { dispatchMetrics } from './ops.js'
import { verifyPayment, signDemo } from './payments.js'
import { stream } from './live.js'
import { openapi } from './openapi.js'

// On the edge use post-response execution. Node uses a separate tick loop.
function wake(env, ctx, ms = 1) {
  if (!ctx?.waitUntil) return
  ctx.waitUntil(
    delay(ms)
      .then(() => drain(env))
      .catch((e) => console.error('Queue retry needed', e.message))
  )
}
function method(req, verb) {
  check(req.method === verb, 405, 'WRONG_METHOD', 'Use ' + verb)
}
async function route(req, env, ctx) {
  const path = new URL(req.url).pathname.replace(/\/+$/, '') || '/'
  const db = env.DB
  if (req.method === 'POST')
    check(
      !req.headers.get('content-encoding') || req.headers.get('content-encoding') === 'identity',
      415,
      'UNSUPPORTED_MEDIA',
      'Expected plain JSON'
    )
  if (path === '/openapi.json' || path === '/docs/openapi.json') {
    method(req, 'GET')
    return json(openapi)
  }
  check(
    db && env.JWT_SECRET?.length >= 32 && env.WEBHOOK_SECRET?.length >= 12,
    503,
    'CONFIG',
    'Missing server configuration'
  )
  if (path === '/health') {
    method(req, 'GET')
    await sql(db, 'SELECT order_id FROM jobs LIMIT 1').first()
    wake(env, ctx)
    return json({
      status: 'ok',
      evaluation: env.ENABLE_EVAL === 'true',
      storage: db.kind || 'd1',
      transport: 'sse'
    })
  }
  if (path === '/api/eval/actors' || path === '/api/demo') {
    method(req, 'POST')
    check(env.ENABLE_EVAL === 'true', 404, 'NOT_FOUND', 'Route not enabled')
    const demo = path === '/api/demo'
    await limit(db, 'seed:' + (req.headers.get('cf-connecting-ip') || 'local'), 120)
    const b = demo
      ? { riders: 1, restaurants: 1, customers: 1, near: { lat: 20.2961, lng: 85.8245 } }
      : parse(await rawBody(req))
    return json(await seed(env, b, demo))
  }
  if (path === '/api/payments/webhook') {
    method(req, 'POST')
    const raw = await rawBody(req)
    await verifyPayment(req, env.WEBHOOK_SECRET, raw)
    return json(await payment(db, parse(raw)))
  }
  check(path.startsWith('/api/'), 404, 'NOT_FOUND', 'Route not found')
  const user = await authenticate(req, env.JWT_SECRET)
  const body = async () => parse(await rawBody(req))
  // Isolated one-click demo only. The evaluator's orders cannot use this mock provider.
  if (path === '/api/demo/pay' && env.ENABLE_EVAL === 'true') {
    method(req, 'POST')
    role(user, 'customer')
    const actor = await sql(db, 'SELECT realm FROM actors WHERE id=?', user.sub).first()
    check(actor && actor.realm !== 'eval', 403, 'FORBIDDEN', 'Demo actors only')
    const order = await readOrder(db, identifier((await body()).order_id), user)
    const mock = await signDemo(req.url, env.WEBHOOK_SECRET, order)
    return route(mock, env, ctx)
  }
  if (path === '/api/orders') {
    method(req, 'POST')
    const result = await createOrder(db, user, req.headers.get('idempotency-key'), await body())
    return json(result.data, result.status)
  }
  const orderPath = path.match(/^\/api\/orders\/([^/]+)(?:\/(status|track|timeline))?$/)
  if (orderPath) {
    const id = identifier(orderPath[1])
    if (orderPath[2] === 'status') {
      method(req, 'POST')
      const data = await transition(db, user, id, await body())
      if (['READY', 'CANCELLED', 'DELIVERED'].includes(data.status)) wake(env, ctx)
      return json(data)
    }
    method(req, 'GET')
    if (orderPath[2] === 'track') role(user, 'customer', 'admin')
    const order = await readOrder(db, id, user)
    if (orderPath[2] === 'timeline') return json(await timeline(db, id))
    if (order.status === 'READY' && !order.rider_id) wake(env, ctx)
    if (orderPath[2] === 'track') return stream(db, order, user, req.signal, user.exp * 1000)
    return json({ ...visible(order), tracking: snapshot(order) })
  }
  const riderPath = path.match(
    /^\/api\/riders\/([^/]+)\/(location|offers|route)(?:\/([^/]+)\/accept)?$/
  )
  if (riderPath) {
    const id = identifier(riderPath[1])
    self(user, id)
    if (riderPath[2] === 'route' && !riderPath[3]) {
      method(req, 'GET')
      return json(await riderRoute(db, id))
    }
    if (riderPath[2] === 'location' && !riderPath[3]) {
      method(req, 'POST')
      const data = await ping(db, id, await body())
      wake(env, ctx)
      return json(data)
    }
    if (riderPath[2] === 'offers' && riderPath[3]) {
      method(req, 'POST')
      return json(await accept(db, id, identifier(riderPath[3])))
    }
    if (riderPath[2] === 'offers') {
      method(req, 'GET')
      const { offers, expiresAt } = await inbox(db, id)
      wake(env, ctx)
      const left = expiresAt - Date.now()
      if (left > 0 && left < 27000) wake(env, ctx, left + 10)
      return json({ offers })
    }
  }
  if (path === '/api/support/ask') {
    method(req, 'POST')
    role(user, 'customer', 'admin')
    await limit(db, 'support:' + user.sub, 30)
    return json(await ask(db, user, await body()))
  }
  if (path === '/api/ops/dispatch') {
    method(req, 'GET')
    role(user, 'admin')
    return json(await dispatchMetrics(db))
  }
  if (path === '/api/ops/delays') {
    method(req, 'GET')
    role(user, 'admin')
    return json(await ops(db))
  }
  check(false, 404, 'NOT_FOUND', 'Route not found')
}
export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx)
    } catch (e) {
      if (e instanceof Problem)
        return json({ error: { code: e.code, message: e.message } }, e.status)
      console.error(e.name, e.code || 'API_ERROR')
      return json({ error: { code: 'INTERNAL', message: 'Unexpected server error' } }, 500)
    }
  },
  async scheduled(_timer, env, ctx) {
    ctx.waitUntil(drain(env))
  }
}
