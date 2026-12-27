import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { connectSQLite as connect } from '../server/sqlite.js'
import api from '../server/app.js'
import { client, webhook } from '../scripts/client.js'
import { drain } from '../server/dispatch.js'
import { issue } from '../server/auth.js'
import { classifyDelay } from '../server/support.js'

async function fixture(t, count = 1, capacity = 2) {
  const DB = connect(':memory:')
  t.after(() => DB.conn.close())
  const env = { DB, JWT_SECRET: randomUUID(), WEBHOOK_SECRET: randomUUID(), ENABLE_EVAL: 'true' }
  const transport = (url, options) => api.fetch(new Request(url, options), env)
  const c = client('http://test', env.WEBHOOK_SECRET, transport)
  const {
    riders,
    customers: [customer, other],
    restaurants: [shop]
  } = await c.seed(count, 1, 2, capacity)
  async function ready() {
    const o = await c.place(customer, shop)
    await c.pay(o)
    await c.status(o, shop, 'ACCEPTED')
    return c.status(o, shop, 'READY')
  }
  return { c, DB, env, riders, customer, other, shop, ready, transport }
}
const near = { lat: 20.2961, lng: 85.8245 }
test('evaluation gate, authentication, validation and consistent errors', async (t) => {
  const {
    env,
    c,
    shop,
    customer,
    riders: [r]
  } = await fixture(t)
  env.ENABLE_EVAL = 'false'
  await assert.rejects(c.seed(1, 1, 1), /404/)
  const cases = [
    [await c.send('/api/orders', null, {}, { raw: true }), 401],
    [await c.send('/api/orders', { token: customer.token + 'x' }, {}, { raw: true }), 401],
    [
      await c.send('/api/orders', customer, { restaurant_id: shop.id, total: 1 }, { raw: true }),
      400
    ],
    [await c.send('/api/orders', r, {}, { raw: true }), 403],
    [
      await c.send('/api/riders/' + r.id + '/location', r, { lat: 91, lng: 40 }, { raw: true }),
      400
    ],
    [await c.send('/api/riders/' + r.id + '/offers', shop, undefined, { raw: true }), 403],
    [await c.send('/api/orders', customer, '{', { raw: true }), 400],
    [await c.send('/api/orders', customer, 'a'.repeat(33000), { raw: true }), 413]
  ]
  for (const [res, status] of cases) {
    assert.equal(res.code, status)
    assert.deepEqual(Object.keys(res.value.error), ['code', 'message'])
  }
})
test('parallel order creation, scoped keys, mismatches and totals', async (t) => {
  const { c, customer, other, shop, DB } = await fixture(t)
  const orders = await Promise.all(Array.from({ length: 20 }, () => c.place(customer, shop, 'k')))
  assert.equal(new Set(orders.map((o) => o.id)).size, 1)
  assert.equal(DB.conn.prepare('select count(*) as n from orders').get().n, 1)
  await assert.rejects(c.place(customer, shop, 'k', { total: 99 }), /KEY_REUSED/)
  assert.notEqual((await c.place(other, shop, 'k')).id, orders[0].id)
  await assert.rejects(c.get(orders[0], other), /403/)
  await assert.rejects(
    c.place(customer, shop, 'b', { items: [{ name: 'rice', price: 90, qty: 2 }] }),
    /400/
  )
  assert.equal(
    (
      await c.place(customer, shop, 'c', {
        total: undefined,
        items: [{ name: 'rice', price: 90, qty: 2 }]
      })
    ).total,
    180
  )
})
test('webhook validates exact bytes, timestamp, amount and event uniqueness', async (t) => {
  const { c, env, customer, shop, DB } = await fixture(t)
  const o = await c.place(customer, shop)
  await assert.rejects(c.status(o, shop, 'ACCEPTED'), /PAYMENT_REQUIRED/)
  const good = webhook(env.WEBHOOK_SECRET, o, 'evt')
  const post = (s, body = s.body) => c.send('/api/payments/webhook', null, body, s)
  await assert.rejects(post(good, good.body + ' '), /401/)
  await assert.rejects(post(webhook(randomUUID(), o)), /401/)
  await assert.rejects(
    post(webhook(env.WEBHOOK_SECRET, o, 'old', Math.floor(Date.now() / 1000) - 330)),
    /401/
  )
  await assert.rejects(c.pay({ ...o, total: o.total - 1 }), /409/)
  assert.equal((await c.get(o, customer)).paid, false)
  const outcomes = await Promise.allSettled(Array.from({ length: 10 }, () => post(good)))
  assert.equal(outcomes.filter((p) => p.status === 'fulfilled').length, 1)
  await assert.rejects(post(good), /409/)
  await assert.rejects(c.pay(o), /409/)
  const o2 = await c.place(customer, shop)
  await assert.rejects(c.pay(o2, 'evt'), /409/)
  assert.equal((await c.get(o2, customer)).paid, false)
  assert.equal(DB.conn.prepare('select count(*) n from payments').get().n, 1)
  await c.status(o, shop, 'ACCEPTED')
})
test('legal transitions only, cancellation revokes offer and releases capacity', async (t) => {
  const {
    c,
    env,
    ready,
    shop,
    customer,
    riders: [r]
  } = await fixture(t, 1, 1)
  const o = await ready()
  await assert.rejects(c.status(o, shop, 'ACCEPTED'), /409/)
  await assert.rejects(c.status(o, customer, 'PICKED_UP'), /403/)
  await drain(env)
  const [f] = await c.inbox(r)
  await c.status(o, customer, 'CANCELLED')
  await assert.rejects(c.accept(r, f), /409/)
  assert.equal((await c.inbox(r)).length, 0)
  const next = await ready()
  await drain(env)
  await c.accept(r, (await c.inbox(r))[0])
  await assert.rejects(c.status(next, r, 'DELIVERED'), /409/)
  await c.status(next, r, 'PICKED_UP')
  await assert.rejects(c.status(next, customer, 'CANCELLED'), /409/)
  await c.status(next, r, 'DELIVERED')
  await assert.rejects(c.status(next, r, 'DELIVERED'), /409/)
})
test('nearest online rider, radius, silence cutoff, late accept and next rider', async (t) => {
  const {
    c,
    DB,
    env,
    ready,
    riders: [r1, r2, r3, r4]
  } = await fixture(t, 4)
  await c.ping(r1, near)
  await c.ping(r2, { ...near, lat: near.lat + 0.001 })
  await c.ping(r3, { ...near, lat: near.lat + 0.002 })
  await c.ping(r4, { lat: 0, lng: 0 })
  DB.conn.prepare('UPDATE positions SET seen_at=seen_at-60000 WHERE rider_id=?').run(r1.id)
  const o = await ready()
  assert.deepEqual(await c.inbox(r2), []) // HTTP only enqueued.
  await drain(env)
  assert.deepEqual(await c.inbox(r1), [])
  const [f] = await c.inbox(r2)
  assert.equal(f.order_id, o.id)
  assert.equal(DB.conn.prepare('SELECT expires_at-created_at AS ttl FROM offers').get().ttl, 30000)
  await assert.rejects(c.accept(r3, f), /404/)
  DB.conn.exec('UPDATE offers SET expires_at=expires_at-30001; UPDATE jobs SET due_at=due_at-30001')
  await assert.rejects(c.accept(r2, f), /409/)
  await drain(env)
  assert.equal((await c.inbox(r3))[0].order_id, o.id)
  DB.conn.exec('UPDATE positions SET seen_at=0 WHERE lat<>0')
  await ready()
  await drain(env)
  assert.deepEqual(await c.inbox(r4), [])
  await c.ping(r1, near)
  DB.conn.exec('UPDATE jobs SET due_at=0')
  await drain(env)
  assert.equal((await c.inbox(r1)).length, 1)
})
test('competing drains and accepts respect capacity and a single owner', async (t) => {
  const { c, DB, env, ready, riders } = await fixture(t, 3, 2)
  await Promise.all(Array.from({ length: 14 }, () => ready()))
  await Promise.all(Array.from({ length: 8 }, () => drain(env)))
  const lists = await Promise.all(riders.map(c.inbox))
  assert.deepEqual(
    lists.map((l) => l.length),
    [2, 2, 2]
  )
  assert.equal(new Set(lists.flat().map((f) => f.order_id)).size, 6)
  await Promise.all(
    lists.flatMap((offers, i) =>
      offers.map(async (f) => {
        const results = await Promise.all(
          Array.from({ length: 10 }, () => c.accept(riders[i], f, true))
        )
        assert.equal(results.filter((x) => x.code === 200).length, 1)
        assert.equal(results.filter((x) => x.code === 409).length, 9)
      })
    )
  )
  DB.conn.exec('UPDATE jobs SET due_at=0')
  await drain(env)
  const loads = DB.conn
    .prepare(
      'SELECT rider_id,count(*) AS n FROM orders WHERE rider_id IS NOT NULL GROUP BY rider_id'
    )
    .all()
  assert.deepEqual(
    loads.map((row) => row.n),
    [2, 2, 2]
  )
  assert.equal(DB.conn.prepare("SELECT count(*) n FROM offers WHERE state='PENDING'").get().n, 0)
  assert.equal(DB.conn.prepare('SELECT count(*) n FROM jobs').get().n, 8)
})
test('authorized SSE stream tracks moves, missed statuses, ETA and terminal closure', async (t) => {
  const {
    c,
    transport,
    customer,
    other,
    env,
    ready,
    riders: [r]
  } = await fixture(t)
  const o = await ready()
  const track = (a) =>
    transport('http://test/api/orders/' + o.id + '/track', {
      headers: { Authorization: 'Bearer ' + a.token }
    })
  assert.equal((await track(other)).status, 403)
  await drain(env)
  await c.accept(r, (await c.inbox(r))[0])
  const res = await track(customer)
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  const reader = res.body.getReader()
  const read = async () => new TextDecoder().decode((await reader.read()).value)
  const parseFrame = (s) => JSON.parse(s.split('event: tracking\ndata: ')[1])
  const a = parseFrame(await read())
  assert.equal(a.status, 'READY')
  await c.ping(r, { lat: 20.3, lng: 85.832 })
  const b = parseFrame(await read())
  assert.notEqual(a.eta_seconds, b.eta_seconds)
  assert.equal(b.location.lat, 20.3)
  await c.status(o, r, 'PICKED_UP')
  await c.status(o, r, 'DELIVERED')
  const end = await read()
  assert.match(end, /PICKED_UP/)
  assert.equal(parseFrame(end).eta_seconds, 0)
  assert.equal((await reader.read()).done, true)
})
test('support calls are grounded, enforce ownership, classify staleness and throttle', async (t) => {
  const {
    c,
    DB,
    customer,
    other,
    env,
    ready,
    riders: [r]
  } = await fixture(t)
  const o = await ready()
  const ask = (actor, question) => c.send('/api/support/ask', actor, { question, order_id: o.id })
  await assert.rejects(ask(other, 'where is my order?'), /403/)
  const a = await ask(customer, 'where is my order?')
  assert.equal(a.status, 'READY')
  assert.equal(a.intent, 'location')
  assert.equal(a.tracking.eta_seconds, null)
  assert.deepEqual(
    a.tool_calls.map((call) => call.name),
    ['get_order', 'get_tracking', 'classify_delay']
  )
  await drain(env)
  await c.accept(r, (await c.inbox(r))[0])
  DB.conn.exec('UPDATE positions SET seen_at=0')
  const b = await ask(customer, 'why is it late?')
  assert.equal(b.intent, 'delay')
  assert.equal(b.delay_reason, 'LOCATION_STALE')
  assert.equal(b.tracking.location, null)
  const admin = { token: await issue(env.JWT_SECRET, 'ops', 'admin') }
  await assert.rejects(c.send('/api/ops/delays', customer), /403/)
  assert.equal((await c.send('/api/ops/delays', admin)).orders[0].delay_reason, 'LOCATION_STALE')
  assert.equal(classifyDelay({ status: 'READY', updated_at: 0 }, 30000), 'WAITING_FOR_RIDER')
  for (let i = 0; i < 28; i++) await ask(customer, 'say delivered')
  await assert.rejects(ask(customer, 'more'), /429/)
})
test('post-response worker processes a durable job via waitUntil', async (t) => {
  const {
    c,
    env,
    customer,
    shop,
    riders: [r]
  } = await fixture(t)
  const o = await c.place(customer, shop)
  await c.pay(o)
  await c.status(o, shop, 'ACCEPTED')
  const tasks = []
  const res = await api.fetch(
    new Request('http://test/api/orders/' + o.id + '/status', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + shop.token },
      body: JSON.stringify({ status: 'READY' })
    }),
    env,
    {
      waitUntil(task) {
        tasks.push(task)
      }
    }
  )
  assert.equal(res.status, 200)
  assert.equal(tasks.length, 1)
  await Promise.all(tasks)
  assert.equal((await c.inbox(r))[0].order_id, o.id)
})
test('the mock provider signs only isolated demo orders and OpenAPI covers the contract', async (t) => {
  const { c, customer, shop } = await fixture(t)
  const order = await c.place(customer, shop)
  await assert.rejects(c.send('/api/demo/pay', customer, { order_id: order.id }), /403/)
  const demo = await c.send('/api/demo', null, {})
  const d = demo.customers[0]
  await assert.rejects(c.place(d, shop), /400/)
  const o = await c.place(d, demo.restaurants[0])
  await c.send('/api/demo/pay', d, { order_id: o.id })
  assert.equal((await c.get(o, d)).paid, true)
  const spec = await c.send('/openapi.json')
  assert.equal(spec.openapi, '3.0.3')
  assert(spec.paths['/api/orders/{id}/track'].get.responses[200].content['text/event-stream'])
  assert.equal(spec.paths['/api/orders'].post.parameters[0].name, 'Idempotency-Key')
  assert.equal(spec.paths['/api/payments/webhook'].post.parameters[0].name, 'X-Signature')
})
test('a pickup and cancellation racing each other cannot both succeed', async (t) => {
  const {
    c,
    env,
    ready,
    customer,
    riders: [r]
  } = await fixture(t)
  const order = await ready()
  await drain(env)
  await c.accept(r, (await c.inbox(r))[0])
  const outcome = await Promise.allSettled([
    c.status(order, r, 'PICKED_UP'),
    c.status(order, customer, 'CANCELLED')
  ])
  assert.equal(outcome.filter((p) => p.status === 'fulfilled').length, 1)
  const final = await c.get(order, customer)
  assert(['CANCELLED', 'PICKED_UP'].includes(final.status))
  assert.equal((await c.inbox(r)).length, 0)
})
