# Tomato Live SQL verification

Checks performed on 27 December 2026. Results below separate the public deployment, a local MySQL server and the SQL test adapter.

## Public Worker and D1

[Dashboard](https://tomato-live-jg26.antiquecord8.chatgpt.site/) · [Swagger](https://tomato-live-jg26.antiquecord8.chatgpt.site/docs) · [Health](https://tomato-live-jg26.antiquecord8.chatgpt.site/health)

- The dashboard, documentation, Swagger bundle, OpenAPI JSON and health endpoint returned HTTP 200 without sign-in. The OpenAPI document lists 17 paths for application version 4.0.0. Health identified D1 storage, SSE and enabled evaluation.
- An initial run during deployment returned 401 on a rider ping. The cause was not confirmed. Fresh evaluation and demo actors both passed authentication in follow-up checks.
- [The contract script](scripts/verify-contract.js) completed all 24 requests and an authenticated SSE read. The initial tracking ETA was 327 seconds, decreased on arrival and reached zero at delivery. Support and history agreed with the final order. Unpaid acceptance, forged signatures, duplicate payments and duplicate accepts produced the expected errors.
- Running the React [simulation logic](client/src/demo.js) against the public URL completed five stages. Four concurrent accepts produced one 200 and three 409 responses. The rider received a two-stop route. SSE reached DELIVERED.

## MySQL 8.4.13 Community Server

Node 24 and Express ran against a separate local MySQL instance on loopback. The test instance used relaxed log flushing. These results measure a test machine and are not a throughput guarantee for the public link.

| Workload | Paced | Burst after tuning |
| --- | ---: | ---: |
| Simulated riders | 100 | 100 |
| Orders delivered | 300 | 300 |
| Unique assignments | 300 | 300 |
| Duplicate accepts rejected | 300 | 300 |
| Maximum simultaneous load | 2 | 2 |
| GPS pings | 2,400 | 1,100 |
| Total run, including final delivery | 120.563 s | 72.144 s |
| READY request to observed offer, p50 | 1.672 s | 19.698 s |
| READY request to observed offer, p95 | 7.603 s | 26.287 s |

The first all-at-once run hit its 90-second test deadline at 289 deliveries. The updated dispatcher runs two reservations concurrently and sets isolation once per pooled connection. The rerun finished with the same deadline. Bursts still show queueing. The paced run spread requests across 120 seconds.

The [MySQL race test](scripts/mysql-check.js) checked concurrent creation, competing payments, three simultaneous drains, four acceptance attempts per offer, batching and zero reported dispatch violations. It also exercised the dashboard client with SSE. The [wall-clock test](scripts/timeout.js) waited 31 seconds. The old acceptance returned 409 and the second rider accepted with a fresh offer.

To reproduce, use a new empty MySQL test schema for each command and export TEST_MYSQL_URL and the relevant key or CA file path. Never target a production database.

```sh
npm run test:mysql
npm run benchmark -- --seconds=120
npm run benchmark
npm run timeout
```

## Local Worker checks

The SQLite-backed suite passed 17 of 17 tests, including a race between four independent database connections. The packaged edge module passed the five-stage client simulation. The contract test also passed against both local SQL implementations. A missing HMAC helper import initially caused a 500. Restoring the import returned the expected 401 for a forged request and 200 for a properly signed one.

[Latest GitHub Actions runs](https://github.com/TheJackHacker143/tomato-live/actions) · [Integration tests](tests/integration.test.js) · [Independent connections](tests/connections.test.js) · [Routes and migration tests](tests/routes.test.js)
