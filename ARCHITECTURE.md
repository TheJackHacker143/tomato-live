# How Tomato Live works

React, the REST API, the dispatch worker and the tracking gateway ship as one Node service. MongoDB stores the queue and the business records. No separate broker or second database is required.

**Public entry point.** The [submission URL](https://tomato-live-jg26.antiquecord8.chatgpt.site) serves the React build and OpenAPI document. A gateway forwards `/api/*`, `/health`, Socket.IO and Swagger assets to one fixed Render origin. It preserves the bearer token, idempotency key and raw signed webhook body. It streams SSE responses and never retries a write. The gateway stores no orders or rider locations.

**Deployment boundary.** The [Render backend](https://tomato-live-jg26.onrender.com/) uses a real MongoDB 7 replica set with one voting member on the same free host as Node. Transactions protect each reservation and assignment. They cannot recover a lost filesystem. The sandbox loses its records and pending jobs when the free instance spins down, restarts or is replaced. In production the server requires a separate `MONGODB_URI` so queue recovery can survive an application restart.

```mermaid
flowchart TD
  UI["React dispatch lab"] --> Gateway["Public gateway"]
  Clients["Customers, restaurants and riders"] --> Gateway
  Pay["Mock payment provider"] --> Gateway
  Gateway --> API["Express API"]
  API --> Hook["Verify exact webhook bytes"]
  Hook --> DB[("MongoDB replica set")]
  API --> DB
  DB --> Queue["Due READY orders"]
  Queue --> Worker["Async dispatch worker"]
  Worker --> Geo["Find nearest eligible rider"]
  Geo --> Tx["Reserve slot and save offer"]
  Tx --> DB
  DB --> Live["Authorized tracking snapshots"]
  Live --> Socket["Socket.IO"]
  Live --> SSE["SSE"]
  Socket --> UI
  SSE --> Clients
  API --> Tools["Support tools"]
  Tools --> DB
```

## One order from start to finish

1. The customer sends a unique key. The server validates line items and destination. A unique index on customer and key resolves duplicate creates, even with concurrent requests. A canonical copy of the meaningful request fields detects key reuse with a different body.
2. The provider signs a timestamp and raw body. The server verifies the signature before parsing JSON. The unique payment insert and the exact-amount order update commit together. The restaurant can now accept.
3. The restaurant marks the food ready. The order update writes `nextAttempt` in the same transaction. The HTTP path ends here. A crash after commit leaves a durable job for the next worker.
4. A separate asynchronous loop reads up to 60 due jobs. A MongoDB `2dsphere` index and `$near` order candidates by distance. A rider needs free space, a ping within 60 seconds, a matching pool and a position in the configured radius.
5. The worker conditionally reserves a slot on the rider and saves the offer on the order in one transaction. The pending reservation counts toward capacity. The order's next attempt becomes its offer expiry.
6. Accepting an offer requires the correct rider, a current reservation, fresh GPS, a matching offer ID, a READY order with no assigned rider and a deadline strictly after database time. Acceptance converts the reservation into a committed assignment and removes the queue fields. The business status stays READY until actual pickup.
7. The rider marks pickup then delivery. A delivery or permitted cancellation removes the slot in the same transaction as the final state change. A finished order retains its history.

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: Paid and restaurant accepted
  ACCEPTED --> READY: Kitchen finished
  READY --> PICKED_UP: Assigned rider collected
  PICKED_UP --> DELIVERED: Assigned rider delivered
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED
  DELIVERED --> [*]
  CANCELLED --> [*]
```

## Collections

| Collection | Main fields | Constraint or access pattern |
| --- | --- | --- |
| `actors` | `_id`, role, location, pool | Customer or restaurant with server-generated identity |
| `riders` | `_id`, pool, capacity, slots, point, seenAt, sequence | Compound pool and 2dsphere index. One current position per rider. |
| `orders` | `_id`, customer_id, restaurant_id, rider_id, key, request, total, paid, items, pickup, delivery_location, status, history | Unique customer and key. Rider and status for active routes. |
| Embedded dispatch fields | nextAttempt, offer, skipped, expiredCount, batch_id, surge, queueDepth | Sparse due-time index, unique sparse offer ID, offer owner and expiry index, batch lookup |
| `payments` | `_id` is provider event ID, order_id, amount, at | Unique event ID and unique order ID prevent duplicate application |
| `limits` | `_id`, count, deleteAt | Atomic per-minute counter with TTL cleanup |

All public IDs are strings. Amounts are integer paise. GeoJSON points are stored in longitude, latitude order. API points are named `lat` and `lng`. Timestamps exposed to clients use Unix milliseconds except the signature timestamp, which uses seconds.

## Concurrency decisions

**Two workers pick the same order.** The proximity lookup is outside the transaction. Inside it, each worker checks the same order ID, READY status, empty assignment and unchanged due time. They both need to write the same order document. MongoDB aborts a conflicting transaction, including its slot reservation. The driver retries with a fresh snapshot. The losing worker sees the changed due time and does nothing.

**Two orders compete for the final slot.** Both updates target the same rider. The condition `size(slots) < capacity` is part of the write. After a conflict, a full rider fails that condition. An unreserved order stays queued. Checking capacity with a separate read alone would leave a race.

**One rider taps Accept repeatedly.** The first committed transaction sets `rider_id` and removes `offer`. Further requests fail the conditional match and receive `409 OFFER_UNAVAILABLE`. The rider write also serializes two different accepts on one rider when checking for a batch.

**The timer expires.** Both the lookup and the final acceptance write compare the expiry against MongoDB's `$$NOW`. A late click fails even if the worker is delayed. The worker releases the old slot and skips that rider for 60 seconds on this order. With no eligible alternatives, the job waits and retries. Synchronized application and database clocks are assumed.

**No rider is available.** When there is no previous offer to release, a single conditional update moves the due time forward. Its filter requires the original due time, READY status, no assignment and no offer. This prevents a retry from reopening a cancelled order or overwriting another worker's offer. A rider who moves out of range or loses the last slot during reservation triggers a fresh search after 150 ms.

**The server restarts.** A test stops the HTTP server and starts another against the same MongoDB database. The second server finds the paid READY order, recognizes the original creation key and resumes dispatch. The database must survive the restart. Render Free can discard the entire local database when an instance spins down. The health response reports the configured database mode.

## Live tracking and support

An authorized subscriber receives an initial snapshot followed by changes. The server checks active subscriptions every 650 ms, compares snapshots, sends missed intermediate history entries and stops on terminal state, JWT expiry or disconnection. SSE has a 15-second keepalive. Both SSE and Socket.IO use the same snapshot builder. An offline assigned rider keeps the assignment but the customer sees no fresh position or ETA until another ping.

The ETA uses Haversine distance with a 1.2 road factor, 24 km/h travel, 120 seconds for a pending pickup and 60 seconds for a preceding stop. A pair requires one rider, the same kitchen, both orders still READY and destinations within 2 km of each other. The closer drop goes first. Distance savings compare a shared trip with two sequential trips returning to the kitchen between them. Customers receive their own order and count of preceding stops. Only the rider route lists both destinations.

A small multinomial Naive Bayes classifier chooses location or delay intent using the sample phrases in `server/phrases.js`. The support handler calls `get_order`, `get_tracking` and `classify_delay`. It builds the response from their results. The user's text cannot overwrite status or supply a rider location. Delay codes reflect observable conditions. Long transit alone cannot establish traffic or weather.

## Trade-offs and scaling

- Keeping the job on its order avoids a second queue write and simplifies crash recovery. This implementation has one sequential worker loop per service process. More workers can use the same database. Extra contention and cross-region query latency can increase offer time.
- A busy restaurant has at least four jobs in the current due scan. Its jobs get a five-second scheduling head start and a 750 ms retry interval instead of 1500 ms. This local heuristic preserves nearest eligible rider selection. It does not predict future demand.
- Each ping updates one indexed document. At 100 riders pinging every five seconds, average incoming traffic is 20 pings per second. The latest position replaces the old one. GPS writes can conflict with slot updates on that rider. At higher volume, separate position writes from reservations and measure the added freshness checks.
- Each process parses its JWT signing key once. Each request still verifies the token. A key change requires a process restart. An empty rider inbox needs one indexed offer lookup. If the inbox has offers, a second lookup checks rider freshness before returning them. The acceptance transaction checks freshness and expiry again.
- The gateway uses server-side reads per active subscriber. For thousands of viewers, share a MongoDB change stream across subscriptions and fan updates out to authenticated order rooms. Keep a timer for silent riders and a snapshot for reconnects.
- The admin audit scans a consistent snapshot. It is suitable for small test datasets. Large installations should aggregate counters independently. Actor creation uses a shared per-source limit of 120 calls per minute, and support allows 30 per user per minute. A reverse proxy may group clients into the same source.
- The demo uses synthetic actors, client-supplied test prices, a mock provider, accelerated movement and an illustrated street plan. A commercial release needs an authoritative menu, actual identity management, refund handling, data retention rules, observability and a recovery policy for an offline assigned rider.
