import { distanceKm, riderLocation } from './geo.js'
import { OFFLINE_MS } from './dispatch.js'
import { readOrder } from './orders.js'
import { allow } from './auth.js'

const active = ['READY', 'PICKED_UP']

function firstStop(a, b) {
  const firstDistance = distanceKm(a.pickup, a.delivery_location)
  const secondDistance = distanceKm(a.pickup, b.delivery_location)
  return firstDistance - secondDistance || a._id.localeCompare(b._id)
}

export async function riderRoute(db, riderId) {
  const orders = await db.orders.find({ rider_id: riderId, status: { $in: active } }).toArray()
  const groups = new Map()
  for (const order of orders) {
    const key = order.batch_id || order._id
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(order)
  }
  const routes = []
  for (const group of groups.values()) {
    const [a, b] = group.sort(firstStop)
    const firstLeg = distanceKm(a.pickup, a.delivery_location)
    let shared = firstLeg
    let separate = firstLeg
    if (b) {
      shared += distanceKm(a.delivery_location, b.delivery_location)
      separate += firstLeg + distanceKm(b.pickup, b.delivery_location)
    }
    const distance_m = Math.round(shared * 1000)
    const separate_m = Math.round(separate * 1000)
    routes.push({
      pickup: a.pickup,
      batch_id: b ? a.batch_id : null,
      distance_m,
      separate_m,
      estimated_saved_m: separate_m - distance_m,
      stops: group.map((order, index) => ({
        order_id: order._id,
        sequence: index + 1,
        status: order.status,
        location: order.delivery_location,
        surge: order.surge,
        queue_depth: order.queueDepth
      }))
    })
  }
  return { rider_id: riderId, load: orders.length, routes }
}

export async function snapshot(db, order) {
  // Only the rider can read both stops. Customers get just their own ETA.
  const data = {
    order_id: order._id,
    status: order.status,
    paid: order.paid,
    rider_id: order.rider_id,
    location: null,
    eta_seconds: order.status === 'DELIVERED' ? 0 : null,
    batched: false,
    stops_before: 0,
    version: order.history.length,
    updated_at: order.updated_at
  }
  if (!order.rider_id || !active.includes(order.status)) return data
  const rider = await db.riders.findOne({ _id: order.rider_id })
  if (!rider || Date.now() - rider.seenAt.getTime() >= OFFLINE_MS) return data

  data.location = riderLocation(rider)
  let partner = null
  if (order.batch_id) {
    partner = await db.orders.findOne({
      batch_id: order.batch_id,
      _id: { $ne: order._id },
      status: { $in: active }
    })
  }
  data.batched = Boolean(partner)

  let from = data.location
  let km = 0
  let extraSeconds = 0
  if (order.status === 'READY' || partner?.status === 'READY') {
    km += distanceKm(from, order.pickup)
    from = order.pickup
    extraSeconds += 120
  }
  if (partner && firstStop(partner, order) < 0) {
    km += distanceKm(from, partner.delivery_location)
    from = partner.delivery_location
    data.stops_before = 1
    extraSeconds += 60
  }
  km += distanceKm(from, order.delivery_location)
  // 20% road detour, 24 km/h average. This is an estimate.
  data.eta_seconds = Math.ceil(((km * 1.2) / 24) * 3600) + extraSeconds
  return data
}

// SSE and Socket.IO use exactly the same authorized snapshot.
// Read only while subscribed. Skip repeats and replay any missed status changes.
export async function subscribe(db, user, orderId, send, finish) {
  allow(user, 'customer', 'admin')
  let order = await readOrder(db, orderId, user)
  let last = ''
  let version = 0
  let stopped = false
  let timer

  function stop() {
    stopped = true
    clearTimeout(timer)
  }

  async function tick() {
    if (stopped) return
    try {
      if (Date.now() >= user.exp * 1000) return finish()
      if (version) order = await readOrder(db, orderId, user)
      const data = await snapshot(db, order)
      if (stopped) return
      if (version) {
        for (let i = version; i < order.history.length - 1; i++) {
          send('status', { ...order.history[i], order_id: orderId, version: i + 1 })
        }
      }
      version = data.version
      const current = JSON.stringify(data)
      if (last !== current) {
        send('tracking', data)
        last = current
      }
      if (['DELIVERED', 'CANCELLED'].includes(data.status)) return finish()
      timer = setTimeout(tick, 650)
    } catch {
      finish()
    }
  }

  tick()
  return stop
}
