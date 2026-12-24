import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { check, validate, id, integer, ApiError } from './validation.js'
import { readOrder } from './orders.js'
import { transaction } from './database.js'
import { allow } from './auth.js'

// HMAC exact bytes par banta hai. JSON.stringify after parsing can change whitespace.
function signature(timestamp, rawBody) {
  return createHmac('sha256', process.env.WEBHOOK_SECRET)
    .update(timestamp + '.')
    .update(rawBody)
    .digest()
}

export async function processPayment(db, rawBody, header) {
  const match = /^t=(\d{1,12}),\s*v1=([a-f0-9]{64})$/i.exec(header || '')
  check(match && Buffer.isBuffer(rawBody), 401, 'BAD_SIGNATURE', 'Invalid signature')
  const [, timestamp, hex] = match
  const age = Math.abs(Date.now() / 1000 - Number(timestamp))
  check(
    age <= 300 && timingSafeEqual(signature(timestamp, rawBody), Buffer.from(hex, 'hex')),
    401,
    'BAD_SIGNATURE',
    'Invalid or stale signature'
  )

  let event
  try {
    event = JSON.parse(rawBody.toString('utf8'))
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Invalid webhook body')
  }
  validate(event?.type === 'payment.succeeded', 'Unsupported payment event')
  const eventId = id(event.id, 'event id')
  const orderId = id(event.data?.order_id, 'order_id')
  const amount = integer(event.data.amount, 1, 100000000, 'amount')

  try {
    return await transaction(db, async (session) => {
      const at = Date.now()
      // Both the event ID and the order ID are unique.
      await db.payments.insertOne({ _id: eventId, order_id: orderId, amount, at }, { session })
      const result = await db.orders.updateOne(
        { _id: orderId, status: 'PLACED', paid: false, total: amount },
        {
          $set: { paid: true, updated_at: at },
          $push: { history: { event: 'PAID', status: 'PLACED', at } }
        },
        { session }
      )
      // Throwing here also rolls back the payment insert.
      check(result.modifiedCount === 1, 409, 'PAYMENT_CONFLICT', 'Order or amount is not payable')
      return { id: eventId, order_id: orderId, paid: true }
    })
  } catch (error) {
    if (error.code === 11000)
      throw new ApiError(409, 'PAYMENT_CONFLICT', 'Payment already processed')
    throw error
  }
}

// Only the isolated React demo can use this provider. Evaluation orders need a real signature.
export async function payDemoOrder(db, user, orderId) {
  allow(user, 'customer')
  const order = await readOrder(db, orderId, user)
  check(order.pool !== 'eval', 403, 'FORBIDDEN', 'Demo orders only')
  const data = { order_id: orderId, amount: order.total }
  const body = Buffer.from(JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data }))
  const timestamp = Math.floor(Date.now() / 1000)
  const header = 't=' + timestamp + ',v1=' + signature(timestamp, body).toString('hex')
  return processPayment(db, body, header)
}
