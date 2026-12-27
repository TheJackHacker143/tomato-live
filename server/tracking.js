import { travel } from './routes.js'

export function snapshot(o, now = Date.now()) {
  const done = ['DELIVERED', 'CANCELLED'].includes(o.status)
  const fresh = o.rider_id && now - o.seen_at < 60000 && !done
  const location = fresh ? { lat: o.lat, lng: o.lng, seen_at: o.seen_at } : null
  const plan = o.rider_id && !done ? travel(o) : { batched: false, stops_before: 0 }
  const eta_seconds = o.status === 'DELIVERED' ? 0 : fresh ? plan.seconds : null
  return {
    order_id: o.id,
    status: o.status,
    paid: o.paid_at !== null,
    version: o.version,
    rider_id: o.rider_id,
    location,
    eta_seconds,
    batched: plan.batched,
    stops_before: plan.stops_before,
    updated_at: o.updated_at
  }
}
