import { client, webhook } from './client.js'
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
  const r = await fetch(url, { ...params, redirect: 'error' })
  const path = new URL(url).pathname.replace(/[a-f\d-]{36}/g, ':id')
  console.log(++call, path, r.status)
  if (!r.headers.get('content-type')?.includes('application/json'))
    throw Error('Unexpected response format')
  if (r.status === 403) throw Error('Host denied public API request')
  return r
}
const c = client(base, secret, transport)
assert((await c.send('/health')).evaluation)
const {
  riders: [r],
  customers: [customer],
  restaurants: [shop]
} = await c.send('/api/eval/actors', null, {
  riders: 1,
  restaurants: 1,
  customers: 1,
  near: { lat: 22.77, lng: 87.42 },
  rider_capacity: 2
})
const ping = () => c.ping(r, { lat: 22.772, lng: 87.427 })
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
assert.equal(frame.location.lat, 22.772)
console.log('SSE received. ETA seconds', frame.eta_seconds)
await sse.cancel()
const ans = await c.send('/api/support/ask', customer, {
  order_id: o.id,
  question: 'Why is it late?'
})
assert.equal(ans.status, 'PICKED_UP')
await c.status(o, r, 'DELIVERED')
assert.equal((await c.get(o, customer)).status, 'DELIVERED')
console.log('Contract verification passed')
