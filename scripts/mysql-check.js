// Run this on a new empty MySQL test schema, never on an application database.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { testSettings, isolatedDB } from './test-db.js'
import { startServer } from '../server/index.js'
import { drain } from '../server/dispatch.js'
import { client } from './client.js'
import { issue } from '../server/auth.js'
import { runDemo } from '../client/src/demo.js'

assert(process.env.TEST_MYSQL_URL, 'Set TEST_MYSQL_URL to an empty test schema')
const settings = testSettings()
const db = await isolatedDB()
assert.equal(db.kind, 'mysql')
const app = await startServer({ port: 0, db, settings, work: false })
let running = true
async function pump() {
  while (running) {
    await drain(app.env)
    await wait(140)
  }
}
let worker
try {
  const api = client(app.url, settings.WEBHOOK_SECRET)
  const {
    customers: [customer],
    restaurants: [shop],
    riders: [rider]
  } = await api.seed(1, 1, 1, 2)
  const key = randomUUID()
  const copies = await Promise.all(Array.from({ length: 6 }, () => api.place(customer, shop, key)))
  assert.equal(new Set(copies.map((o) => o.id)).size, 1)
  const [first] = copies
  const payments = await Promise.allSettled([api.pay(first), api.pay(first)])
  assert.equal(payments.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(payments.find((r) => r.status === 'rejected').reason.message, /409/)
  const orders = [first]
  for (let i = 0; i < 3; i++) {
    const o = await api.place(customer, shop)
    await api.pay(o)
    orders.push(o)
  }
  for (const o of orders) {
    await api.status(o, shop, 'ACCEPTED')
    await api.status(o, shop, 'READY')
  }
  assert.deepEqual(await api.inbox(rider), [])
  await Promise.all([drain(app.env), drain(app.env), drain(app.env)])
  const offers = await api.inbox(rider)
  assert.equal(offers.length, 2)
  await Promise.all(
    offers.map(async (offer) => {
      const codes = await Promise.all(
        Array.from({ length: 4 }, async () => (await api.accept(rider, offer, true)).code)
      )
      assert.deepEqual(codes.sort(), [200, 409, 409, 409])
    })
  )
  const route = await api.send('/api/riders/' + rider.id + '/route', rider)
  assert.equal(route.load, 2)
  assert.equal(route.routes.length, 1)
  const admin = { token: await issue(settings.JWT_SECRET, 'ops', 'admin') }
  const audit = await api.send('/api/ops/dispatch', admin)
  assert.equal(audit.queued, 2)
  assert.deepEqual(audit.violations, { over_capacity: 0, double_assigned: 0, missing_jobs: 0 })
  console.log(
    'MySQL passed concurrent idempotency, payments, worker and accept races, batching and audit'
  )
  worker = pump()
  let stage = 0
  await runDemo(
    (change) => {
      if (change.stage) stage = change.stage
    },
    () => {},
    app.url
  )
  assert.equal(stage, 5)
  console.log('MySQL browser flow passed all five stages, including SSE and two deliveries')
} finally {
  running = false
  await worker
  await app.close()
}
