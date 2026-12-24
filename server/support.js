import { allow } from './auth.js'
import { validate, id } from './validation.js'
import { readOrder } from './orders.js'
import { snapshot } from './tracking.js'
import { examples, messages } from './phrases.js'

function words(text) {
  return text.toLowerCase().match(/[a-z]+/g) || []
}

// Tiny Naive Bayes classifier. It decides only what the customer is asking.
// Status kabhi message se nahi aata. We read it from the customer's order.
const locationWords = words(examples.location.join(' '))
const delayWords = words(examples.delay.join(' '))
const vocabulary = new Set([...locationWords, ...delayWords])

export function intent(question) {
  function score(samples) {
    let result = 0
    for (const token of words(question)) {
      if (!vocabulary.has(token)) continue
      const count = samples.filter((word) => word === token).length
      // Add one so a missing word cannot make the whole score zero.
      const probability = (count + 1) / (samples.length + vocabulary.size)
      result += Math.log(probability)
    }
    return result
  }
  return score(delayWords) > score(locationWords) ? 'delay' : 'location'
}

export function classifyDelay(order, location, now = Date.now()) {
  const age = now - order.updated_at
  if (['CANCELLED', 'DELIVERED'].includes(order.status)) return 'CLOSED'
  if (!order.paid) return 'PAYMENT_PENDING'
  if (order.status === 'PLACED' && age >= 300000) return 'RESTAURANT_CONFIRMATION'
  if (order.status === 'ACCEPTED' && age >= 1200000) return 'PREPARATION'
  if (order.rider_id && !location) return 'LOCATION_STALE'
  if (order.status === 'READY' && !order.rider_id && age >= 30000) return 'WAITING_FOR_RIDER'
  if (order.status === 'READY' && order.rider_id && age >= 600000) return 'PICKUP_PENDING'
  if (order.status === 'PICKED_UP' && age >= 1800000) return 'LONG_TRANSIT'
  return 'NO_CONFIRMED_DELAY'
}

export async function ask(db, user, input) {
  allow(user, 'customer', 'admin')
  const question = input.question ?? input.message
  validate(
    typeof question === 'string' && question.trim() && question.length <= 500,
    'Provide a question up to 500 characters'
  )
  const orderId = id(input.order_id, 'order_id')
  const kind = intent(question)

  const tools = {
    get_order: () => readOrder(db, orderId, user),
    get_tracking: (order) => snapshot(db, order),
    classify_delay: (order, tracking) => classifyDelay(order, tracking.location)
  }
  const tool_calls = []
  async function call(name, ...args) {
    const result = await tools[name](...args)
    tool_calls.push({ name, arguments: { order_id: orderId } })
    return result
  }

  const order = await call('get_order')
  const tracking = await call('get_tracking', order)
  const reason = await call('classify_delay', order, tracking)
  const location = tracking.location
  let answer = 'Order status is ' + order.status + '.'
  if (location) {
    answer +=
      ' Rider last seen at ' + location.lat.toFixed(5) + ', ' + location.lng.toFixed(5) + '.'
    if (tracking.stops_before) answer += ' There is one delivery before yours.'
    answer += ' Estimated arrival in ' + Math.ceil(tracking.eta_seconds / 60) + ' min.'
  } else if (reason !== 'CLOSED') {
    answer += order.rider_id ? ' No fresh rider location.' : ' No rider assigned yet.'
  }
  if (kind === 'delay' || !order.paid) answer += ' ' + messages[reason]

  return {
    answer,
    status: order.status,
    intent: kind,
    delay_reason: reason,
    tool_calls,
    tracking,
    evidence: { order_version: order.history.length, observed_at: Date.now() }
  }
}
