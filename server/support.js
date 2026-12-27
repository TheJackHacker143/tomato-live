import { intent } from './phrases.js'
import { sql, validate, identifier } from './validation.js'
import { readOrder } from './orders.js'
import { snapshot } from './tracking.js'

export function classifyDelay(o, now = Date.now()) {
  const age = now - o.updated_at
  if (o.status === 'CANCELLED' || o.status === 'DELIVERED') return 'CLOSED'
  if (o.status === 'PLACED' && o.paid_at === null) return 'PAYMENT_PENDING'
  if (o.status === 'PLACED' && age >= 300000) return 'RESTAURANT_CONFIRMATION'
  if (o.status === 'ACCEPTED' && age >= 1200000) return 'PREPARATION'
  if (o.rider_id && now - o.seen_at >= 60000) return 'LOCATION_STALE'
  if (o.status === 'READY' && !o.rider_id && age >= 30000) return 'WAITING_FOR_RIDER'
  if (o.status === 'READY' && o.rider_id && age >= 600000) return 'PICKUP_PENDING'
  if (o.status === 'PICKED_UP' && age >= 1800000) return 'LONG_TRANSIT'
  return 'NO_CONFIRMED_DELAY'
}
const messages = {
  CLOSED: 'This order is closed.',
  PAYMENT_PENDING: 'Payment has not been confirmed.',
  RESTAURANT_CONFIRMATION: 'The restaurant has not yet accepted the paid order.',
  PREPARATION: 'The restaurant has not marked it ready after 20 minutes.',
  LOCATION_STALE: 'The last rider ping is at least a minute old.',
  WAITING_FOR_RIDER: 'The order has been ready for at least 30 seconds with no rider assigned.',
  PICKUP_PENDING: 'Pickup is still pending at least 10 minutes after assignment.',
  LONG_TRANSIT: 'It has been in transit for at least 30 minutes. The cause is unknown.',
  NO_CONFIRMED_DELAY: 'There is no confirmed delay in the order data.'
}
export async function ask(db, user, b) {
  const question = b.question ?? b.message
  validate(
    typeof question === 'string' && question.trim() && question.length <= 500,
    'Provide a question up to 500 characters'
  )
  const id = identifier(b.order_id, 'order_id')
  const kind = intent(question)
  const tools = {
    get_order: () => readOrder(db, id, user),
    get_tracking: (order) => snapshot(order),
    classify_delay: (order) => classifyDelay(order)
  }
  const tool_calls = []
  async function call(name, order) {
    const result = await tools[name](order)
    tool_calls.push({ name, arguments: { order_id: id } })
    return result
  }
  const order = await call('get_order')
  const tracking = await call('get_tracking', order)
  const reason = await call('classify_delay', order)
  const loc = tracking.location
  const where = loc
    ? ' Rider last seen at ' + loc.lat.toFixed(5) + ', ' + loc.lng.toFixed(5) + '.'
    : ['CANCELLED', 'DELIVERED'].includes(order.status)
      ? ''
      : order.rider_id
        ? ' No fresh rider location.'
        : ' No rider assigned yet.'
  const eta = loc ? ' Estimated arrival in ' + Math.ceil(tracking.eta_seconds / 60) + ' min.' : ''
  const batch = tracking.stops_before ? ' There is one delivery before yours.' : ''
  const why = kind === 'delay' || reason === 'PAYMENT_PENDING' ? ' ' + messages[reason] : ''
  return {
    answer: 'Order status is ' + order.status + '.' + where + batch + eta + why,
    intent: kind,
    status: order.status,
    delay_reason: reason,
    tracking,
    tool_calls,
    evidence: {
      order_version: order.version,
      status_updated_at: order.updated_at,
      last_ping_at: order.seen_at,
      observed_at: Date.now()
    }
  }
}
export async function ops(db) {
  const rows = await sql(
    db,
    `SELECT o.id,o.status,o.updated_at,o.paid_at,o.rider_id,p.seen_at
    FROM orders o LEFT JOIN positions p ON p.rider_id=o.rider_id
    WHERE o.status NOT IN ('CANCELLED','DELIVERED') ORDER BY o.updated_at LIMIT 500`
  ).all()
  return {
    orders: rows.results.map((o) => ({
      id: o.id,
      status: o.status,
      delay_reason: classifyDelay(o)
    }))
  }
}
