// Real-time rehearsal of a missed offer. The first rider deliberately waits.
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { startLocalMongo } from '../server/database.js'
import { startServer } from '../server/index.js'
import { client } from './client.js'

const replica = await startLocalMongo(true)
process.env.MONGODB_URI = replica.getUri('timeout')
process.env.JWT_SECRET = randomUUID()
process.env.WEBHOOK_SECRET = randomUUID()
process.env.ENABLE_EVAL = 'true'
let app
try {
  app = await startServer({ port: 0 })
  const api = client(app.url, process.env.WEBHOOK_SECRET)
  const {
    riders: [first, second],
    restaurants: [shop],
    customers: [me]
  } = await api.seed(2, 1, 1)
  await api.ping(second, { lat: 20.3, lng: 85.83 })
  const order = await api.place(me, shop)
  await api.pay(order)
  await api.status(order, shop, 'ACCEPTED')
  await api.status(order, shop, 'READY')

  async function waitForOffer(rider) {
    for (let i = 0; i < 20; i++) {
      const [offer] = await api.inbox(rider)
      if (offer) return offer
      await wait(200)
    }
    throw Error('Expected a rider offer')
  }

  const oldOffer = await waitForOffer(first)
  console.log('First rider got the offer. Waiting 31 seconds...')
  await wait(31000)
  const late = await api.accept(first, oldOffer, true)
  assert.equal(late.code, 409)
  console.log('First rider clicked late. HTTP', late.code)
  const newOffer = await waitForOffer(second)
  const assigned = await api.accept(second, newOffer)
  assert.equal(assigned.id, order.id)
  assert.equal(assigned.rider_id, second.id)
  console.log('Second rider accepted the same order with a fresh offer. Passed.')
} finally {
  await app?.close()
  await replica.stop()
}
