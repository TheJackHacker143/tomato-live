const str = { type: 'string' },
  num = { type: 'integer' }
const obj = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required
})
const arr = (items) => ({ type: 'array', items })
const ref = (name) => ({ $ref: '#/components/schemas/' + name })
const geo = obj({
  lat: { type: 'number', minimum: -90, maximum: 90 },
  lng: { type: 'number', minimum: -180, maximum: 180 }
})
const money = { ...num, minimum: 1, maximum: 100000000, description: 'INR in paise' }
const phases = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']
const actorSchema = obj({ id: str, token: str })
const line = obj({
  name: str,
  quantity: { ...num, minimum: 1 },
  unit_price: { ...num, minimum: 0 }
})
const nullableString = { ...str, nullable: true }
const trackingSchema = obj({
  order_id: str,
  status: { ...str, enum: phases },
  paid: { type: 'boolean' },
  location: { ...geo, nullable: true },
  batched: { type: 'boolean' },
  stops_before: num,
  eta_seconds: { ...num, nullable: true },
  rider_id: nullableString,
  version: num,
  updated_at: num
})
const schemas = {
  Point: geo,
  Actors: obj({
    riders: arr(obj({ id: str, token: str, capacity: num })),
    customers: arr(actorSchema),
    restaurants: arr(actorSchema)
  }),
  Order: obj({
    id: str,
    status: { ...str, enum: phases },
    total: money,
    customer_id: str,
    restaurant_id: str,
    rider_id: nullableString,
    paid: { type: 'boolean' },
    delivery_location: geo,
    items: arr(line),
    created_at: num,
    updated_at: num,
    version: num
  }),
  Tracking: trackingSchema,
  Error: obj({ error: obj({ code: str, message: str }) })
}
const counts = { ...num, minimum: 0, maximum: 500 }
const seedSchema = obj(
  {
    riders: counts,
    restaurants: counts,
    customers: counts,
    near: geo,
    rider_capacity: { ...num, minimum: 1, maximum: 10, default: 2 }
  },
  ['near']
)
const createSchema = obj(
  { restaurant_id: str, total: money, items: arr(line), delivery_location: geo },
  ['restaurant_id']
)
createSchema.anyOf = [{ required: ['total'] }, { required: ['items'] }]
const endpoints = [
  [
    'POST',
    '/api/eval/actors',
    'Create test actors',
    'Public · eval enabled',
    'Returns 24-hour JWTs. Riders start online at near. Request at least one actor. Up to 120 seed calls per minute per source.',
    seedSchema,
    {
      riders: 2,
      restaurants: 1,
      customers: 1,
      near: { lat: 20.2961, lng: 85.8245 },
      rider_capacity: 2
    },
    ref('Actors')
  ],
  [
    'POST',
    '/api/orders',
    'Place an order',
    'Customer',
    'Set Idempotency-Key to a unique value. Use total in paise, items, or both with matching amounts. The delivery point defaults to the customer location.',
    createSchema,
    {
      restaurant_id: 'restaurant-uuid',
      total: 12500,
      delivery_location: { lat: 20.3081, lng: 85.8365 }
    },
    ref('Order'),
    'Idempotency-Key'
  ],
  [
    'POST',
    '/api/payments/webhook',
    'Confirm a payment',
    'Signed webhook',
    'Sign the exact bytes of the timestamp, a dot and the raw JSON using HMAC-SHA256. Send X-Signature as t=<unix seconds>,v1=<hex>. Allowed clock skew is 300 seconds. Duplicate events return 409.',
    obj({
      id: str,
      type: { ...str, enum: ['payment.succeeded'] },
      data: obj({ order_id: str, amount: money })
    }),
    { id: 'evt_1', type: 'payment.succeeded', data: { order_id: 'order-uuid', amount: 12500 } },
    obj({ id: str, order_id: str, paid: { type: 'boolean' } }),
    'X-Signature'
  ],
  [
    'POST',
    '/api/orders/{id}/status',
    'Change order status',
    'Order participant',
    'Restaurant accepts a paid order and marks it READY. Assigned rider marks PICKED_UP then DELIVERED. Customer, restaurant or admin may cancel before pickup.',
    obj({ status: { ...str, enum: phases.slice(1) } }),
    { status: 'ACCEPTED' },
    ref('Order')
  ],
  [
    'GET',
    '/api/orders/{id}',
    'Read an order',
    'Order participant',
    'Returns the order, payment flag, current assignment, last fresh rider coordinates and ETA in seconds.',
    null,
    null,
    { allOf: [ref('Order'), obj({ tracking: ref('Tracking') })] }
  ],
  [
    'POST',
    '/api/riders/{id}/location',
    'Update rider position',
    'Rider',
    'Send a ping every five seconds. Server receipt time determines freshness. Riders are offline after 60 seconds.',
    geo,
    { lat: 20.302, lng: 85.831 },
    obj({
      rider_id: str,
      lat: { type: 'number' },
      lng: { type: 'number' },
      seen_at: num,
      seq: num,
      online: { type: 'boolean' }
    })
  ],
  [
    'GET',
    '/api/riders/{id}/offers',
    'List pending offers',
    'Rider',
    'Only fresh, unexpired reservations for this rider appear. Poll to see new offers.',
    null,
    null,
    obj({ offers: arr(obj({ offer_id: str, order_id: str })) })
  ],
  [
    'POST',
    '/api/riders/{id}/offers/{offerId}/accept',
    'Accept an offer',
    'Rider',
    'No body needed. After 30 seconds the offer is unavailable. A successful response includes the assigned rider ID.',
    null,
    null,
    ref('Order')
  ],
  [
    'GET',
    '/api/orders/{id}/track',
    'Stream live updates',
    'Customer or admin',
    'Use a streaming fetch with a Bearer token. SSE tracking frames include location and eta_seconds. Fast intermediate transitions arrive as status frames.',
    null,
    null,
    { type: 'string', description: 'SSE stream with JSON tracking and status events.' }
  ],
  [
    'POST',
    '/api/support/ask',
    'Ask about an order',
    'Customer or admin',
    'Ask “Where is my order?” or “Why is it late?”. Returns a grounded answer, delay code and tool call trace. Limit 30 requests per actor per minute.',
    obj({ order_id: str, question: str }),
    { order_id: 'order-uuid', question: 'Why is it late?' },
    obj({
      answer: str,
      intent: str,
      status: str,
      delay_reason: str,
      tracking: ref('Tracking'),
      tool_calls: arr(obj({ name: str, arguments: obj({ order_id: str }) }))
    })
  ],
  [
    'GET',
    '/api/riders/{id}/route',
    'View ordered delivery stops',
    'Rider',
    'Lists assigned routes with pickup, sequenced stops and estimated great-circle distances in metres. A null batch_id indicates a single remaining stop.',
    null,
    null,
    obj({
      rider_id: str,
      load: num,
      routes: arr(
        obj({
          batch_id: nullableString,
          pickup: geo,
          stops: arr(
            obj({
              order_id: str,
              sequence: num,
              status: str,
              location: geo,
              surge: { type: 'boolean' },
              queue_depth: num
            })
          ),
          distance_m: num,
          separate_m: num,
          estimated_saved_m: num
        })
      )
    })
  ],
  [
    'GET',
    '/api/orders/{id}/timeline',
    'Read order history',
    'Order participant',
    'Versioned changes, including verified payment and assignment. Only the requested order is included.',
    null,
    null,
    obj({ order_id: str, events: arr(obj({ version: num, event: str, status: str, at: num })) })
  ],
  [
    'GET',
    '/api/ops/dispatch',
    'Audit dispatch invariants',
    'Admin',
    'Current queue, supply, offers and counts of capacity violations, duplicate assignments and missing jobs.',
    null,
    null,
    obj({
      queued: num,
      due: num,
      online_riders: num,
      pending: num,
      expired: num,
      surge_offers: num,
      batches_created: num,
      delivered: num,
      observed_at: num,
      violations: obj({ over_capacity: num, double_assigned: num, missing_jobs: num })
    })
  ],
  [
    'GET',
    '/api/ops/delays',
    'Review delay reasons',
    'Admin',
    'Lists up to 500 active orders, oldest update first.',
    null,
    null,
    obj({ orders: arr(obj({ id: str, status: str, delay_reason: str })) })
  ],
  [
    'GET',
    '/health',
    'Check service health',
    'Public',
    'Checks configuration and database access.',
    null,
    null,
    obj({
      status: str,
      evaluation: { type: 'boolean' },
      storage: { ...str, enum: ['local', 'external'] }
    })
  ],
  [
    'POST',
    '/api/demo',
    'Start an isolated demo',
    'Public · eval enabled',
    'Creates a test customer, rider and restaurant in their own dispatch area.',
    null,
    null,
    ref('Actors')
  ],
  [
    'POST',
    '/api/demo/pay',
    'Run the demo payment',
    'Demo customer',
    'The mock provider signs a webhook for an isolated demo order. Evaluation orders are excluded.',
    obj({ order_id: str }),
    { order_id: 'demo-uuid' },
    obj({ id: str, order_id: str, paid: { type: 'boolean' } })
  ]
]
export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live MERN',
    version: '3.0.0',
    description:
      'Order dispatch and tracking. Money in paise. Timestamps in Unix milliseconds unless specified.'
  },
  components: {
    schemas,
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }
  },
  security: [{ bearerAuth: [] }],
  paths: {}
}
for (const [verb, path, title, access, description, input, example, result, header] of endpoints) {
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1],
    in: 'path',
    required: true,
    schema: str
  }))
  if (header) parameters.push({ name: header, in: 'header', required: true, schema: str })
  const type = path.endsWith('/track') ? 'text/event-stream' : 'application/json'
  const responses = {
    200: { description: 'Success', content: { [type]: { schema: result } } },
    default: {
      description: 'Request error',
      content: { 'application/json': { schema: ref('Error') } }
    }
  }
  if (path === '/api/orders') responses[201] = { ...responses[200], description: 'Created' }
  const operation = {
    summary: title,
    description: access + '. ' + description,
    parameters,
    responses
  }
  if (input)
    operation.requestBody = {
      required: true,
      content: { 'application/json': { schema: input, example } }
    }
  if (access.startsWith('Public') || header === 'X-Signature') operation.security = []
  openapi.paths[path] = { [verb.toLowerCase()]: operation }
}
