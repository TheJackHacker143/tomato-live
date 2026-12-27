# Tomato Live · SQL dispatch and tracking

[**Run the live demo**](https://tomato-live-jg26.antiquecord8.chatgpt.site/) · [Swagger UI](https://tomato-live-jg26.antiquecord8.chatgpt.site/docs) · [OpenAPI](https://tomato-live-jg26.antiquecord8.chatgpt.site/openapi.json) · [Health](https://tomato-live-jg26.antiquecord8.chatgpt.site/health) · [Tests](TEST-RESULTS.md) · [Architecture](ARCHITECTURE.md)

Two meals are ready. Four requests race to accept one pickup. Watch a single assignment win, follow both deliveries, then ask support about the second order. The React dashboard displays the same API responses an external client receives. Everything uses synthetic orders, mock payments and simulated GPS.

| Run | API and dispatch | Database |
| --- | --- | --- |
| Public evaluation URL | Cloudflare Worker, post-response queue worker and SSE | **Cloudflare D1** with persistent SQLite tables |
| Node.js 24 server | Express 5, independent queue polling and SSE | **MySQL 8.4** with InnoDB, the default Node configuration |
| Quick local tests | Same API and dispatch SQL as the public Worker | Node SQLite adapter |

The public URL serves the dashboard, API, Swagger assets and tracking stream together. It has no dependency on Render or a local MongoDB process. The host supports D1 and HTTP. MySQL needs a separate host with a MySQL connection. Check `storage` in `GET /health` to see which database is actually in use.

## Try the live demo

1. Click **Run simulation**. Expand the four accept requests in the activity panel. Expect one 200 and three 409 responses.
2. The rider picks up two orders from one restaurant. Follow Stop B on the simulated route and check how its ETA changes after Stop A.
3. Click **Where is my order?** before and after delivery. Compare the order version in the answer with the timeline. **Export JSON** saves the activity without the demo tokens.

## Setup with MySQL

Use Node.js 24, npm and MySQL 8.4. Create an empty database and an application user with access only to that database. Run this SQL as the database administrator.

```sql
CREATE DATABASE tomato CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
```

```sh
npm ci
npm run setup
```

The setup script writes a private `.env` with new local signing keys. It keeps an existing file. See [.env.example](.env.example). Set `MYSQL_URL` to a URL with your own user, URL-encoded password, host and database. The pattern is `mysql://USER:PASSWORD@127.0.0.1:3306/tomato`. For MySQL 8 password authentication, configure `MYSQL_SERVER_KEY_FILE` with the trusted server public key on a local installation. Use verified TLS and `MYSQL_CA_FILE` for a remote database.

```sh
npm run dev
```

The server applies [mysql.sql](server/mysql.sql) on startup. Open [localhost](http://127.0.0.1:3000) or [local Swagger](http://127.0.0.1:3000/docs/). For a quick local run without a database service, set `DB_DRIVER=sqlite` in `.env` and restart. Docker builds the same Node app. Supply the environment file at runtime and use a database reachable from the container.

| Variable | Use |
| --- | --- |
| JWT_SECRET | Independent private signing key with at least 32 characters |
| WEBHOOK_SECRET | Local mock key or the exact evaluator-supplied test value in the deployment secret manager |
| ENABLE_EVAL | Set to true for synthetic actor creation and demo routes. Disable outside evaluation. |
| DB_DRIVER, MYSQL_URL | Node defaults to mysql. Use sqlite only for the optional local adapter. |
| SQLITE_PATH | Local file path for the SQLite adapter |
| DISPATCH_RADIUS_KM | Default 5 km, maximum 100 |
| PORT | Node port, default 3000 |

## Test logins and contract

No public passwords are required. Use **Try it out** in Swagger on `POST /api/eval/actors` with this body.

```json
{"riders":2,"restaurants":1,"customers":1,"near":{"lat":20.2961,"lng":85.8245},"rider_capacity":2}
```

Each result includes an ID and a 24-hour JWT. Riders also have capacity. Use `Authorization: Bearer <token>` or paste the token into Swagger's **Authorize** dialog. Switch tokens for each role. For a local admin token run `npm run admin`. The actor hook never issues admins.

| Endpoint | What to send or expect |
| --- | --- |
| POST /api/orders | Customer JWT, Idempotency-Key and a JSON body with restaurant_id, total in paise and optional delivery_location. A repeat returns the same order. A changed body with the same key returns 409. |
| POST /api/payments/webhook | Sign the original request bytes. A forged or stale signature returns 401. Event replays, amount mismatches and a second payment return 409. |
| POST /api/orders/:id/status | Send a status. The restaurant accepts a paid order and marks it READY. Only the assigned rider can pick up and deliver. |
| POST /api/riders/:id/location | Send lat and lng every five seconds. A rider with no fresh ping for 60 seconds is ineligible. |
| GET /api/riders/:id/offers | The rider's pending offer_id and order_id pairs |
| POST /api/riders/:id/offers/:offerId/accept | One timely acceptance succeeds. An expired offer, loss of capacity or another acceptance returns 409. |
| GET /api/orders/:id | Order id, status, total, payment flag, assigned rider and tracking |
| GET /api/orders/:id/track | Customer or admin via authenticated streaming fetch. SSE sends tracking and intermediate status events. |
| POST /api/support/ask | Customer or admin sends order_id and question. Answers use get_order, get_tracking and classify_delay. |
| GET /api/orders/:id/timeline | Ordered history of payment, assignment and transitions |
| GET /api/riders/:id/route | Assigned rider's grouped stops and estimated distance saved |
| GET /api/ops/delays and /api/ops/dispatch | Admin-only delay classifications and dispatch consistency checks |

For payment, send an event with `id`, `type: payment.succeeded` and `data: {order_id, amount}`. The X-Signature value is `t=<unix seconds>,v1=<hex digest>`. The digest is HMAC-SHA256 over the timestamp, a dot and the unmodified body. See [the simulator's signer](scripts/client.js). The public evaluator secret is configured outside Git. Only the separate demo pool supports one-click payment.

## Feature status and verification

All seven mandatory areas have implementations. The live tracking transport is SSE. Support uses a small local intent classifier and three data tools. Optional features include route pairing, bounded surge priority and rate limits on actor creation and support. The simulation uses accelerated GPS. ETA uses geographic distance, a fixed speed and stop buffers. It does not query road traffic.

```sh
npm test
npm run build:edge
node scripts/edge-check.js
bash scripts/mysql-ci.sh
npm run timeout
npm run benchmark -- --seconds=120
```

The MySQL CI script uses Docker and a disposable local MySQL 8.4 database. To test a separate **empty** MySQL schema, set TEST_MYSQL_URL and run `npm run test:mysql`. Benchmark and timeout scripts use isolated SQLite by default, or an empty MySQL schema when TEST_MYSQL_URL is exported. Use a fresh one for each run. Against your running local server, `npm run check` verifies the public contract and `npm run simulate` creates 200 orders with 100 moving riders. The simulator accepts `--orders=300 --riders=100 --seconds=120 --race` after npm's argument separator. Use only your own test deployment.

## Deployment

The Node version ships via [Dockerfile](Dockerfile). For the public Worker, build with `npm run build:edge`, bind D1 as DB and apply the two ordered SQL migrations from [server](server/) before serving traffic. The build copies those migrations under dist/drizzle. The hosting service supplies its own project manifest and runtime secrets. The Worker loads no credentials from Git. A previous MongoDB demo was retired from the public request path. Old synthetic sessions are separate from this deployment. Create fresh actors.

## AI usage log

- 23–24 Dec 2026. OpenAI Codex assisted with architecture, the first SQL prototype, the subsequent MongoDB implementation, the React client, tests and preparing the public source tree.
- 25–26 Dec. Codex helped deploy the earlier sandbox and verify timeout, offline detection, location bounds, concurrency, recovery and payment checks. A missing dispatch projection was caught during testing and fixed.
- 27 Dec. Codex helped build the public gateway and then replace its Render dependency with a self-contained API, SSE and D1. It adapted the SQL prototype to the current React client, added MySQL transactions and tests and wrote the documentation. Verification included an actual MySQL 8.4 instance, the bundled Worker and the public URL. See [test notes](TEST-RESULTS.md) for the failures encountered and the limits of each result.
