# Local verification · 23 December 2026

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

## Reproduce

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
