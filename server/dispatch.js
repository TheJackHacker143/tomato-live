import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { transaction } from './database.js'
import { geoPoint, check, id } from './validation.js'
import { distanceKm, riderLocation } from './geo.js'
import { publicOrder } from './orders.js'

const OFFER_MS = 30000
export const OFFLINE_MS = 60000

// Each slot contains an order ID. Pending and accepted orders both use one slot.
const hasSpace = { $lt: [{ $size: '$slots' }, '$capacity'] }

function findNearest(db, order, excluded, radiusKm) {
  // MongoDB sorts $near results automatically. This lookup is only a shortlist.
  // A fresh, conditional write inside the transaction makes the final decision.
  return db.riders.findOne(
    {
      pool: order.pool,
      _id: { $nin: excluded },
      seenAt: { $gt: new Date(Date.now() - OFFLINE_MS) },
      $expr: hasSpace,
      point: { $near: { $geometry: geoPoint(order.pickup), $maxDistance: radiusKm * 1000 } }
    },
    { projection: { _id: 1 } }
  )
}

async function offerOrder(db, job, depth, radiusKm) {
  const surge = depth >= 4
  const now = Date.now()
  const skipped = (job.skipped || []).filter((item) => item.until > now)
  if (job.offer) {
    skipped.push({ rider: job.offer.rider_id, until: now + OFFLINE_MS })
  }
  const excluded = skipped.map((item) => item.rider)
  const candidate = await findNearest(db, job, excluded, radiusKm)
  const due = {
    _id: job._id,
    status: 'READY',
    rider_id: null,
    nextAttempt: job.nextAttempt
  }
  const retryMs = surge ? 750 : 1500

  // No offer to release and no rider to reserve. Only this order needs a write.
  // A cancellation or a competing worker changes the filter before we can retry.
  if (!candidate && !job.offer) {
    await db.orders.updateOne(
      { ...due, offer: { $exists: false } },
      { $set: { skipped, nextAttempt: new Date(Date.now() + retryMs) } }
    )
    return
  }

  await transaction(db, async (session) => {
    // Another worker, a cancellation or an acceptance may have changed the order.
    const order = await db.orders.findOne(due, {
      session,
      projection: { offer: 1, pickup: 1, pool: 1 }
    })
    if (!order) return

    if (order.offer) {
      if (order.offer.expires > new Date()) return
      // Expired offer ka slot release karo. Same rider ko turant repeat nahi karna.
      await db.riders.updateOne(
        { _id: order.offer.rider_id },
        { $pull: { slots: order._id } },
        { session }
      )
    }

    let reserved = null
    if (candidate) {
      // Last slot ke liye race ho to MongoDB transaction conflict ko retry karta hai.
      reserved = await db.riders.findOneAndUpdate(
        {
          _id: candidate._id,
          pool: order.pool,
          slots: { $ne: order._id },
          seenAt: { $gt: new Date(Date.now() - OFFLINE_MS) },
          $expr: hasSpace
        },
        { $push: { slots: order._id } },
        { session, returnDocument: 'after' }
      )
      if (reserved && distanceKm(order.pickup, riderLocation(reserved)) > radiusKm) {
        // A moving rider may have left the search circle after the lookup.
        await db.riders.updateOne(
          { _id: reserved._id },
          { $pull: { slots: order._id } },
          { session }
        )
        reserved = null
      }
    }

    const update = { $set: { skipped } }
    if (order.offer) update.$inc = { expiredCount: 1 }

    if (reserved) {
      const expires = new Date(Date.now() + OFFER_MS)
      update.$set.offer = { offer_id: randomUUID(), rider_id: reserved._id, expires }
      update.$set.nextAttempt = expires
      update.$set.surge = surge
      update.$set.queueDepth = depth
    } else {
      // No free rider? Keep the job in MongoDB and retry later.
      update.$unset = { offer: '' }
      // If the chosen rider moved or lost the last slot, look for another on the next tick.
      update.$set.nextAttempt = new Date(Date.now() + (candidate ? 150 : retryMs))
    }
    await db.orders.updateOne({ _id: order._id }, update, { session })
  })
}

export async function dispatchOnce(db, radiusKm = 5) {
  const jobs = await db.orders
    .find({ nextAttempt: { $lte: new Date() } })
    .project({
      restaurant_id: 1, pickup: 1, pool: 1, updated_at: 1,
      skipped: 1, offer: 1, nextAttempt: 1
    })
    .sort({ nextAttempt: 1 })
    .limit(60)
    .toArray()

  const counts = new Map()
  for (const order of jobs) {
    const shop = order.restaurant_id
    counts.set(shop, (counts.get(shop) || 0) + 1)
  }

  // Give busy restaurants a five-second head start. Old work still gets a turn.
  function priority(order) {
    const busy = counts.get(order.restaurant_id) >= 4
    return order.updated_at - (busy ? 5000 : 0)
  }
  jobs.sort((a, b) => priority(a) - priority(b))

  for (const job of jobs) {
    await offerOrder(db, job, counts.get(job.restaurant_id), radiusKm)
  }
  return jobs.length
}

// This loop starts once at server startup. No HTTP handler calls dispatchOnce.
export function startWorker(db, radiusKm) {
  let running = true
  async function run() {
    while (running) {
      try {
        const count = await dispatchOnce(db, radiusKm)
        if (count < 60) await sleep(150)
      } catch (error) {
        console.error('Dispatch retry', error.name, error.code)
        await sleep(500)
      }
    }
  }
  const finished = run()
  return async function stopWorker() {
    running = false
    await finished
  }
}

export async function inbox(db, riderId) {
  const orders = await db.orders
    .find({
      'offer.rider_id': riderId,
      'offer.expires': { $gt: new Date() }
    })
    .project({ 'offer.offer_id': 1 })
    .toArray()
  // Most riders have an empty inbox. Only check GPS if there is an offer to show.
  if (!orders.length) return { offers: [] }
  const rider = await db.riders.findOne(
    { _id: riderId, seenAt: { $gt: new Date(Date.now() - OFFLINE_MS) } },
    { projection: { _id: 1 } }
  )
  if (!rider) return { offers: [] }
  return {
    offers: orders.map((order) => ({ order_id: order._id, offer_id: order.offer.offer_id }))
  }
}

async function findPartner(db, order, riderId, session) {
  // A shared trip needs the same rider, the same kitchen and two nearby destinations.
  const others = await db.orders
    .find(
      {
        rider_id: riderId,
        restaurant_id: order.restaurant_id,
        status: 'READY',
        batch_id: { $exists: false }
      },
      { session }
    )
    .toArray()
  return others.find((other) => distanceKm(order.delivery_location, other.delivery_location) <= 2)
}

export async function acceptOffer(db, riderId, offerId) {
  id(offerId, 'offer_id')
  return transaction(db, async (session) => {
    const filter = {
      'offer.offer_id': offerId,
      'offer.rider_id': riderId,
      status: 'READY',
      rider_id: null,
      // Database time is authoritative. Exactly 30 seconds is already too late.
      $expr: { $gt: ['$offer.expires', '$$NOW'] }
    }
    const order = await db.orders.findOne(filter, { session })
    check(order, 409, 'OFFER_UNAVAILABLE', 'Invalid, expired or already used offer')

    // Existing reservation becomes an assignment. Do not consume a second slot.
    // Writing the rider document also serializes simultaneous accepts for this rider.
    const locked = await db.riders.updateOne(
      {
        _id: riderId,
        slots: order._id,
        $expr: {
          $and: [
            { $lte: [{ $size: '$slots' }, '$capacity'] },
            { $gt: ['$seenAt', { $subtract: ['$$NOW', OFFLINE_MS] }] }
          ]
        }
      },
      { $inc: { accepts: 1 } },
      { session }
    )
    check(locked.modifiedCount === 1, 409, 'OFFER_UNAVAILABLE', 'Offline or no reservation')

    const partner = await findPartner(db, order, riderId, session)
    const assigned = { rider_id: riderId, updated_at: Date.now() }
    if (partner) {
      assigned.batch_id = randomUUID()
      await db.orders.updateOne(
        { _id: partner._id },
        { $set: { batch_id: assigned.batch_id } },
        { session }
      )
    }

    // Ek hi conditional write winner decide karta hai. Check expiry again here.
    const winner = await db.orders.findOneAndUpdate(
      filter,
      {
        $set: assigned,
        $unset: { offer: '', nextAttempt: '', skipped: '' },
        $push: { history: { event: 'ASSIGNED', status: 'READY', at: assigned.updated_at } }
      },
      { session, returnDocument: 'after' }
    )
    check(winner, 409, 'OFFER_UNAVAILABLE', 'Offer no longer valid')
    return publicOrder(winner)
  })
}
