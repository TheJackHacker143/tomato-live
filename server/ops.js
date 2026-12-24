import { classifyDelay } from './support.js'
import { OFFLINE_MS } from './dispatch.js'
import { transaction } from './database.js'

export async function delays(db) {
  const active = await db.orders
    .find({ status: { $nin: ['DELIVERED', 'CANCELLED'] } })
    .sort({ updated_at: 1 })
    .limit(500)
    .toArray()
  const online = await db.riders.distinct('_id', {
    _id: { $in: active.map((order) => order.rider_id).filter(Boolean) },
    seenAt: { $gt: new Date(Date.now() - OFFLINE_MS) }
  })
  return {
    orders: active.map((order) => ({
      id: order._id,
      status: order.status,
      delay_reason: classifyDelay(order, online.includes(order.rider_id))
    }))
  }
}

// A snapshot keeps the two collections consistent while the worker is running.
export async function audit(db) {
  return transaction(db, async (session) => {
    const now = new Date()
    const violations = { over_capacity: 0, double_assigned: 0, missing_jobs: 0 }
    const stats = {
      queued: 0,
      due: 0,
      online_riders: 0,
      pending: 0,
      expired: 0,
      surge_offers: 0,
      batches_created: 0,
      delivered: 0,
      observed_at: now.getTime(),
      violations
    }
    const reserved = new Set()
    const batches = new Set()
    for await (const rider of db.riders.find({}, { session })) {
      if (now - rider.seenAt < OFFLINE_MS) stats.online_riders++
      if (rider.slots.length > rider.capacity) violations.over_capacity++
      for (const orderId of rider.slots) {
        if (reserved.has(orderId)) violations.double_assigned++
        reserved.add(orderId)
      }
    }
    for await (const order of db.orders.find({}, { session })) {
      if (order.status === 'DELIVERED') stats.delivered++
      if (order.status === 'READY' && !order.rider_id) {
        stats.queued++
        if (!order.nextAttempt) violations.missing_jobs++
        else if (order.nextAttempt <= now) stats.due++
      }
      if (order.batch_id) batches.add(order.batch_id)
      stats.expired += order.expiredCount || 0
      if (order.offer?.expires > now) {
        stats.pending++
        if (order.surge) stats.surge_offers++
      }
    }
    stats.batches_created = batches.size
    return stats
  })
}
