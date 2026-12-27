import { createApi } from './api.js'

// The demo sends simulated GPS pings. All assignments and ETAs come from the API.
export const points = [
  [115, 292],
  [244, 292],
  [325, 211],
  [466, 211],
  [574, 103],
  [685, 103]
]
function gps(index) {
  const [x, y] = points[index]
  return { lat: 20.2961 + (292 - y) / 22000, lng: 85.8245 + (x - 244) / 20600 }
}

function stepFor(location) {
  return points.findIndex((point, index) => {
    const expected = gps(index)
    return (
      Math.abs(expected.lat - location.lat) < 0.00001 &&
      Math.abs(expected.lng - location.lng) < 0.00001
    )
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForOffers(getOffers) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const { offers } = await getOffers()
    if (offers.length === 2) return offers
    await sleep(350)
  }
  throw Error('No pair of offers received. Please retry.')
}

export async function runDemo(update, log, base = '') {
  const request = createApi(log, base)
  const actors = await request('demo', null, {})
  const customer = actors.customers[0]
  const shop = actors.restaurants[0]
  const rider = actors.riders[0]
  const riderPath = 'riders/' + rider.id

  function ping(step) {
    return request(riderPath + '/location', rider, gps(step))
  }
  function status(order, actor, next) {
    return request('orders/' + order.id + '/status', actor, { status: next })
  }
  async function buy(total, stop) {
    const body = { restaurant_id: shop.id, total, delivery_location: gps(stop) }
    const order = await request('orders', customer, body, { key: crypto.randomUUID() })
    await request('demo/pay', customer, { order_id: order.id })
    return order
  }

  await ping(0)
  const a = await buy(12500, 3)
  const b = await buy(18500, 5)
  update({ stage: 1, support: { customer, orderId: b.id } })

  let delivered = false
  const stream = new AbortController()
  const follow = trackOrder(base, b.id, customer.token, stream.signal, (data) => {
    log({ method: 'LIVE', path: 'orders/:id/track', code: data.status, data })
    const change = { connected: true, eta: data.eta_seconds, latest: data }
    if (data.location) change.step = Math.max(0, stepFor(data.location))
    if (data.status === 'DELIVERED') delivered = true
    update(change)
  }).catch(() => update({ connected: false }))

  try {
    for (const order of [a, b]) {
      await status(order, shop, 'ACCEPTED')
      await status(order, shop, 'READY')
    }
    const offers = await waitForOffers(() => request(riderPath + '/offers', rider))
    update({ stage: 2 })
    await sleep(650)

    // Four requests race for the same offer. A single write should win.
    function accept(offer) {
      return request(riderPath + '/offers/' + offer.offer_id + '/accept', rider, {}, { race: true })
    }
    const first = offers[0]
    const codes = await Promise.all([accept(first), accept(first), accept(first), accept(first)])
    if (codes.sort().join() !== '200,409,409,409') throw Error('Unexpected accept results')
    if ((await accept(offers[1])) !== 200) throw Error('Second assignment failed')
    update({ stage: 3, load: 2 })
    const { routes } = await request(riderPath + '/route', rider)
    if (routes.length !== 1 || routes[0].stops.length !== 2) throw Error('Expected a shared trip')
    update({ saved: routes[0].estimated_saved_m })

    // React moves the bike only when the server pushes its coordinates back.
    for (let step = 1; step <= 5; step++) {
      await sleep(1450)
      await ping(step)
      if (step === 1) {
        await status(a, rider, 'PICKED_UP')
        await status(b, rider, 'PICKED_UP')
        update({ stage: 4 })
      }
      if (step === 3) {
        await status(a, rider, 'DELIVERED')
        update({ load: 1 })
      }
    }
    await sleep(1200)
    await status(b, rider, 'DELIVERED')
    update({ load: 0 })
    for (const order of [a, b]) {
      const { events } = await request('orders/' + order.id + '/timeline', customer)
      const expected = 'PLACED,PAID,ACCEPTED,READY,ASSIGNED,PICKED_UP,DELIVERED'
      if (events.map((item) => item.event).join() !== expected)
        throw Error('Incomplete order history')
    }
    for (let i = 0; i < 30 && !delivered; i++) await sleep(150)
    if (!delivered) throw Error('Delivery recorded. The live connection was interrupted.')
    update({ stage: 5, connected: false })
  } finally {
    stream.abort()
    await follow
  }
}

// Browser EventSource cannot send our JWT. Fetch lets us authorize and parse SSE frames.
async function trackOrder(base, id, token, signal, onUpdate) {
  while (!signal.aborted) {
    try {
      const response = await fetch(base + '/api/orders/' + id + '/track', {
        headers: { Authorization: 'Bearer ' + token },
        signal
      })
      if (!response.ok) throw Error('Tracking unavailable')
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      while (!signal.aborted) {
        const { value, done } = await reader.read()
        if (done) break
        const frames = (buffer + value).split('\n\n')
        buffer = frames.pop()
        for (const frame of frames) {
          if (!frame.includes('event: tracking')) continue
          const data = JSON.parse(
            frame
              .split('\n')
              .find((line) => line.startsWith('data: '))
              .slice(6)
          )
          onUpdate(data)
          if (['DELIVERED', 'CANCELLED'].includes(data.status)) {
            await reader.cancel()
            return
          }
        }
      }
    } catch (e) {
      if (signal.aborted) return
    }
    await sleep(600)
  }
}
