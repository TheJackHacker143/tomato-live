import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectSQLite as connect } from '../server/sqlite.js'
import { seed } from '../server/actors.js'
import { drain, accept } from '../server/dispatch.js'
import { createOrder, payment, transition } from '../server/orders.js'

if (!isMainThread) {
  const { file, barrier, offer } = workerData
  const DB = connect(file)
  parentPort.postMessage('ready')
  Atomics.wait(new Int32Array(barrier), 0, 0, 10000)
  try {
    if (offer) await accept(DB, offer.rider_id, offer.id)
    else await drain({ DB })
    parentPort.postMessage(200)
  } catch (e) {
    if (e.status !== 409) throw e
    parentPort.postMessage(409)
  } finally {
    DB.conn.close()
  }
} else {
  test('four independent database connections race to reserve and accept the last slot', async (t) => {
    const temp = mkdtempSync(join(tmpdir(), 'tomato-concurrency-'))
    const file = join(temp, 'race.db')
    const DB = connect(file)
    t.after(() => {
      DB.conn.close()
      rmSync(temp, { recursive: true, force: true })
    })
    const env = { DB, JWT_SECRET: crypto.randomUUID() }
    const actors = await seed(env, {
      customers: 1,
      restaurants: 1,
      riders: 1,
      rider_capacity: 1,
      near: { lat: 0, lng: 0 }
    })
    const customer = { role: 'customer', sub: actors.customers[0].id }
    const restaurant = { role: 'restaurant', sub: actors.restaurants[0].id }
    for (let i = 0; i < 10; i++) {
      const { data: o } = await createOrder(DB, customer, String(i), {
        restaurant_id: restaurant.sub,
        total: 100
      })
      await payment(DB, {
        id: String(i),
        type: 'payment.succeeded',
        data: { order_id: o.id, amount: 100 }
      })
      await transition(DB, restaurant, o.id, { status: 'ACCEPTED' })
      await transition(DB, restaurant, o.id, { status: 'READY' })
    }
    async function race(offer) {
      const barrier = new SharedArrayBuffer(4)
      const workers = Array.from(
        { length: 4 },
        () => new Worker(new URL(import.meta.url), { workerData: { file, offer, barrier } })
      )
      await Promise.all(workers.map((w) => once(w, 'message')))
      const results = workers.map((w) => once(w, 'message'))
      const exits = workers.map((w) => once(w, 'exit'))
      Atomics.store(new Int32Array(barrier), 0, 1)
      Atomics.notify(new Int32Array(barrier), 0)
      const messages = await Promise.all(results)
      await Promise.all(exits)
      return messages.flat().sort()
    }
    await race(null)
    const offers = DB.conn.prepare('SELECT * FROM offers').all()
    assert.equal(offers.length, 1)
    assert.deepEqual(await race(offers[0]), [200, 409, 409, 409])
    assert.equal(
      DB.conn.prepare('SELECT count(*) n FROM orders WHERE rider_id IS NOT NULL').get().n,
      1
    )
  })
}
