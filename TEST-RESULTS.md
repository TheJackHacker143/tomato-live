# Tomato Live verification

## Public service · 25 December 2026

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

## GitHub Actions · 24 December 2026

The [CI run for the deployed code](https://github.com/TheJackHacker143/tomato-live/actions/runs/51502799495) built the client and passed all 11 integration tests. The 100-rider burst produced 300 deliveries, 300 unique assignments, 300 rejected duplicate accepts and a peak load of two. This benchmark runs inside the CI runner.

## Local verification · 23 December 2026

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
