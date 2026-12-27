import { vector, EARTH } from './geo.js'
import { sql, NOW, uuid, check } from './validation.js'
import { pairOrders } from './routes.js'
import { audit, visible } from './orders.js'

export const FRESH = '(' + NOW + '-60000)'
export const activeLoad = `(SELECT count(*) FROM orders live WHERE live.rider_id=a.id
  AND live.status IN ('READY','PICKED_UP'))`
const reservations = `(SELECT count(*) FROM offers pending WHERE pending.rider_id=a.id
  AND pending.state='PENDING' AND pending.expires_at>${NOW})`

// Distance ordering by unit-sphere chord is identical to great-circle ordering.
// The indexed latitude window is a superset, even across the antimeridian.
function offerSQL(db, job, radius) {
  const [x, y, z] = vector(job)
  const latSpan = ((radius / EARTH) * 180) / Math.PI
  const chord = 2 * Math.sin(radius / (2 * EARTH))
  return sql(
    db,
    `WITH candidates AS (
      SELECT a.id AS rider_id,
        (p.x-?1)*(p.x-?1)+(p.y-?2)*(p.y-?2)+(p.z-?3)*(p.z-?3) AS d2
      FROM positions p JOIN actors a ON a.id=p.rider_id
      WHERE p.realm=?4 AND p.lat BETWEEN ?5 AND ?6 AND p.seen_at>${FRESH}
        AND ${activeLoad} + ${reservations} < a.capacity
        AND NOT EXISTS (SELECT 1 FROM offers old WHERE old.order_id=?7 AND old.rider_id=a.id
          AND old.expires_at>${NOW}-60000)
    )
    INSERT OR IGNORE INTO offers(id,order_id,rider_id,state,created_at,expires_at,surge,queue_depth)
    SELECT ?8,?7,rider_id,'PENDING',${NOW},${NOW}+30000,?10,?11 FROM candidates
    WHERE d2<=?9 AND EXISTS(SELECT 1 FROM orders o JOIN jobs j ON j.order_id=o.id
      WHERE o.id=?7 AND o.status='READY' AND o.rider_id IS NULL AND j.due_at<=${NOW})
    ORDER BY d2,rider_id LIMIT 1`,
    x,
    y,
    z,
    job.realm,
    job.lat - latSpan,
    job.lat + latSpan,
    job.order_id,
    uuid(),
    chord * chord,
    Number(job.surge),
    job.depth
  )
}
export function prioritize(rows) {
  const counts = new Map()
  for (const row of rows) counts.set(row.restaurant_id, (counts.get(row.restaurant_id) || 0) + 1)
  return rows
    .map((row) => {
      const depth = counts.get(row.restaurant_id)
      const surge = depth >= 4
      return { ...row, depth, surge, priority: row.updated_at - (surge ? 5000 : 0) }
    })
    .sort((a, b) => a.priority - b.priority)
    .slice(0, 12)
}
export async function drain(env) {
  const db = env.DB
  const radius = Number(env.DISPATCH_RADIUS_KM || 5)
  check(radius > 0 && radius <= 100, 500, 'CONFIG', 'Invalid dispatch radius')
  // Only schedule within the oldest due window. Busy kitchens receive a bounded
  // head start. Radius, nearest-rider ranking and capacity remain hard constraints.
  const { results } = await sql(
    db,
    `SELECT j.order_id,r.lat,r.lng,r.realm,o.restaurant_id,o.updated_at
    FROM jobs j JOIN orders o ON o.id=j.order_id JOIN actors r ON r.id=o.restaurant_id
    WHERE j.due_at<=${NOW} ORDER BY j.due_at,j.order_id LIMIT 96`
  ).all()
  if (!results.length) return 0
  const jobs = prioritize(results)
  if (db.kind === 'mysql') {
    // A couple of concurrent workers keep the pool available for location pings.
    for (let i = 0; i < jobs.length; i += 2) {
      await Promise.all(jobs.slice(i, i + 2).map((job) => db.reserve(job, radius)))
    }
    return jobs.length
  }
  const ops = []
  for (const job of jobs) {
    ops.push(
      sql(
        db,
        `UPDATE offers SET state='EXPIRED' WHERE order_id=? AND state='PENDING'
        AND expires_at<=${NOW}`,
        job.order_id
      ),
      offerSQL(db, job, radius),
      sql(
        db,
        `UPDATE jobs SET due_at=COALESCE((SELECT expires_at FROM offers
        WHERE order_id=? AND state='PENDING'),${NOW}+?) WHERE order_id=? AND due_at<=${NOW}`,
        job.order_id,
        job.surge ? 750 : 1500,
        job.order_id
      )
    )
  }
  // Each batch is one write transaction. Stale reads from competing workers are harmless.
  await db.batch(ops)
  return jobs.length
}
export async function inbox(db, id) {
  const { results } = await sql(
    db,
    `SELECT f.id AS offer_id,f.order_id,f.expires_at FROM offers f
    JOIN positions p ON p.rider_id=f.rider_id WHERE f.rider_id=? AND state='PENDING'
    AND f.expires_at>${NOW} AND p.seen_at>${FRESH} ORDER BY f.created_at`,
    id
  ).all()
  // A poll can also wake the edge worker at the deadline, within its request lifetime.
  const expiresAt = results[0]?.expires_at
  return { offers: results.map(({ offer_id, order_id }) => ({ offer_id, order_id })), expiresAt }
}
export async function accept(db, id, offerId) {
  if (db.kind === 'mysql') return db.accept(id, offerId)
  const offer = await sql(
    db,
    'SELECT order_id FROM offers WHERE id=? AND rider_id=?',
    offerId,
    id
  ).first()
  check(offer, 404, 'OFFER_NOT_FOUND', 'Offer not found for this rider')
  const oid = offer.order_id
  // The database clock, capacity and offer owner are checked in the write itself.
  const [assigned] = await db.batch([
    sql(
      db,
      `UPDATE orders SET rider_id=?1,assigned_at=${NOW},updated_at=${NOW},version=version+1
      WHERE id=?2 AND status='READY' AND rider_id IS NULL AND EXISTS(
        SELECT 1 FROM offers f JOIN actors a ON a.id=f.rider_id JOIN positions p ON p.rider_id=a.id
        WHERE f.id=?3 AND f.order_id=?2 AND f.rider_id=?1 AND f.state='PENDING'
          AND f.expires_at>${NOW} AND p.seen_at>${FRESH} AND ${activeLoad}<a.capacity
      ) RETURNING *`,
      id,
      oid,
      offerId
    ),
    pairOrders(db, oid, id),
    sql(
      db,
      `UPDATE offers SET state='ACCEPTED' WHERE id=? AND state='PENDING' AND EXISTS(
      SELECT 1 FROM orders WHERE id=? AND rider_id=?)`,
      offerId,
      oid,
      id
    ),
    sql(
      db,
      `DELETE FROM jobs WHERE order_id=? AND EXISTS(SELECT 1 FROM orders
      WHERE id=? AND rider_id IS NOT NULL)`,
      oid,
      oid
    ),
    audit(db, oid)
  ])
  check(
    assigned.results.length,
    409,
    'OFFER_UNAVAILABLE',
    'Expired, offline, full, cancelled or already assigned'
  )
  return visible(assigned.results[0])
}
