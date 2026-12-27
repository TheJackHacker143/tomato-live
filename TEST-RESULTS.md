# Tomato Live verification

## Submission URL · 27 December 2026

The [public dashboard](https://tomato-live-jg26.antiquecord8.chatgpt.site/), [Swagger UI](https://tomato-live-jg26.antiquecord8.chatgpt.site/docs) and [OpenAPI document](https://tomato-live-jg26.antiquecord8.chatgpt.site/openapi.json) returned HTTP 200 without sign-in. The document lists 17 paths. Both JavaScript and CSS matched the local React build byte for byte. [Health](https://tomato-live-jg26.antiquecord8.chatgpt.site/health) reported `evaluation: true` and `storage: local`.

| Check | Observed result |
| --- | --- |
| Public API | All 24 requests in the [contract script](scripts/verify-contract.js) returned the expected status. A forged signature returned 401 and a replay returned 409. |
| Live tracking | The SSE snapshot reported PICKED_UP with 327 seconds remaining. The final order, support answer and timeline agreed on DELIVERED. |
| Browser simulation | All five checks passed. One of four competing accepts succeeded. Both orders were delivered. The support trace showed `get_order`, `get_tracking` and `classify_delay`. |

### Automated tests on GitHub Actions

The [27 December CI run](https://github.com/TheJackHacker143/tomato-live/actions/runs/52085939944) passed 15 of 15 tests. In the two-minute simulation, 100 riders sent 2,400 GPS updates and delivered 300 orders. All 300 assignments were unique, all 300 duplicate accepts returned conflicts and the maximum load was two orders per rider. The 95th percentile from the READY request to observing an offer was 383 ms. These numbers measure a CI runner. The live checks above used a smaller workload.

## Direct Render recheck · 27 December 2026

The same [application revision](https://github.com/TheJackHacker143/tomato-live/commit/1dc4127cb4164c561f8d42cba52e2cea3de98b88) was still live. The repository, dashboard, Swagger and OpenAPI returned HTTP 200 without login. The first health request took 20.66 seconds and reported `evaluation: true` and `storage: local`. This is one observed startup time. A free host may take longer.

The [contract script](scripts/verify-contract.js) passed again with 24 HTTP requests plus the tracking stream. The first snapshot showed PICKED_UP and 328 seconds remaining. The final read, support answer and timeline agreed on DELIVERED.

### How to inspect one dispatch

| Action | What to look for | Code to open |
| --- | --- | --- |
| Open the [demo](https://tomato-live-jg26.antiquecord8.chatgpt.site/) and run the simulation | The API activity shows two creates, payment confirmation and restaurant updates. READY queues the work. | [Order transitions](server/orders.js) and [payment verification](server/payments.js) |
| Expand the competing accept requests | For one offer, expect a single 200 and three 409 responses. The rider already has a reserved slot. | [Reservation and acceptance](server/dispatch.js) |
| Watch the two deliveries and ask about Stop B | Compare the version in the answer with live events. A newer state replaces an older answer. | [Tracking](server/tracking.js), [support tools](server/support.js) and [React](client/src/Support.jsx) |
| Run `npm run timeout` locally | The first rider misses the 30-second deadline. Another rider accepts the same order under a new offer ID. | [Wall-clock test](scripts/timeout.js) |
| Run `npm test` locally | In the restart test, MongoDB remains running. The restarted API recovers the job and the idempotency key. | [Integration tests](tests/integration.test.js) |

For performance evidence, see [the verified CI run](https://github.com/TheJackHacker143/tomato-live/actions/runs/51930492318). All 15 tests passed. The paced run generated 2,400 location updates from 100 moving riders. All 300 orders had distinct assignments, all 300 duplicate accepts were rejected and peak load was two. The 95th percentile from READY request to observed offer was 423 ms in CI. The public service was checked separately.

## 26 December 2026

### Public Render service

The [deployed application](https://tomato-live-jg26.onrender.com/) used [1dc4127](https://github.com/TheJackHacker143/tomato-live/commit/1dc4127cb4164c561f8d42cba52e2cea3de98b88). These tests used synthetic actors and the local MongoDB mode. Records can disappear when the host spins down, restarts or redeploys.

| Check | Result |
| --- | --- |
| Public entry points | The dashboard, docs, OpenAPI and health returned 200. The OpenAPI document matched all 17 paths and the client asset names matched the build. Evaluation was enabled. |
| HTTP contract | 24 requests plus an SSE stream. Same-key creation returned 201 then 200 with the same ID. Unpaid acceptance failed with 409. Modified, valid and replayed payments returned 401, 200 and 409. Two concurrent accepts returned one 200 and one 409. |
| Tracking and support | The first SSE snapshot showed PICKED_UP and a 328-second ETA. The ETA fell at the destination. Both support questions, the three tool names, zero final ETA and seven history events passed assertions. |
| React demo | 5/5 checks. One of four accepts won and two orders shared the ride. Both histories completed. Live events replaced an older support reply. Asking about a delay after delivery returned the closed order at version 7. |
| Authorization and validation | Missing identity returned 401. A different customer and a non-admin attempting the operations audit received 403. Latitude 91 returned 400. |
| Offer expiry | The closest rider received the offer. After a 31-second wait its acceptance returned 409. Another rider accepted a new offer and delivered the original order. |
| Silent rider | After over 60 seconds without a ping from the closest rider, the farther rider with fresh GPS received and delivered a second order. |
| Small public race | 12 orders with five moving riders in 24.569 seconds. All 12 delivered with unique assignments, 12 duplicate accepts rejected, peak load two and 15 GPS pings. Median offer observation took 2,133 ms and p95 took 5,578 ms. |

### Repeatable tests with isolated databases

[GitHub Actions run 51930014950](https://github.com/TheJackHacker143/tomato-live/actions/runs/51930014950) built the client and passed 15/15 integration tests. Each benchmark ran with 100 moving riders and five restaurants. Every row below finished with 300 deliveries, 300 unique assignments, 300 rejected duplicate accepts and peak load two.

| Environment and arrival pattern | GPS pings | Total | Median | p95 | p99 |
| --- | ---: | ---: | ---: | ---: | ---: |
| GitHub Actions, burst | 300 | 7.302 s | 2,960 ms | 3,916 ms | 4,037 ms |
| GitHub Actions, arrivals over 120 seconds | 2,400 | 119.754 s | 259 ms | 418 ms | 462 ms |
| Development machine, burst | 1,100 | 56.868 s | 20,457 ms | 26,367 ms | 28,050 ms |
| Development machine, arrivals over 120 seconds | 2,700 | 137.815 s | 19,370 ms | 36,889 ms | 38,013 ms |

The timer starts before the READY request and stops when the simulator observes the offer. Network and inbox polling time count. The simulator and the database share the runner. The development machine was substantially slower, so check both correctness and latency on the intended host. The public HTTP test above used a smaller workload.

The restart test keeps MongoDB running, closes the API, starts a fresh server, then checks the original order ID, replay rejection, queued work and delivery. It demonstrates recovery when the database survives. The public demo uses disposable storage.

Run `npm test`, `npm run benchmark` and `npm run benchmark -- --seconds=120` to reproduce the isolated checks.

## Earlier measurements

### Public service · 25 December 2026

Tested the [deployed application](https://tomato-live-jg26.onrender.com/) at [dfe4ed0](https://github.com/TheJackHacker143/tomato-live/commit/dfe4ed08d9821a55189bf9d323d574872bfd0fb0) over HTTPS with synthetic accounts. The free service uses a disposable single-member MongoDB replica set. These observations describe one test session.

| Check | Observed result |
| --- | --- |
| Public entry points | Dashboard, Swagger UI, OpenAPI JSON and database health returned HTTP 200. The evaluation flag was enabled. |
| `npm run check` | Order creation returned 201. A repeated key returned 200 with the same ID. An unpaid acceptance returned 409. Modified payment bytes, a valid signature and a replay returned 401, 200 and 409 respectively. |
| Parallel accept and tracking | Two accepts gave one 200 and one 409. An authenticated SSE frame contained the expected rider latitude, PICKED_UP and an ETA of 221 seconds. Support returned the same status. The final read confirmed DELIVERED. |
| Browser demo | All five checks passed. Four accepts produced one winner and three conflicts. Both orders shared a pickup and completed. Support reported PICKED_UP during travel and DELIVERED after completion. |
| Offer expiry | The nearest rider waited 31 seconds and received 409. A second rider accepted a fresh offer for the original order and delivered it. |
| Silent rider | After over 60 seconds without a first-rider ping, a new order went to the farther rider with fresh GPS. |
| `npm run simulate -- --orders=8 --riders=3 --race` | 8 delivered, 8 unique assignments, 8 duplicate accepts rejected, maximum rider load 2, 9 location pings. Median READY request to observed offer 513 ms, maximum 2,466 ms. |

To repeat the HTTP checks, set `BASE_URL` to the HTTPS origin and supply the matching test `WEBHOOK_SECRET` privately. Run on an isolated test area and use fresh actors. The 300-order tests below used different hardware.

### GitHub Actions · 24 December 2026

The [CI run for the earlier release](https://github.com/TheJackHacker143/tomato-live/actions/runs/51502799495) built the client and passed all 11 integration tests. The 100-rider burst produced 300 deliveries, 300 unique assignments, 300 rejected duplicate accepts and a peak load of two. This benchmark runs inside the CI runner.

### Local verification · 23 December 2026

Measured using Node.js 24, Express 5 and a real single-node MongoDB 7.0.24 replica set on the local test machine. All traffic was synthetic. Re-run these checks on the target deployment before relying on them for judging.

| Run | Delivered | Unique assignments | Duplicate accepts rejected | Peak load per rider | GPS pings | Duration |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 200-order burst | 200/200 | 200 | 0 requested | 2 | 400 | 11.430 s |
| 300-order burst with races | 300/300 | 300 | 300 | 2 | 400 | 13.241 s |
| 300 orders scheduled over 120 seconds with races | 300/300 | 300 | 300 | 2 | 2,400 | 120.513 s |

All three runs used 100 moving riders, five restaurants and rider capacity two. No duplicate assignment or capacity assertion failed. During the paced run the final simulated delivery and verification finished just after the 120-second arrival window. A simulated rider can complete a delivery in milliseconds. These are API workload measurements, not actual food delivery times.

| Run | Median | 95th percentile | 99th percentile |
| --- | ---: | ---: | ---: |
| 200-order burst | 4,059 ms | 6,267 ms | 6,421 ms |
| 300-order burst | 5,621 ms | 7,514 ms | 7,661 ms |
| 300 orders paced | 329 ms | 563 ms | 633 ms |

Time starts when the simulator sends the READY request and ends when it reads the offer from the rider inbox. This includes HTTP, worker scheduling and polling delay. Bursts produce a queue. The local paced result is a separate workload and does not represent a production latency guarantee.

### Reproduce locally

```sh
npm test
npm run timeout
node scripts/benchmark.js
npm run benchmark
npm run benchmark -- --seconds=120
```

- 11 of 11 integration tests passed. The suite exercises parallel workers, concurrent order retries, replayed payments, expiry, stale GPS, cancellation, batching, authorization, streams, support and rate limiting.
- The wall-clock expiry rehearsal waited 31 seconds. The late rider received HTTP 409. The next rider received a new offer and accepted the original order.
- The HTTP contract script passed against the local server, including the signed webhook, the SSE stream and final delivery.
- The browser completed all five dashboard checks. Four parallel accepts yielded one success and three conflicts. The support response reflected PICKED_UP during transit and DELIVERED after completion.
- Docker hosting, remote CI, a public MongoDB cluster and long-term public uptime are outside these measurements.
