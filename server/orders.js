import {
  insertOnce,
  sql,
  NOW,
  check,
  validate,
  point,
  integer,
  identifier,
  uuid
} from './validation.js'
import { role } from './auth.js'

export const MAX_AMOUNT = 100000000
export function audit(db, id) {
  return sql(
    db,
    `${insertOnce(db)} INTO history(order_id,version,status,rider_id,paid,at)
    SELECT id,version,status,rider_id,paid_at IS NOT NULL,updated_at FROM orders WHERE id=?`,
    id
  )
}
export function visible(o) {
  const {
    id,
    status,
    total,
    restaurant_id,
    customer_id,
    rider_id,
    created_at,
    updated_at,
    version
  } = o
  return {
    id,
    status,
    total,
    restaurant_id,
    customer_id,
    rider_id,
    created_at,
    updated_at,
    version,
    paid: o.paid_at !== null,
    items: JSON.parse(o.items),
    delivery_location: { lat: o.drop_lat, lng: o.drop_lng }
  }
}
export async function readOrder(db, id, user) {
  const o = await sql(
    db,
    `SELECT o.*,a.lat AS pickup_lat,a.lng AS pickup_lng,
    p.lat,p.lng,p.seen_at,p.seq,b.id batch_id,partner.id partner_id,
    partner.drop_lat partner_lat,partner.drop_lng partner_lng,partner.status partner_status
    FROM orders o JOIN actors a ON a.id=o.restaurant_id
    LEFT JOIN positions p ON p.rider_id=o.rider_id
    LEFT JOIN batches b ON o.id=b.first_order OR o.id=b.second_order
    LEFT JOIN orders partner ON partner.id=CASE WHEN b.first_order=o.id THEN b.second_order ELSE b.first_order END
    WHERE o.id=?`,
    id
  ).first()
  check(o, 404, 'ORDER_NOT_FOUND', 'Order not found')
  const owner = { customer: o.customer_id, rider: o.rider_id, restaurant: o.restaurant_id }
  check(
    user.role === 'admin' || owner[user.role] === user.sub,
    403,
    'FORBIDDEN',
    'Order belongs to another actor'
  )
  return o
}
function basket(b) {
  const list = b.items ?? []
  validate(Array.isArray(list) && list.length <= 100, 'items must be an array of at most 100 lines')
  let sum = 0
  const items = list.map((item) => {
    validate(item && typeof item === 'object' && !Array.isArray(item), 'Invalid item')
    const name = item.name ?? item.item_id ?? item.id
    validate(
      ['string', 'number'].includes(typeof name) &&
        String(name).trim().length > 0 &&
        String(name).length <= 120,
      'Provide an item name or item_id'
    )
    const quantity = integer(item.quantity ?? item.qty, 1, 1000, 'quantity')
    const price = integer(item.unit_price ?? item.price, 0, MAX_AMOUNT, 'unit_price')
    sum += quantity * price
    return { name: String(name), quantity, unit_price: price }
  })
  const total = integer(b.total ?? b.amount ?? sum, 1, MAX_AMOUNT, 'total')
  validate(!items.length || sum === total, 'Items do not add up to total')
  return { items, total }
}
export async function createOrder(db, user, key, b) {
  role(user, 'customer')
  validate(
    typeof key === 'string' && /^[!-~]{1,128}$/.test(key),
    'Supply an Idempotency-Key header'
  )
  validate(!b.customer_id || b.customer_id === user.sub, 'customer_id must match token')
  const restaurant = identifier(b.restaurant_id, 'restaurant_id')
  const { items, total } = basket(b)
  const dest = b.delivery_location ?? b.dropoff ?? b.delivery ?? b.drop_location
  const customer = await sql(
    db,
    `SELECT c.lat,c.lng FROM actors c JOIN actors r ON r.realm=c.realm
    WHERE c.id=? AND c.role='customer' AND r.id=? AND r.role='restaurant'`,
    user.sub,
    restaurant
  ).first()
  validate(customer, 'Invalid restaurant or customer')
  const drop = point(dest ?? customer)
  const normalized = JSON.stringify([restaurant, items, total, drop])
  const id = uuid()
  const [, , result] = await db.batch([
    sql(
      db,
      `${insertOnce(db)} INTO orders(id,customer_id,restaurant_id,total,status,created_at,updated_at,
      drop_lat,drop_lng,items,idem_key,request_body) VALUES(?,?,?,?,'PLACED',${NOW},${NOW},?,?,?,?,?)`,
      id,
      user.sub,
      restaurant,
      total,
      drop.lat,
      drop.lng,
      JSON.stringify(items),
      key,
      normalized
    ),
    audit(db, id),
    sql(db, 'SELECT * FROM orders WHERE customer_id=? AND idem_key=?', user.sub, key)
  ])
  const o = result.results[0]
  check(o.request_body === normalized, 409, 'KEY_REUSED', 'Key already used for another order')
  return { data: visible(o), status: o.id === id ? 201 : 200 }
}
export async function payment(db, b) {
  const event = identifier(b.id, 'event id')
  validate(b.type === 'payment.succeeded', 'Unsupported event type')
  const id = identifier(b.data?.order_id, 'order_id')
  const amount = integer(b.data.amount, 1, MAX_AMOUNT, 'amount')
  // Lock the order first on MySQL so that cancellation cannot split the payment writes.
  const locks =
    db.kind === 'mysql' ? [sql(db, 'SELECT id FROM orders WHERE id=? FOR UPDATE', id)] : []
  const [insert, update] = (
    await db.batch([
      ...locks,
      sql(
        db,
        `${insertOnce(db)} INTO payments(id,order_id,amount,received_at)
      SELECT ?,id,total,${NOW} FROM orders WHERE id=? AND status='PLACED' AND paid_at IS NULL AND total=?
`,
        event,
        id,
        amount
      ),
      sql(
        db,
        `UPDATE orders SET paid_at=${NOW},updated_at=${NOW},version=version+1
      WHERE id=? AND paid_at IS NULL AND status='PLACED' AND total=?
      AND EXISTS(SELECT 1 FROM payments WHERE order_id=? AND id=?)`,
        id,
        amount,
        id,
        event
      ),
      audit(db, id)
    ])
  ).slice(locks.length)
  check(
    insert.meta.changes && update.meta.changes,
    409,
    'PAYMENT_CONFLICT',
    'Duplicate event or order not payable at this amount'
  )
  return { id: event, order_id: id, paid: true }
}
const transitions = {
  ACCEPTED: ['PLACED', 'restaurant'],
  READY: ['ACCEPTED', 'restaurant'],
  PICKED_UP: ['READY', 'rider'],
  DELIVERED: ['PICKED_UP', 'rider']
}
export async function transition(db, user, id, b) {
  const next = b.status
  validate(
    typeof next === 'string' && (next === 'CANCELLED' || Object.hasOwn(transitions, next)),
    'Unknown target status'
  )
  const o = await readOrder(db, id, user)
  if (next === 'CANCELLED') {
    role(user, 'restaurant', 'customer', 'admin')
    check(
      ['PLACED', 'ACCEPTED', 'READY'].includes(o.status),
      409,
      'ILLEGAL_TRANSITION',
      'Cannot cancel at this stage'
    )
  } else {
    const [from, who] = transitions[next]
    role(user, who)
    check(o.status === from, 409, 'ILLEGAL_TRANSITION', 'Expected ' + from)
    check(o.paid_at !== null, 409, 'PAYMENT_REQUIRED', 'Payment has not succeeded')
  }
  // Optimistic concurrency check also protects against a cancellation racing a pickup.
  const ops = [
    sql(
      db,
      `UPDATE orders SET status=?,updated_at=${NOW},version=version+1
    WHERE id=? AND version=? AND status=?`,
      next,
      id,
      o.version,
      o.status
    ),
    audit(db, id)
  ]
  if (next === 'READY')
    ops.push(
      sql(
        db,
        `${insertOnce(db)} INTO jobs(order_id,due_at)
    SELECT id,${NOW} FROM orders WHERE id=? AND status='READY' AND rider_id IS NULL`,
        id
      )
    )
  if (next === 'CANCELLED') {
    ops.push(
      sql(
        db,
        `UPDATE offers SET state='CANCELLED' WHERE order_id=? AND state IN ('PENDING','ACCEPTED')
      AND EXISTS(SELECT 1 FROM orders WHERE id=? AND status='CANCELLED')`,
        id,
        id
      )
    )
    ops.push(
      sql(
        db,
        `DELETE FROM jobs WHERE order_id=? AND EXISTS(
      SELECT 1 FROM orders WHERE id=? AND status='CANCELLED')`,
        id,
        id
      )
    )
  }
  ops.push(sql(db, 'SELECT * FROM orders WHERE id=?', id))
  const results = await db.batch(ops)
  const changed = results[0]
  check(changed.meta.changes, 409, 'CONCURRENT_CHANGE', 'Order changed, reload it')
  return visible(results.at(-1).results[0])
}
