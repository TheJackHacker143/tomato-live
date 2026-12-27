# Tomato Live architecture

The response to READY only records the change and queues a job. Dispatch is asynchronous. The same API contract runs in two environments.

```mermaid
flowchart TD
  Client["React or test client"] --> Edge["Public Worker"]
  Client --> Node["Express on Node.js"]
  Edge --> API["JWT, roles and order rules"]
  Node --> API
  Pay["Mock provider"] --> Verify["Verify raw body and time"]
  Verify --> API
  API --> DB["SQL tables for the active deployment"]
  DB --> Jobs["Due READY jobs"]
  Jobs --> Dispatch["Find and reserve a rider"]
  Dispatch --> DB
  DB --> Stream["Authorized SSE snapshots"]
  Stream --> Client
  DB --> Support["Support tools and delay rules"]
```

The diagram shows alternative entry points. Public requests use Cloudflare D1. The Node server defaults to InnoDB. Each deployment has its own records and secrets. No dual writes or cross-database replication are involved.

## Data model

| Table | Responsibility and important constraints |
| --- | --- |
| actors | Roles, capacity and test realm. Isolated demos cannot use the evaluator's restaurant or riders. |
| positions | A primary key per rider. The realm and latitude index narrows the search. Unit vectors, sequence and last ping are overwritten on each update. |
| orders | Unique customer and idempotency key, normalized input, price, payment time, status, assignment, destination and version |
| payments | Unique event ID and unique order ID |
| jobs | One row per waiting order, ordered by due time. An outstanding offer moves the due time to expiry. |
| offers | Unique active order, rider inbox, expiry, surge flag and observed queue depth |
| history | Primary key of order ID and version. Paid and assigned events leave status unchanged and advance the version. |
| batches | Two distinct compatible orders from the same restaurant, with unique stop references |
| quotas | Count per subject and minute for the support and seed endpoints |

See [InnoDB schema](server/mysql.sql), [D1 core schema](server/0000_core.sql) and [D1 route migration](server/0001_routes.sql).

## Follow one delivery

1. The customer creates an order. A database key prevents two orders for the same request. The normalized payload distinguishes a replay from accidental key reuse.
2. The provider signature covers the timestamp and raw body. Allow up to five minutes of clock skew. A transaction records the event and marks a matching unpaid PLACED order as paid.
3. PLACED → ACCEPTED → READY requires the restaurant JWT. A version check prevents stale transitions. The READY write and job insertion commit together. The customer, restaurant or admin may cancel before pickup.
4. Dispatch checks the pickup radius, location age, active load, reservations and recent unsuccessful offers. Distance ordering uses the squared chord between unit vectors. It ranks nearby points the same way as great-circle distance. The latitude window covers even an order near the date line.
5. The offer lasts 30 seconds. Acceptance checks the database clock in the write. After expiry the old offer cannot win, even if the worker has yet to mark it expired. Another eligible rider gets a new offer. Unavailable riders get a retry delay.
6. The assigned rider changes READY → PICKED_UP → DELIVERED. Delivery and cancellation remove an order from active load. Tracking stops exposing a location when the rider goes offline or the order closes.

## What prevents a double assignment?

**MySQL** uses [transactions](server/database.js) with READ COMMITTED. [The worker](server/mysql-dispatch.js) locks the order and then the rider row with SELECT FOR UPDATE. After waiting for that lock it recomputes capacity using committed assignments and holds. A generated column allows at most one pending or accepted offer per order. The accept path locks in the same order, checks ownership and expiry, then records assignment, history and job removal in one transaction. A deadlock retries the complete transaction with a bounded retry count.

**D1** serializes each [write batch](server/dispatch.js). The candidate query and conditional insertion are one SQL statement inside that batch. A partial unique index protects the live offer. Acceptance requires a pending unexpired offer, a fresh rider below capacity and an unassigned READY order. A competing request updates zero rows and receives 409.

## Scheduling and tracking

[Express](server/index.js) polls the durable jobs table in its own asynchronous loop. [The Worker](server/app.js) uses waitUntil for background work. READY, rider pings and inbox reads wake the queue. With no traffic, a due retry may wait for the next event. Expiry is still enforced by the database. Under heavy demand, a restaurant with at least four due orders gets a bounded five-second priority boost.

A customer uses a Bearer token in a streaming fetch. [The SSE handler](server/live.js) reads an initial snapshot, checks the order version and position sequence about every 850 ms and sends heartbeats. History supplies missed intermediate transitions. The React client reconnects after interruption. A snapshot has zero ETA at delivery. Missing or stale GPS gives no live ETA. The route model uses a 1.2 distance multiplier, 24 km/h and time for pickup or an earlier stop.

[Support](server/support.js) classifies location versus delay questions. It authorizes get_order before get_tracking and classify_delay. The answer comes from a single order snapshot. If there is no evidence of a delay, the response says so.

## Trade-offs

One current GPS row per rider avoids a growing ping log. At 100 riders sending once every five seconds the input rate is 20 updates per second. SQL transactions keep the queue and the order together. D1 limits write parallelism and polling cost grows with viewers. For a sustained city-wide workload, measure hot areas, move due-job execution to a dedicated scheduler and fan out location events to subscribers. This demo does not establish a production uptime or throughput guarantee.
