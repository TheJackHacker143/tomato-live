import test from 'node:test'
import assert from 'node:assert/strict'
import { connectSQLite as connect } from '../server/sqlite.js'
import { client } from '../scripts/client.js'
import api from '../server/app.js'
import { drain, prioritize } from '../server/dispatch.js'
import { issue } from '../server/auth.js'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function setup(t) {
  const env = {
    DB: connect(':memory:'),
    JWT_SECRET: crypto.randomUUID(),
    WEBHOOK_SECRET: crypto.randomUUID(),
    ENABLE_EVAL: 'true'
  }
  t.after(() => env.DB.conn.close())
  const http = client('http://test', env.WEBHOOK_SECRET, (url, init) =>
    api.fetch(new Request(url, init), env)
  )
  const {
    riders: [r],
    restaurants: [kitchen, second],
    customers: [c1, c2]
  } = await http.seed(1, 2, 2)
  const admin = { token: await issue(env.JWT_SECRET, 'ops', 'admin') }
  async function place(c, shop = kitchen, lat = 20.302) {
    const o = await http.place(c, shop, crypto.randomUUID(), {
      delivery_location: { lat, lng: 85.827 }
    })
    await http.pay(o)
    await http.status(o, shop, 'ACCEPTED')
    return http.status(o, shop, 'READY')
  }
  async function take() {
    await drain(env)
    const offers = await http.inbox(r)
    await Promise.all(offers.map((f) => http.accept(r, f)))
    return http.send('/api/riders/' + r.id + '/route', r)
  }
  return { http, env, c1, c2, r, kitchen, second, place, take, admin }
}
test('dispatch pairs two orders from one kitchen and chooses the shorter first stop', async (t) => {
  const { http, c1, c2, r, place, take, admin } = await setup(t)
  const far = await place(c2, undefined, 20.309)
  const near = await place(c1)
  const plan = await take()
  const [route] = plan.routes
  assert.equal(plan.routes.length, 1)
  assert.ok(route.batch_id)
  assert.equal(plan.load, 2)
  assert.deepEqual(
    route.stops.map((s) => s.order_id),
    [near.id, far.id]
  )
  assert(route.estimated_saved_m > 0)
  assert.equal(route.separate_m - route.distance_m, route.estimated_saved_m)
  await assert.rejects(http.send('/api/riders/' + r.id + '/route', c2), /403/)
  const a = await http.get(near, c1)
  const b = await http.get(far, c2)
  assert(!JSON.stringify(b).includes(near.id))
  assert(!JSON.stringify(b).includes(c1.id))
  assert.equal(b.tracking.stops_before, 1)
  assert(b.tracking.eta_seconds > a.tracking.eta_seconds + 60)
  const support = await http.send('/api/support/ask', c2, {
    order_id: far.id,
    question: 'Where is my order?'
  })
  assert.match(support.answer, /one delivery before yours/)
  assert(!JSON.stringify(support).includes(near.id))
  for (const o of [near, far]) await http.status(o, r, 'PICKED_UP')
  await http.ping(r, near.delivery_location)
  const before = await http.get(far, c2)
  await http.status(near, r, 'DELIVERED')
  const after = await http.get(far, c2)
  assert.equal(after.tracking.stops_before, 0)
  assert.equal(after.tracking.batched, false)
  assert.equal(before.tracking.eta_seconds - after.tracking.eta_seconds, 60)
  const path = '/api/orders/' + near.id + '/timeline'
  await assert.rejects(http.send(path, c2), /403/)
  const history = await http.send(path, c1)
  assert.deepEqual(
    history.events.map((e) => e.event),
    ['PLACED', 'PAID', 'ACCEPTED', 'READY', 'ASSIGNED', 'PICKED_UP', 'DELIVERED']
  )
  await assert.rejects(http.send('/api/ops/dispatch', c1), /403/)
  const metrics = await http.send('/api/ops/dispatch', admin)
  assert.equal(metrics.batches_created, 1)
  assert.deepEqual(metrics.violations, { over_capacity: 0, double_assigned: 0, missing_jobs: 0 })
})
test('cancellation immediately removes a sibling stop without revealing its destination', async (t) => {
  const { http, r, c1, c2, place, take } = await setup(t)
  const near = await place(c1)
  const far = await place(c2, undefined, 20.309)
  await take()
  await http.status(near, c1, 'CANCELLED')
  const plan = await http.send('/api/riders/' + r.id + '/route', r)
  assert.equal(plan.load, 1)
  assert.equal(plan.routes[0].batch_id, null)
  assert.equal((await http.get(far, c2)).tracking.stops_before, 0)
})
test('orders from separate restaurants or distant destinations stay independent', async (t) => {
  for (const distinct of [true, false]) {
    const { c1, c2, second, place, take } = await setup(t)
    await place(c1)
    await place(c2, distinct ? second : undefined, distinct ? 20.303 : 20.36)
    const { routes } = await take()
    assert.equal(routes.length, 2)
    assert(routes.every((route) => route.batch_id === null))
  }
})
test('surge changes which job gets the last slot and remains bounded by age', async (t) => {
  const { c1, second, place, take, http, admin } = await setup(t)
  const quiet = await place(c1, second)
  for (let i = 0; i < 4; i++) await place(c1)
  const plan = await take()
  const stops = plan.routes.flatMap((r) => r.stops)
  assert.equal(stops.length, 2)
  assert(stops.every((s) => s.surge && s.queue_depth === 4 && s.order_id !== quiet.id))
  const stats = await http.send('/api/ops/dispatch', admin)
  assert.equal(stats.surge_offers, 2)
  assert.equal(stats.queued, 3)
  const old = { restaurant_id: 'A', updated_at: 0 }
  const hot = Array.from({ length: 4 }, () => ({ restaurant_id: 'B', updated_at: 5001 }))
  assert.equal(prioritize([...hot, old])[0].restaurant_id, 'A')
})
test('version 1 upgrades in place and does not rerun on restart', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'tomato-upgrade-'))
  try {
    const file = join(temp, 'test.db')
    const db = new DatabaseSync(file)
    db.exec(readFileSync('server/0000_core.sql', 'utf8'))
    db.exec("INSERT INTO actors VALUES('kept','customer',0,1,2,'eval'); PRAGMA user_version=1")
    db.close()
    for (let i = 0; i < 2; i++) {
      const { conn } = connect(file)
      assert.equal(conn.prepare('PRAGMA user_version').get().user_version, 2)
      assert.equal(conn.prepare('SELECT id FROM actors').get().id, 'kept')
      assert.equal(conn.prepare('SELECT count(*) AS n FROM batches').get().n, 0)
      conn.close()
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
