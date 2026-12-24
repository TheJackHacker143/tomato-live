import { client } from './client.js'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
const { values } = parseArgs({
  options: {
    orders: { type: 'string', default: '200' },
    riders: { type: 'string', default: '100' },
    seconds: { type: 'string', default: '0' },
    race: { type: 'boolean', default: false }
  }
})
const n = Number(values.orders),
  m = Number(values.riders),
  span = Number(values.seconds)
assert(
  Number.isInteger(n) &&
    n >= 1 &&
    n <= 500 &&
    Number.isInteger(m) &&
    m >= 1 &&
    m <= 500 &&
    span >= 0
)
const url = process.env.BASE_URL || 'http://127.0.0.1:' + (process.env.PORT || 3000)
assert(process.env.WEBHOOK_SECRET, 'Provide the target test webhook secret')
const api = client(url, process.env.WEBHOOK_SECRET)
const start = Date.now()
const elapsed = () => Date.now() - start
async function pool(list, fn, concurrency = 20) {
  let index = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, list.length) }, async () => {
      while (index < list.length) {
        const i = index++
        await fn(list[i], i)
      }
    })
  )
}
const { riders, customers, restaurants } = await api.seed(m, 5, n, 2)
let ticks = 0,
  pings = 0,
  moving = true
async function move() {
  ticks++
  await pool(riders, async (r, i) => {
    await api.ping(r, {
      lat: 20.2961 + Math.sin(i + ticks / 8) * 0.008,
      lng: 85.8245 + Math.cos(i + ticks / 8) * 0.008
    })
    pings++
  })
}
await move()
let movementError,
  flight = Promise.resolve()
const interval = setInterval(() => {
  if (moving)
    flight = flight.then(move).catch((e) => {
      movementError = e
    })
}, 5000)
const orders = new Map(),
  assigned = new Map(),
  loads = new Map(),
  finished = new Set()
let peak = 0,
  rejected = 0,
  productionError
const offeredIn = []
const readyAt = new Map()
function percentile(p) {
  const sorted = [...offeredIn].sort((a, b) => a - b)
  return sorted[Math.ceil(p * sorted.length) - 1]
}
async function produce(customer, i) {
  const wait = (span * 1000 * i) / n - elapsed()
  if (wait > 0) await sleep(wait)
  const shop = restaurants[i % restaurants.length]
  const order = await api.place(customer, shop)
  orders.set(order.id, { customer, shop, order })
  await api.pay(order)
  await api.status(order, shop, 'ACCEPTED')
  readyAt.set(order.id, performance.now())
  await api.status(order, shop, 'READY')
}
const production = pool(customers, produce).catch((e) => {
  productionError = e
})
try {
  while (finished.size < n) {
    if (productionError || movementError) throw productionError || movementError
    if (elapsed() > (span + 90) * 1000)
      throw Error('Timed out at ' + finished.size + ' deliveries. Use an empty test database.')
    const pending = []
    await pool(riders, async (r) => {
      const offers = await api.inbox(r)
      assert(offers.length <= r.capacity, 'Excess reservations')
      for (const f of offers) {
        assert(
          orders.has(f.order_id),
          'Unrelated order in test area. Use an isolated test deployment.'
        )
        offeredIn.push(Math.round(performance.now() - readyAt.get(f.order_id)))
        pending.push([r, f])
      }
    })
    if (!pending.length) {
      await sleep(250)
      continue
    }
    await pool(pending, async ([r, f]) => {
      const results = await Promise.all(
        Array.from({ length: values.race ? 2 : 1 }, () => api.accept(r, f, true))
      )
      const success = results.filter((x) => x.code === 200)
      assert.equal(success.length, 1, 'Expected exactly one winner')
      for (const result of results)
        if (result.code !== 200) {
          assert.equal(result.code, 409)
          rejected++
        }
      const o = success[0].value
      assert(!assigned.has(o.id), 'Double assignment')
      assert.equal(o.rider_id, r.id)
      assigned.set(o.id, r.id)
      const load = (loads.get(r.id) || 0) + 1
      assert(load <= r.capacity, 'Exceeded capacity')
      peak = Math.max(peak, load)
      loads.set(r.id, load)
    })
    await pool(pending, async ([r, f]) => api.status(orders.get(f.order_id).order, r, 'PICKED_UP'))
    await flight
    // For very short bursts, also show a movement before the first timer tick.
    if (span === 0 && ticks === 1) await move()
    await pool(pending, async ([r, f]) => {
      const { customer, order } = orders.get(f.order_id)
      await api.status(order, r, 'DELIVERED')
      const final = await api.get(order, customer)
      assert.equal(final.status, 'DELIVERED')
      assert.equal(final.rider_id, assigned.get(order.id))
      loads.set(r.id, loads.get(r.id) - 1)
      finished.add(order.id)
    })
  }
  await production
  await flight
  assert.equal(assigned.size, n)
  assert([...loads.values()].every((v) => v === 0))
  if (movementError) throw movementError
  console.log(
    JSON.stringify({
      riders: m,
      orders: n,
      delivered: finished.size,
      uniqueAssignments: assigned.size,
      duplicateAcceptsRejected: rejected,
      peakRiderLoad: peak,
      pings,
      readyRequestToObservedOfferMs: {
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99)
      },
      durationMs: elapsed()
    })
  )
} finally {
  moving = false
  clearInterval(interval)
}
