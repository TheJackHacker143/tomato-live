import { client, webhook } from './client.js'
import { randomInt } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const base = (process.env.BASE_URL || 'http://127.0.0.1:' + (process.env.PORT || 3000)).replace(
  /\/+$/,
  ''
)
const secret = process.env.WEBHOOK_SECRET
assert(secret, 'Supply the target test WEBHOOK_SECRET as an environment variable')
const target = new URL(base)
assert(
  target.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(target.hostname),
  'Use HTTPS outside localhost'
)
let call = 0
async function transport(url, params) {
  // A sleeping free host may take a minute to boot. Only the initial GET gets extra time.
  const initial = new URL(url).pathname === '/health'
  const signal = initial ? AbortSignal.timeout(90000) : params.signal
  const r = await fetch(url, { ...params, signal, redirect: 'error' })
  const path = new URL(url).pathname.replace(/[a-f\d-]{36}/g, ':id')
  console.log(++call, path, r.status)
  if (!r.headers.get('content-type')?.includes('application/json'))
    throw Error('Unexpected response format')
  if (r.status === 403) throw Error('Host denied public API request')
  return r
}
const c = client(base, secret, transport)
const start = Date.now()
const health = await c.send('/health')
assert.equal(health.status, 'ok')
assert.equal(health.evaluation, true)
console.log('Health took', Date.now() - start, 'ms. Storage mode:', health.storage)
// Separate quick repeat runs so a rider from the previous run cannot win a distance tie.
const near = { lat: 22 + randomInt(100000) / 100000, lng: 87 + randomInt(100000) / 100000 }
const {
  riders: [r],
  customers: [customer],
  restaurants: [shop]
} = await c.send('/api/eval/actors', null, {
  riders: 1,
  restaurants: 1,
  customers: 1,
  near,
  rider_capacity: 2
})
const ping = (location = near) => c.ping(r, location)
await ping()
const key = crypto.randomUUID()
const o = await c.place(customer, shop, key)
assert.equal((await c.place(customer, shop, key)).id, o.id)
const status = '/api/orders/' + o.id + '/status'
const unpaid = await c.send(status, shop, { status: 'ACCEPTED' }, { raw: true })
assert.equal(unpaid.code, 409)
const event = webhook(secret, o)
const sendPayment = (body) =>
  c.send('/api/payments/webhook', null, body, { headers: event.headers, raw: true })
assert.equal((await sendPayment(event.body + ' ')).code, 401)
assert.equal((await sendPayment(event.body)).code, 200)
assert.equal((await sendPayment(event.body)).code, 409)
await c.status(o, shop, 'ACCEPTED')
await ping()
await c.status(o, shop, 'READY')
let f
for (let i = 0; i < 6 && !f; i++) {
  await wait(600)
  f = (await c.inbox(r))[0]
}
assert(f, 'Rider received no offer before the deadline')
assert.equal(f.order_id, o.id)
const results = await Promise.all([c.accept(r, f, true), c.accept(r, f, true)])
assert.deepEqual(results.map((a) => a.code).sort(), [200, 409])
await c.status(o, r, 'PICKED_UP')
await ping()
const res = await fetch(base + '/api/orders/' + o.id + '/track', {
  redirect: 'error',
  headers: { Authorization: 'Bearer ' + customer.token },
  signal: AbortSignal.timeout(20000)
})
assert.equal(res.status, 200)
const sse = res.body.pipeThrough(new TextDecoderStream()).getReader()
let buffer = ''
while (!buffer.includes('\n\n')) {
  const { done, value } = await sse.read()
  assert(!done)
  buffer += value
}
const frame = JSON.parse(
  buffer
    .split('\n')
    .find((k) => k.startsWith('data: '))
    .slice(6)
)
assert.equal(frame.status, 'PICKED_UP')
assert.equal(frame.location.lat, near.lat)
assert.equal(frame.location.lng, near.lng)
assert(frame.eta_seconds > 0)
console.log('SSE received. ETA seconds', frame.eta_seconds)
await sse.cancel()
const ans = await c.send('/api/support/ask', customer, {
  order_id: o.id,
  question: 'Why is it late?'
})
assert.equal(ans.status, 'PICKED_UP')
assert.deepEqual(ans.tool_calls.map((tool) => tool.name), ['get_order', 'get_tracking', 'classify_delay'])
await ping(o.delivery_location)
const closer = await c.get(o, customer)
assert(closer.tracking.eta_seconds < frame.eta_seconds, 'ETA should decrease at the destination')
await c.status(o, r, 'DELIVERED')
assert.equal((await c.get(o, customer)).status, 'DELIVERED')
const closed = await c.send('/api/support/ask', customer, {
  order_id: o.id,
  question: 'Where is my order?'
})
assert.equal(closed.status, 'DELIVERED')
assert.equal(closed.tracking.eta_seconds, 0)
const timeline = await c.send('/api/orders/' + o.id + '/timeline', customer)
assert.deepEqual(timeline.events.map((entry) => entry.event), [
  'PLACED', 'PAID', 'ACCEPTED', 'READY', 'ASSIGNED', 'PICKED_UP', 'DELIVERED'
])
console.log('Contract verification passed')
