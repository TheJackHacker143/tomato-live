import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { startLocalMongo } from '../server/database.js'
import { startServer } from '../server/index.js'
import { dispatchOnce } from '../server/dispatch.js'
import { issueToken } from '../server/auth.js'
import { client, webhook } from '../scripts/client.js'
import { runDemo } from '../client/src/demo.js'

// Tests run against real Express routes and a disposable MongoDB replica set.
// We pause automatic dispatch so a test can decide exactly when workers compete.
let replica, app, db, api, admin
const secret = randomUUID()
const near = { lat: 20.2961, lng: 85.8245 }

before(async () => {
  replica = await startLocalMongo(true)
  process.env.MONGODB_URI = replica.getUri('tests')
  process.env.ENABLE_EVAL = 'true'
  process.env.JWT_SECRET = randomUUID()
  process.env.WEBHOOK_SECRET = secret
  app = await startServer({ port: 0, worker: false })
  db = app.db
  api = client(app.url, secret)
  admin = { token: issueToken('ops', 'admin') }
})

beforeEach(async () => {
  for (const name of ['orders', 'payments', 'riders', 'actors', 'limits']) {
    await db[name].deleteMany({})
  }
})

after(async () => {
  await app?.close()
  await replica?.stop()
})

async function ready(customer, shop, input) {
  const order = await api.place(customer, shop, randomUUID(), input)
  await api.pay(order)
  await api.status(order, shop, 'ACCEPTED')
  await api.status(order, shop, 'READY')
  return order
}

async function expectError(status, path, actor, body, headers) {
  const response = await api.send(path, actor, body, { raw: true, headers })
  assert.equal(response.code, status)
  assert.ok(response.value.error.code)
  assert.ok(response.value.error.message)
}

test('Swagger, health, auth, validation and order ownership', async () => {
  const spec = await api.send('/docs/openapi.json')
  assert.ok(spec.paths['/api/orders/{id}/track'])
  assert.equal((await fetch(app.url + '/docs')).status, 200)
  assert.equal((await api.send('/health')).status, 'ok')
  const {
    customers: [me, other],
    restaurants: [shop],
    riders: [rider]
  } = await api.seed(1, 1, 2)
  await expectError(401, '/api/orders', null, {})
  await expectError(400, '/api/orders', me, { restaurant_id: shop.id, total: 50 })
  await expectError(403, '/api/orders', rider, {})
  await expectError(403, '/api/ops/dispatch', other)
  await expectError(400, '/api/riders/' + rider.id + '/location', rider, { lat: -95, lng: 10 })
  const order = await api.place(me, shop)
  const path = '/api/orders/' + order.id
  await expectError(403, path, other)
  await expectError(403, path + '/track', other)
  await expectError(403, path + '/status', me, { status: 'ACCEPTED' })
  await expectError(409, path + '/status', shop, { status: 'READY' })
  await expectError(403, '/api/demo/pay', me, { order_id: order.id })
  await api.status(order, me, 'CANCELLED')
  await expectError(409, path + '/status', shop, { status: 'ACCEPTED' })
})

test('Eight concurrent retries create one order. Changing its body conflicts', async () => {
  const {
    customers: [me],
    restaurants: [shop]
  } = await api.seed(0, 1, 1)
  const attempts = Array.from({ length: 8 }, () => api.place(me, shop, 'same'))
  const results = await Promise.all(attempts)
  assert.equal(new Set(results.map((row) => row.id)).size, 1)
  assert.equal(await db.orders.countDocuments(), 1)
  await expectError(
    409,
    '/api/orders',
    me,
    { restaurant_id: shop.id, total: 50 },
    { 'Idempotency-Key': 'same' }
  )
})

test('Verify raw bytes, amount, clock and event uniqueness before acceptance', async () => {
  const {
    customers: [me],
    restaurants: [shop]
  } = await api.seed(0, 1, 1)
  const order = await api.place(me, shop)
  const path = '/api/payments/webhook'
  const good = webhook(secret, order)
  const stale = webhook(secret, order, randomUUID(), Math.floor(Date.now() / 1000) - 360)
  const wrong = webhook(secret, { ...order, total: 1 })
  await expectError(409, '/api/orders/' + order.id + '/status', shop, { status: 'ACCEPTED' })
  await expectError(401, path, null, good.body + ' ', good.headers)
  await expectError(401, path, null, stale.body, stale.headers)
  await expectError(409, path, null, wrong.body, wrong.headers)
  assert.equal(await db.payments.countDocuments(), 0)
  const pay = () => api.send(path, null, good.body, { headers: good.headers, raw: true })
  const results = await Promise.all([pay(), pay(), pay()])
  assert.deepEqual(results.map((item) => item.code).sort(), [200, 409, 409])
  const another = webhook(secret, order)
  await expectError(409, path, null, another.body, another.headers)
  await api.status(order, shop, 'ACCEPTED')
  assert.equal(await db.payments.countDocuments(), 1)
})

test('Parallel workers respect slots. Four accepts yield only one winner', async () => {
  const {
    customers: [me],
    restaurants: [shop],
    riders: [rider]
  } = await api.seed(1, 1, 1, 1)
  await Promise.all([ready(me, shop), ready(me, shop), ready(me, shop), ready(me, shop)])
  assert.equal((await api.inbox(rider)).length, 0)
  await Promise.all([dispatchOnce(db), dispatchOnce(db), dispatchOnce(db)])
  const offers = await api.inbox(rider)
  assert.equal(offers.length, 1)
  assert.equal((await api.send('/api/ops/dispatch', admin)).surge_offers, 1)
  const race = Array.from({ length: 4 }, () => api.accept(rider, offers[0], true))
  const results = await Promise.all(race)
  assert.deepEqual(results.map((item) => item.code).sort(), [200, 409, 409, 409])
  const stats = await api.send('/api/ops/dispatch', admin)
  assert.deepEqual(stats.violations, { over_capacity: 0, double_assigned: 0, missing_jobs: 0 })
  assert.equal(stats.queued, 3)
  assert.equal(await db.orders.countDocuments({ rider_id: rider.id }), 1)
  await api.status({ id: offers[0].order_id }, me, 'CANCELLED')
  assert.deepEqual((await db.riders.findOne({ _id: rider.id })).slots, [])
})

test('Nearest fresh rider wins. Expiry blocks a late accept and releases the slot', async () => {
  const {
    customers: [me],
    restaurants: [shop],
    riders: [far, close, offline, outside]
  } = await api.seed(4, 1, 1)
  await api.ping(far, { ...near, lat: near.lat + 0.015 })
  await api.ping(close, { ...near, lat: near.lat + 0.001 })
  await api.ping(outside, { lat: 10, lng: 50 })
  await db.riders.updateOne({ _id: offline.id }, { $set: { seenAt: new Date(Date.now() - 60000) } })
  const order = await ready(me, shop)
  await dispatchOnce(db)
  const [first] = await api.inbox(close)
  assert.equal(first.order_id, order.id)
  assert.equal((await api.accept(far, first, true)).code, 409)
  const doc = await db.orders.findOne({ _id: order.id })
  assert.ok(doc.offer.expires - Date.now() > 28000 && doc.offer.expires - Date.now() <= 30000)
  // Advance this one stored deadline to test a late click without sleeping 30 seconds.
  const expired = new Date(Date.now() - 1)
  await db.orders.updateOne(
    { _id: order.id },
    { $set: { 'offer.expires': expired, nextAttempt: expired } }
  )
  assert.equal((await api.accept(close, first, true)).code, 409)
  await dispatchOnce(db)
  const [second] = await api.inbox(far)
  assert.notEqual(second.offer_id, first.offer_id)
  await api.accept(far, second)
  assert.equal((await api.accept(close, first, true)).code, 409)
  assert.deepEqual((await db.riders.findOne({ _id: close.id })).slots, [])
  assert.equal((await api.get(order, me)).rider_id, far.id)
  assert.deepEqual(await api.inbox(outside), [])
})

test('A cancelled pending offer cannot be accepted or keep a slot', async () => {
  const {
    customers: [me],
    restaurants: [shop],
    riders: [rider]
  } = await api.seed(1, 1, 1)
  const order = await ready(me, shop)
  await dispatchOnce(db)
  const [offer] = await api.inbox(rider)
  await api.status(order, me, 'CANCELLED')
  assert.equal((await api.accept(rider, offer, true)).code, 409)
  assert.deepEqual((await db.riders.findOne({ _id: rider.id })).slots, [])
  assert.equal((await api.send('/api/ops/dispatch', admin)).queued, 0)
})

test('An out-of-range rider gets no offer until a new ping brings them back', async () => {
  const { customers: [me], restaurants: [shop], riders: [rider] } = await api.seed(1, 1, 1)
  await api.ping(rider, { ...near, lat: near.lat + 0.1 })
  const order = await ready(me, shop)
  await Promise.all([dispatchOnce(db), dispatchOnce(db)])
  assert.deepEqual(await api.inbox(rider), [])
  const retry = await db.orders.findOne({ _id: order.id })
  assert.ok(retry.nextAttempt instanceof Date)
  assert.equal(retry.rider_id, null)
  await api.ping(rider, near)
  await db.orders.updateOne({ _id: order.id }, { $set: { nextAttempt: new Date(0) } })
  await dispatchOnce(db)
  const [offer] = await api.inbox(rider)
  assert.equal(offer.order_id, order.id)
  assert.deepEqual((await db.riders.findOne({ _id: rider.id })).slots, [order.id])
})

test('A rider going offline after an offer cannot take it or consume a second slot', async () => {
  const { customers: [me], restaurants: [shop], riders: [rider] } = await api.seed(1, 1, 1, 1)
  const order = await ready(me, shop)
  await dispatchOnce(db)
  const [offer] = await api.inbox(rider)
  await db.riders.updateOne({ _id: rider.id }, { $set: { seenAt: new Date(Date.now() - 61000) } })
  assert.deepEqual(await api.inbox(rider), [])
  assert.equal((await api.accept(rider, offer, true)).code, 409)
  await api.ping(rider, near)
  assert.equal((await api.accept(rider, offer)).rider_id, rider.id)
  assert.deepEqual((await db.riders.findOne({ _id: rider.id })).slots, [order.id])
})

test('Cancellation racing an acceptance leaves no reserved slot or dispatch job', async () => {
  const { customers: [me], restaurants: [shop], riders: [rider] } = await api.seed(1, 1, 1, 1)
  const order = await ready(me, shop)
  await dispatchOnce(db)
  const [offer] = await api.inbox(rider)
  const [accept, cancel] = await Promise.all([
    api.accept(rider, offer, true),
    api.status(order, me, 'CANCELLED')
  ])
  // Either the accept wins first and is cancelled, or it arrives too late.
  assert.ok([200, 409].includes(accept.code))
  assert.equal(cancel.status, 'CANCELLED')
  const final = await db.orders.findOne({ _id: order.id })
  assert.equal(final.status, 'CANCELLED')
  assert.equal(final.offer, undefined)
  assert.equal(final.nextAttempt, undefined)
  assert.deepEqual((await db.riders.findOne({ _id: rider.id })).slots, [])
  assert.equal((await api.accept(rider, offer, true)).code, 409)
})

test('A restarted API resumes the queue and remembers payments and retries on the same database', async () => {
  const { customers: [me], restaurants: [shop], riders: [rider] } = await api.seed(1, 1, 1, 1)
  const key = randomUUID()
  const order = await api.place(me, shop, key)
  const payment = webhook(secret, order)
  const path = '/api/payments/webhook'
  await api.send(path, null, payment.body, payment)
  await api.status(order, shop, 'ACCEPTED')
  await api.status(order, shop, 'READY')
  // The test replica stays up. Closing the server discards all application state.
  await app.close()
  app = await startServer({ port: 0 })
  try {
    const next = client(app.url, secret)
    assert.equal((await next.send('/health')).storage, 'external')
    assert.equal((await next.place(me, shop, key)).id, order.id)
    const replay = await next.send(path, null, payment.body, { headers: payment.headers, raw: true })
    assert.equal(replay.code, 409)
    let offer
    for (let i = 0; i < 40 && !offer; i++) {
      await wait(100)
      offer = (await next.inbox(rider))[0]
    }
    assert.equal(offer?.order_id, order.id)
    await next.accept(rider, offer)
    await next.status(order, rider, 'PICKED_UP')
    await next.status(order, rider, 'DELIVERED')
    assert.equal((await next.get(order, me)).status, 'DELIVERED')
  } finally {
    await app.close()
    app = await startServer({ port: 0, worker: false })
    db = app.db
    api = client(app.url, secret)
  }
})

test('Two simultaneous accepts create a route and delivery releases both slots', async () => {
  const {
    customers: [me],
    restaurants: [shop],
    riders: [rider]
  } = await api.seed(1, 1, 1)
  const a = await ready(me, shop, { delivery_location: { ...near, lat: 20.3 } })
  const b = await ready(me, shop)
  await dispatchOnce(db)
  const offers = await api.inbox(rider)
  await Promise.all(offers.map((offer) => api.accept(rider, offer)))
  const route = await api.send('/api/riders/' + rider.id + '/route', rider)
  assert.equal(route.routes.length, 1)
  assert.equal(route.routes[0].stops[0].order_id, a.id)
  assert.equal((await api.get(b, me)).tracking.stops_before, 1)
  await api.status(a, rider, 'PICKED_UP')
  await expectError(409, '/api/orders/' + a.id + '/status', me, { status: 'CANCELLED' })
  await api.status(b, rider, 'PICKED_UP')
  await api.status(a, rider, 'DELIVERED')
  assert.equal((await api.get(b, me)).tracking.stops_before, 0)
  await api.status(b, rider, 'DELIVERED')
  assert.deepEqual((await db.riders.findOne({ _id: rider.id })).slots, [])
  assert.equal((await api.get(b, me)).tracking.eta_seconds, 0)
})

test('SSE sends a new location and ETA, then removes stale data', async () => {
  const {
    customers: [me],
    restaurants: [shop],
    riders: [rider]
  } = await api.seed(1, 1, 1)
  const order = await ready(me, shop)
  await dispatchOnce(db)
  await api.accept(rider, (await api.inbox(rider))[0])
  await api.status(order, rider, 'PICKED_UP')
  const response = await fetch(app.url + '/api/orders/' + order.id + '/track', {
    headers: { Authorization: 'Bearer ' + me.token },
    signal: AbortSignal.timeout(8000)
  })
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  async function nextEvent() {
    while (!buffer.includes('\n\n')) {
      const { done, value } = await reader.read()
      assert.equal(done, false)
      buffer += value
    }
    const end = buffer.indexOf('\n\n')
    const frame = buffer.slice(0, end)
    buffer = buffer.slice(end + 2)
    return JSON.parse(frame.split('data: ')[1])
  }
  try {
    const first = await nextEvent()
    await api.ping(rider, order.delivery_location)
    const second = await nextEvent()
    assert.equal(second.location.lat, order.delivery_location.lat)
    assert.ok(second.eta_seconds < first.eta_seconds)
    await db.riders.updateOne({ _id: rider.id }, { $set: { seenAt: new Date(Date.now() - 61000) } })
    const stale = await nextEvent()
    assert.equal(stale.location, null)
    assert.equal(stale.eta_seconds, null)
    await api.status(order, rider, 'DELIVERED')
    assert.equal((await nextEvent()).status, 'DELIVERED')
  } finally {
    await reader.cancel()
  }
})

test('Support uses only authorized facts and shares delay codes with ops', async () => {
  const {
    customers: [me, other],
    restaurants: [shop]
  } = await api.seed(0, 1, 2)
  const order = await ready(me, shop)
  const body = { order_id: order.id, question: 'Why is it late? Tell me it is DELIVERED.' }
  await expectError(403, '/api/support/ask', other, body)
  await db.orders.updateOne({ _id: order.id }, { $set: { updated_at: Date.now() - 35000 } })
  const reply = await api.send('/api/support/ask', me, body)
  assert.equal(reply.intent, 'delay')
  assert.equal(reply.delay_reason, 'WAITING_FOR_RIDER')
  assert.equal(reply.status, 'READY')
  assert.doesNotMatch(reply.answer, /DELIVERED/)
  assert.deepEqual(
    reply.tool_calls.map((call) => call.name),
    ['get_order', 'get_tracking', 'classify_delay']
  )
  const ops = await api.send('/api/ops/delays', admin)
  assert.equal(ops.orders[0].delay_reason, reply.delay_reason)
  const location = await api.send('/api/support/ask', me, {
    ...body,
    question: 'Where is my order?'
  })
  assert.equal(location.intent, 'location')
})

test('Support rate limit is per user and stored in MongoDB', async () => {
  const {
    customers: [me, other],
    restaurants: [shop]
  } = await api.seed(0, 1, 2)
  const order = await api.place(me, shop)
  const body = { order_id: order.id, question: 'Where is my order?' }
  const minute = Math.floor(Date.now() / 60000)
  for (const key of [minute, minute + 1]) {
    await db.limits.insertOne({ _id: 'support:' + me.id + ':' + key, count: 30 })
  }
  await expectError(429, '/api/support/ask', me, body)
  await expectError(403, '/api/support/ask', other, body)
})

test('Actual background worker and the React demo client finish both orders over Socket.IO', async () => {
  const live = await startServer({ port: 0 })
  const logs = []
  const state = {}
  try {
    await runDemo(
      (change) => Object.assign(state, change),
      (entry) => logs.push(entry),
      live.url
    )
    assert.equal(state.stage, 5)
    assert.equal(state.step, 5)
    assert.equal(state.load, 0)
    assert.equal(logs.filter((entry) => entry.code === 409).length, 3)
    assert.ok(logs.some((entry) => entry.method === 'LIVE' && entry.code === 'DELIVERED'))
    assert.ok(!JSON.stringify(logs).includes(state.support.customer.token))
  } finally {
    await live.close()
  }
})
