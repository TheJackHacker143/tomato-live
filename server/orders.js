import { randomUUID } from 'node:crypto'
import { check, validate, id, integer, coordinates } from './validation.js'
import { transaction } from './database.js'
import { allow } from './auth.js'

// What the client is allowed to see. Never send internal offers or queue fields.
export function publicOrder(order) {
  return {
    id: order._id,
    customer_id: order.customer_id,
    restaurant_id: order.restaurant_id,
    rider_id: order.rider_id,
    status: order.status,
    total: order.total,
    paid: order.paid,
    items: order.items,
    delivery_location: order.delivery_location,
    created_at: order.created_at,
    updated_at: order.updated_at,
    version: order.history.length
  }
}

export async function readOrder(db, orderId, user, session) {
  const order = await db.orders.findOne({ _id: id(orderId) }, { session })
  check(order, 404, 'ORDER_NOT_FOUND', 'Order not found')
  const owners = {
    customer: order.customer_id,
    restaurant: order.restaurant_id,
    rider: order.rider_id
  }
  check(
    user.role === 'admin' || owners[user.role] === user.sub,
    403,
    'FORBIDDEN',
    'This order belongs to another account'
  )
  return order
}

function calculateBill(input) {
  const lines = input.items ?? []
  validate(Array.isArray(lines) && lines.length <= 100, 'Expected 0 to 100 items')
  const items = []
  let sum = 0

  for (const item of lines) {
    const name = item?.name ?? item?.item_id ?? item?.id
    validate(
      ['string', 'number'].includes(typeof name) &&
        String(name).trim() &&
        String(name).length <= 120,
      'Missing or invalid item name'
    )
    const quantity = integer(item.quantity ?? item.qty, 1, 1000, 'quantity')
    const price = integer(item.unit_price ?? item.price, 0, 100000000, 'unit_price')
    sum += quantity * price
    items.push({ name: String(name), quantity, unit_price: price })
  }

  const total = integer(input.total ?? input.amount ?? sum, 1, 100000000, 'total')
  validate(items.length === 0 || total === sum, 'Items and total do not match')
  return { items, total }
}

export async function placeOrder(db, user, key, input) {
  allow(user, 'customer')
  validate(typeof key === 'string' && /^[!-~]{1,128}$/.test(key), 'Idempotency-Key is required')
  validate(
    input.customer_id === undefined || input.customer_id === user.sub,
    'Customer ID mismatch'
  )

  const customer = await db.actors.findOne({ _id: user.sub, role: 'customer' })
  check(customer, 404, 'CUSTOMER_NOT_FOUND', 'Customer not found')
  const restaurant = await db.actors.findOne({
    _id: id(input.restaurant_id, 'restaurant_id'),
    role: 'restaurant',
    pool: customer.pool
  })
  check(restaurant, 400, 'INVALID_RESTAURANT', 'Unknown restaurant')

  const { items, total } = calculateBill(input)
  const destination = coordinates(
    input.delivery_location ??
      input.dropoff ??
      input.delivery ??
      input.drop_location ??
      customer.location
  )
  const request = JSON.stringify([restaurant._id, items, total, destination])
  const now = Date.now()
  const order = {
    _id: randomUUID(),
    customer_id: user.sub,
    restaurant_id: restaurant._id,
    pool: customer.pool,
    pickup: restaurant.location,
    delivery_location: destination,
    items,
    total,
    key,
    request,
    status: 'PLACED',
    paid: false,
    rider_id: null,
    created_at: now,
    updated_at: now,
    history: [{ event: 'PLACED', status: 'PLACED', at: now }]
  }

  // Same customer aur same key = sirf ek order. The unique index handles races.
  try {
    await db.orders.insertOne(order)
    return { status: 201, order: publicOrder(order) }
  } catch (error) {
    if (error.code !== 11000) throw error
    const previous = await db.orders.findOne({ customer_id: user.sub, key })
    check(
      previous?.request === request,
      409,
      'KEY_REUSED',
      'Key already used for a different order'
    )
    return { status: 200, order: publicOrder(previous) }
  }
}

const nextStep = {
  PLACED: { status: 'ACCEPTED', role: 'restaurant' },
  ACCEPTED: { status: 'READY', role: 'restaurant' },
  READY: { status: 'PICKED_UP', role: 'rider' },
  PICKED_UP: { status: 'DELIVERED', role: 'rider' }
}

function checkTransition(order, user, target) {
  if (target === 'CANCELLED') {
    allow(user, 'customer', 'restaurant', 'admin')
    check(
      ['PLACED', 'ACCEPTED', 'READY'].includes(order.status),
      409,
      'ILLEGAL_TRANSITION',
      'Cancellation is only possible before pickup'
    )
    return
  }
  const step = nextStep[order.status]
  check(step && step.status === target, 409, 'ILLEGAL_TRANSITION', 'Invalid order status change')
  allow(user, step.role)
  check(order.paid, 409, 'PAYMENT_REQUIRED', 'Waiting for verified payment')
}

export async function changeStatus(db, user, orderId, target) {
  validate(typeof target === 'string', 'Provide a status')
  return transaction(db, async (session) => {
    const order = await readOrder(db, orderId, user, session)
    checkTransition(order, user, target)
    const now = Date.now()
    const update = {
      $set: { status: target, updated_at: now },
      $push: { history: { event: target, status: target, at: now } }
    }

    // READY sirf queue mein daalta hai. Background worker rider select karega.
    if (target === 'READY') update.$set.nextAttempt = new Date(now)

    if (target === 'CANCELLED' || target === 'DELIVERED') {
      const riderId = order.rider_id ?? order.offer?.rider_id
      if (riderId) {
        await db.riders.updateOne({ _id: riderId }, { $pull: { slots: orderId } }, { session })
      }
      update.$unset = { offer: '', nextAttempt: '' }
    }

    const changed = await db.orders.findOneAndUpdate(
      { _id: orderId, status: order.status },
      update,
      { session, returnDocument: 'after' }
    )
    check(changed, 409, 'CONCURRENT_CHANGE', 'Order changed. Reload and try again.')
    return publicOrder(changed)
  })
}
