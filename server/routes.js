import { km } from './geo.js'
import { NOW, sql, uuid } from './validation.js'

// Pair only READY, unpaired orders from one kitchen. The two column names record
// acceptance order, not navigation order. The route is computed from the pickup.
export function pairOrders(db, orderId, riderId) {
  return sql(
    db,
    `INSERT INTO batches(id,rider_id,first_order,second_order,created_at)
    SELECT ?,n.rider_id,p.id,n.id,${NOW}
    FROM orders n JOIN orders p ON p.rider_id=n.rider_id
    WHERE n.id=? AND n.rider_id=? AND n.id<>p.id
      AND EXISTS(SELECT 1 FROM offers f WHERE f.order_id=n.id AND f.rider_id=n.rider_id AND f.state='PENDING')
      AND p.restaurant_id=n.restaurant_id AND n.status='READY' AND p.status='READY'
      AND abs(n.drop_lat-p.drop_lat)<=0.015 AND abs(n.drop_lng-p.drop_lng)<=0.015
      AND NOT EXISTS(SELECT 1 FROM batches b WHERE b.first_order IN (n.id,p.id)
        OR b.second_order IN (n.id,p.id))
    ORDER BY p.assigned_at,p.id LIMIT 1`,
    uuid(),
    orderId,
    riderId
  )
}
const deliveryPoint = (o) => ({ lat: o.drop_lat, lng: o.drop_lng })
const pickupPoint = (o) => ({ lat: o.pickup_lat, lng: o.pickup_lng })
const inTransit = (status) => status === 'READY' || status === 'PICKED_UP'
export function compareStops(origin, a, b) {
  const difference = km(origin, deliveryPoint(a)) - km(origin, deliveryPoint(b))
  return difference || a.id.localeCompare(b.id)
}
export function travel(o) {
  const start = pickupPoint(o)
  const dest = deliveryPoint(o)
  const other = { id: o.partner_id, drop_lat: o.partner_lat, drop_lng: o.partner_lng }
  const paired = Boolean(o.batch_id && inTransit(o.partner_status) && inTransit(o.status))
  const before = paired && compareStops(start, other, o) < 0
  const pickup = o.status === 'READY' || (paired && o.partner_status === 'READY')
  const from = pickup || o.lat === null ? start : o
  const remaining = before
    ? km(from, deliveryPoint(other)) + km(deliveryPoint(other), dest)
    : km(from, dest)
  const total = (pickup ? km(o, start) : 0) + remaining
  return {
    batched: paired,
    stops_before: before ? 1 : 0,
    seconds: Math.ceil(((total * 1.2) / 24) * 3600) + (pickup ? 120 : 0) + (before ? 60 : 0)
  }
}
export async function riderRoute(db, id) {
  const active = await sql(
    db,
    `SELECT o.id,o.restaurant_id,o.status,o.drop_lat,o.drop_lng,
      a.lat pickup_lat,a.lng pickup_lng,b.id batch_id,f.surge,f.queue_depth
    FROM orders o JOIN actors a ON o.restaurant_id=a.id
    JOIN offers f ON f.order_id=o.id AND f.state='ACCEPTED'
    LEFT JOIN batches b ON o.id=b.first_order OR o.id=b.second_order
    WHERE o.rider_id=? AND o.status IN ('READY','PICKED_UP')
    ORDER BY o.assigned_at,o.id`,
    id
  ).all()
  const groups = new Map()
  for (const row of active.results) {
    const group = row.batch_id || row.id
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(row)
  }
  const routes = []
  for (const orders of groups.values()) {
    const pickup = pickupPoint(orders[0])
    orders.sort((a, b) => compareStops(pickup, a, b))
    const stops = orders.map((o, i) => ({
      order_id: o.id,
      sequence: i + 1,
      status: o.status,
      location: deliveryPoint(o),
      surge: Boolean(o.surge),
      queue_depth: o.queue_depth
    }))
    const first = stops[0].location
    const paired = stops.length === 2
    // Same rider, same ending point. Separate trips require a return to the kitchen.
    const single = km(pickup, first)
    const together = single + (paired ? km(first, stops[1].location) : 0)
    const separate = paired ? single * 2 + km(pickup, stops[1].location) : single
    const distance_m = Math.round(together * 1000)
    const separate_m = Math.round(separate * 1000)
    routes.push({
      batch_id: paired ? orders[0].batch_id : null,
      pickup,
      stops,
      distance_m,
      separate_m,
      estimated_saved_m: separate_m - distance_m
    })
  }
  return { rider_id: id, load: active.results.length, routes }
}
export async function timeline(db, orderId) {
  const rows = await sql(
    db,
    `SELECT version,status,rider_id,paid,at FROM history
    WHERE order_id=? ORDER BY version`,
    orderId
  ).all()
  const events = rows.results.map((row, i, all) => {
    const prev = all[i - 1]
    let kind = row.status
    if (prev && !prev.paid && row.paid) kind = 'PAID'
    if (prev && !prev.rider_id && row.rider_id) kind = 'ASSIGNED'
    return { version: row.version, status: row.status, event: kind, at: row.at }
  })
  return { order_id: orderId, events }
}
