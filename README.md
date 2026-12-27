# Tomato Live · MERN

[**Run the live demo**](https://tomato-live-jg26.antiquecord8.chatgpt.site/) · [Swagger UI](https://tomato-live-jg26.antiquecord8.chatgpt.site/docs/) · [OpenAPI JSON](https://tomato-live-jg26.antiquecord8.chatgpt.site/openapi.json) · [Health](https://tomato-live-jg26.antiquecord8.chatgpt.site/health) · [CI](https://github.com/TheJackHacker143/tomato-live/actions)

Food delivery dispatch and tracking for the India AI Open backend brief. A customer places an order, the mock provider confirms payment, a restaurant marks the food ready and an asynchronous worker offers the pickup to a nearby rider. Customers see the rider move and receive a changing ETA.

## Try a race in your browser

1. Open the demo and click **Run simulation**. No sign-in is needed. After 15 idle minutes the free host can take about a minute to wake up.
2. Expand the four accept requests in **API activity**. One should return `200` and three should return `409`. The rider takes a second compatible order on the same route.
3. Click **Where is my order?** during the ride, then ask again after delivery. Compare the answer with the status in the order history. **Export JSON** saves the run for inspection.

The public sandbox uses synthetic records and accelerated GPS. Express and MongoDB share one free Render instance. **A spin-down, restart or redeploy resets the data.** Create fresh actors for a new session. Use a separate persistent replica set for data that must survive a restart.

Read [the design and race conditions](ARCHITECTURE.md) or [the results by environment](TEST-RESULTS.md). The public host delivered 12/12 orders in a five-rider check. The separate 300-order benchmark runs on 100 simulated riders locally and in CI.

## Run it locally

Install Node.js 24 with npm. Node 22.14+ also meets the project's version requirement. Clone this repository, open the folder containing `package.json` in VS Code and run these commands in the terminal.

```sh
npm ci
npm run setup
npm run dev
```

Open [the dashboard](http://localhost:3000/) and click **Run simulation**. Two synthetic orders share one ride in Bhubaneswar. Four HTTP requests compete for one offer. Expand the API activity rows to inspect the results or export the run as JSON. Try both support questions before and after delivery. GPS movement is simulated and accelerated. The API, worker, payment validation and Socket.IO connection are real.

- [Swagger UI](http://localhost:3000/docs) · [OpenAPI JSON](http://localhost:3000/openapi.json) · [Health](http://localhost:3000/health)
- The setup command creates `.env` with random local secrets once. Keep that file private.
- The first local start downloads a MongoDB 7 binary. Allow time and internet access for the download. A local single-node replica set starts on port 27027 and stores data in `data/`. Stop with Ctrl+C. A restart preserves orders.
- `npm run dev` builds React with Vite, then runs Express on the same port. Restart it after edits. `npm start` alone uses the previous frontend build.
- If a MongoDB download fails, use an Atlas replica set for the app by setting `MONGODB_URI` in `.env`. Tests and isolated benchmarks launch their own temporary database. For an already installed compatible MongoDB binary, set the shell environment variable `MONGOMS_SYSTEM_BINARY` to its absolute path. They never target the app database.
- An ordinary standalone MongoDB instance lacks the transactions used here. Use the built-in local mode or a replica set. The project uses the official MongoDB driver directly.

## Run the checks

With the app running, open a second terminal in the same folder.

```sh
npm run check
```

This creates synthetic actors and tests payment signatures, replay, parallel accepts, SSE, both support questions, falling ETA and the seven-event order history. It picks new pickup coordinates on each run to avoid a tie with a rider from a previous check. Only the initial health request allows 90 seconds for a sleeping host. This does not change the host's startup time or any external tester's timeout.

These commands run independently, each in its own disposable MongoDB database.

| Command | Evidence |
| --- | --- |
| `npm test` | 15 integration tests covering parallel workers, cancellation races, auth, payments, stale GPS, restart recovery, SSE and the Socket.IO demo |
| `npm run timeout` | Wait 31 real seconds, reject the old offer and let a second rider accept |
| `node scripts/benchmark.js` | 200 orders and 100 moving riders |
| `npm run benchmark` | 300 orders, 100 moving riders and two concurrent accepts per offer |
| `npm run benchmark -- --seconds=120` | Spread those 300 orders over a two-minute window |

`npm run simulate` runs the 200-order simulator **against the running app**. It needs a clean test area, `ENABLE_EVAL=true` and a matching `WEBHOOK_SECRET`. It creates orders and may encounter active riders from previous runs. For repeatable experiments prefer the isolated commands.

## Test logins and API contract

All test identities are synthetic. Set `ENABLE_EVAL=true` for the challenge. The dashboard uses its own pool to keep its riders separate from evaluation traffic. To create your own test identities, use Swagger's **Try it out** on `POST /api/eval/actors`.

```json
{
  "riders": 2,
  "restaurants": 1,
  "customers": 1,
  "near": { "lat": 20.2961, "lng": 85.8245 },
  "rider_capacity": 2
}
```

The response contains `riders` with `id`, `token` and `capacity`, plus `restaurants` and `customers` with `id` and `token`. Tokens last 24 hours. Paste the selected token in Swagger's **Authorize** dialog, or send `Authorization: Bearer <token>`. Reauthorize when changing roles. To generate an admin JWT, run `npm run admin` in a trusted terminal with the same private JWT secret as the server. Admin tokens are never minted by the actor endpoint.

| Method and path | Role and use |
| --- | --- |
| `POST /api/orders` | Customer. Send a fresh `Idempotency-Key` header. See the example below. |
| `POST /api/payments/webhook` | Signed test provider. Confirm a matching order amount once. |
| `POST /api/orders/:id/status` | Restaurant sends `{"status":"ACCEPTED"}` then `READY`. Assigned rider sends `PICKED_UP` then `DELIVERED`. |
| `POST /api/riders/:id/location` | That rider sends `{"lat":20.2961,"lng":85.8245}` every five seconds. |
| `GET /api/riders/:id/offers` | That rider receives `{"offers":[{"offer_id":"...","order_id":"..."}]}`. |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider, no body required. Expires after 30 seconds. |
| `GET /api/orders/:id` | Owner, matching restaurant, assigned rider or admin. Includes `id`, `status`, `total` and tracking. |
| `GET /api/orders/:id/track` | Owner or admin. SSE with authenticated streaming fetch. |
| `POST /api/support/ask` | Owner or admin submits `order_id` and `question`. |
| `GET /api/orders/:id/timeline` | Participant or admin. Versioned order history. |
| `GET /api/riders/:id/route` | That rider sees pickup, stop order and estimated distance saved. |
| `GET /api/ops/dispatch` and `GET /api/ops/delays` | Admin. Current capacity and queue audit, or up to 500 active orders with delay reasons. |

Example of a new order. Amounts use integer paise. The client may supply a matching total and items, or just one of them. An omitted delivery location defaults to the customer's seeded coordinates.

```json
{
  "restaurant_id": "replace-with-restaurant-id",
  "items": [{"name":"Veg thali","quantity":1,"unit_price":12500}],
  "total": 12500,
  "delivery_location": {"lat":20.3081,"lng":85.8365}
}
```

A new order returns `201`. An identical customer/key retry returns the same order with `200`. A changed body under the same key returns `409`. All API errors use `{"error":{"code":"...","message":"..."}}`.

A successful webhook keeps the order `PLACED` and sets `paid=true`. Only then can the restaurant accept. Send `{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"...","amount":12500}}` with `X-Signature: t=<unix seconds>,v1=<hex>`. Compute HMAC-SHA256 over the ASCII timestamp, a dot and the **exact raw body**. See `webhook()` in [scripts/client.js](scripts/client.js). Duplicate payments return `409`. Bad signatures or timestamps outside five minutes return `401`. The demo provider is restricted to orders in a private demo pool.

The customer, matching restaurant or admin can set `CANCELLED` before pickup. The order service releases the reservation or active slot in the cancellation transaction. Refunds are outside this mock.

### Live tracking

Use `fetch` with the Bearer header for SSE. Each `tracking` frame is a JSON snapshot. Rapid intermediate changes can also appear as `status` frames. Native browser EventSource cannot set this header. Terminal orders receive a final snapshot and close. A new subscription returns the current snapshot. Use the timeline for full history.

React uses a second transport. Both transports use the same ownership check and ETA function.

```js
import { io } from 'socket.io-client'
const socket = io({ auth: { token: customer.token, orderId: order.id } })
socket.on('tracking', data => console.log(data.status, data.location, data.eta_seconds))
socket.on('status', event => console.log(event.status))
socket.on('tracking_error', message => console.error(message))
socket.on('complete', () => socket.disconnect())
```

## Feature status

| Area | Implementation |
| --- | --- |
| M1–M2 | Four JWT roles, input validation, consistent errors, legal transitions and idempotent creation |
| M3–M4 | Indexed MongoDB geospatial search, 60-second freshness, persistent queue, timed offers and transactional capacity |
| M5–M6 | SSE, Socket.IO, ETA, signed raw-body webhook, replay and amount protection |
| M7 | Local Naive Bayes intent model with three actual function calls, verified order data and rule-based delay categories. No hosted LLM or API key. |
| G1–G2 | Race integration tests and a moving-rider simulator |
| Extras | Paired delivery routes, busy-restaurant priority within a worker scan, API limits on actor creation and support |
| Hosting | Public gateway for the React 19 demo. Render Free runs Node.js 24, Express 5 and MongoDB 7.0.24. The Dockerfile supports a separate persistent replica set. |

## Deployment

Use the [public base URL](https://tomato-live-jg26.antiquecord8.chatgpt.site) for the demo and API tests. The gateway serves the React build and OpenAPI document. It forwards API requests, tracking streams and health checks to the same Express service. Both URLs share one database and one dispatch queue.

The [Render backend](https://tomato-live-jg26.onrender.com/) runs the [tested application revision](https://github.com/TheJackHacker143/tomato-live/commit/1dc4127cb4164c561f8d42cba52e2cea3de98b88) on a single Render Free web service in Singapore. Auto-deploy is off. After a code change, deploy the reviewed backend revision manually and refresh the gateway assets from the same source.

Check [health](https://tomato-live-jg26.antiquecord8.chatgpt.site/health) before running the API suite. A successful response confirms a MongoDB ping. `evaluation: true` enables the actor endpoint. `storage: local` means the app launched MongoDB on the same host. `storage: external` means the server connected using `MONGODB_URI`. To verify persistence, create an order, restart the API with the same database and JWT secret, then read the original order and replay its original creation key.

<details>
<summary>How to reproduce the disposable evaluation host</summary>

Use Node 24 on Debian 12 x86-64. Set `NODE_ENV=evaluation`, `ENABLE_EVAL=true`, `MONGOMS_VERSION=7.0.24` and `MONGOMS_RUNTIME_DOWNLOAD=false`. Set the two signing secrets privately as described below. Leave `MONGODB_URI` unset. This mode uses the same real single-node MongoDB launcher as local development. The build verifies the official MongoDB archive once so waking the server requires no download.

```sh
set -eu
npm ci --include=dev --no-audit --no-fund
NODE_ENV=production npm run build
mkdir -p private-db
curl -fsSL --retry 3 https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-debian12-7.0.24.tgz -o mongo.tgz
echo 'b798422c3c22b7fe9b2a8d1a8cc99a7c88fc88479ef8891da935a010f20cec18  mongo.tgz' | sha256sum -c -
tar xzf mongo.tgz -C private-db --strip-components=2 mongodb-linux-x86_64-debian12-7.0.24/bin/mongod
rm mongo.tgz
printf '%s\n' '#!/bin/sh' 'exec "$PWD/private-db/mongod" "$@" --wiredTigerCacheSizeGB 0.25' > private-db/run-mongo
chmod +x private-db/run-mongo
private-db/run-mongo --version
```

Start from the project root. Only the HTTP port is public.

```sh
MONGOMS_SYSTEM_BINARY="$PWD/private-db/run-mongo" node --max-old-space-size=160 server/index.js
```

</details>

### Hosting with persistent storage

1. Use a separate database and keep the evaluation environment isolated. Never commit `.env`, local data or tokens.
2. Create a dedicated MongoDB Atlas database user scoped to the project database. Allow the web service's outbound addresses. Use a replica set URI with the database name, for example `mongodb+srv://<user>:<password>@<cluster>/tomato?retryWrites=true&w=majority`. Save credentials only in the hosting environment.
3. Deploy the repository as a persistent Node web service with the included Dockerfile, or select Node 24 and use `npm ci --include=dev && npm run build` for build and `npm start` for start. Express serves React, API, live connections and the worker together. Set the health path to `/health`. Keep one running instance for the evaluation. Use hosting that supports long HTTP streams and Socket.IO and remains awake through the required evaluation period.
4. Set the environment values below. If testing a public host, configure the same webhook secret in your **private** verification environment and set `BASE_URL` to the public HTTPS origin. Run `npm run check` against that host. Open the live URL and `/docs` signed out and confirm the full demo passes.
5. Verify the public repository and live URL match before submission. Keep the test environment separate from real customers. Disable evaluation hooks and rotate secrets when evaluation ends.

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` with a persistent replica set, `evaluation` for the disposable demo |
| `PORT` | Use the port provided by the host. Local default 3000. |
| `MONGODB_URI` | Private URI for an Atlas or other replica set. Required in production. |
| `JWT_SECRET` | Random signing key of at least 32 characters. Never put it in React. |
| `WEBHOOK_SECRET` | Use the exact test value from the challenge brief on the evaluation host. Use a different secret for private development. |
| `ENABLE_EVAL` | `true` for synthetic challenge testing and demo, disabled otherwise |
| `DISPATCH_RADIUS_KM` | Optional. Default 5 km. |

## AI usage log

On 23 December 2026, OpenAI Codex assisted with the architecture, MERN rewrite, React demo, implementation, tests, measurements, documentation and Hinglish walkthrough. The illustration, API examples and client scripts were adapted from the earlier Tomato Live prototype. The local suite used a real MongoDB replica set and synthetic data.

On 24 December 2026, Codex prepared the public source tree and checked that the environment file, test database and local credentials were excluded.

On 25 December 2026, Codex configured the free evaluation host, exercised the live API and browser flow with synthetic orders, tested timeout and offline behavior, and documented the results and storage limitations.

On 26 December 2026, Codex updated dispatch queries, JWT key handling, health reporting, the React demo and the API checks. Four new regression tests cover GPS range, offline acceptance, concurrent cancellation and restarting with the same database. During development, a query projection omitted two fields needed for reservation. Integration tests exposed the mistake and both fields were restored before deployment. The public workflow now runs both burst and paced benchmarks.

On 27 December 2026, Codex deployed the public gateway with the React build and OpenAPI document, ran the browser simulation and contract checks against its public URL, checked the GitHub Actions results and updated the deployment notes.
