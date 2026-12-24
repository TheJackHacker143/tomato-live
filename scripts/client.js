import { createHmac, randomUUID } from 'node:crypto'

export function webhook(secret, order, id = randomUUID(), t = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify({
    id,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total }
  })
  const signature = createHmac('sha256', secret)
    .update(t + '.' + body)
    .digest('hex')
  return { body, headers: { 'X-Signature': 't=' + t + ',v1=' + signature } }
}
export function client(base, secret, transport = fetch) {
  async function send(path, actor, body, options = {}) {
    const headers = {
      ...(actor && { Authorization: 'Bearer ' + actor.token }),
      'Content-Type': 'application/json',
      ...options.headers
    }
    const res = await transport(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    })
    const value = await res.json()
    if (options.raw) return { code: res.status, value }
    if (!res.ok) throw new Error([path, res.status, JSON.stringify(value)].join(' '))
    return value
  }
  return {
    send,
    seed: (riders, restaurants, customers, capacity = 2) =>
      send('/api/eval/actors', null, {
        riders,
        restaurants,
        customers,
        rider_capacity: capacity,
        near: { lat: 20.2961, lng: 85.8245 }
      }),
    place: (customer, shop, key = randomUUID(), data = {}) =>
      send(
        '/api/orders',
        customer,
        { restaurant_id: shop.id, total: 12500, ...data },
        { headers: { 'Idempotency-Key': key } }
      ),
    pay: (order, eventId) => {
      const signed = webhook(secret, order, eventId)
      return send('/api/payments/webhook', null, signed.body, signed)
    },
    status: (order, user, status) => send('/api/orders/' + order.id + '/status', user, { status }),
    ping: (rider, location) => send('/api/riders/' + rider.id + '/location', rider, location),
    inbox: async (rider) => (await send('/api/riders/' + rider.id + '/offers', rider)).offers,
    accept: (rider, offer, raw = false) =>
      send('/api/riders/' + rider.id + '/offers/' + offer.offer_id + '/accept', rider, {}, { raw }),
    get: (order, user) => send('/api/orders/' + order.id, user)
  }
}
