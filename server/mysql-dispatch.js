import { NOW, sql, uuid, check } from './validation.js'
import { EARTH, vector } from './geo.js'
import { audit, visible } from './orders.js'
import { pairOrders } from './routes.js'

// Serialize reservations and acceptance on the same rider row.
// READ COMMITTED makes the count below see the previous lock holder's commit.
async function freeSlot(tx, id, includePending) {
  const rider = await sql(tx, 'SELECT capacity FROM actors WHERE id=? FOR UPDATE', id).first()
  const load = await sql(
    tx,
    `SELECT COUNT(*) AS n FROM orders WHERE rider_id=?
    AND status IN ('READY','PICKED_UP')`,
    id
  ).first()
  const holds = includePending
    ? await sql(
        tx,
        `SELECT COUNT(*) AS n FROM offers
    WHERE rider_id=? AND state='PENDING' AND expires_at>${NOW}`,
        id
      ).first()
    : { n: 0 }
  return load.n + holds.n < rider.capacity
}

export async function reserveMySQL(tx, job, radius) {
  const oid = job.order_id
  const ready = await sql(
    tx,
    `SELECT id FROM orders WHERE id=? AND status='READY'
    AND rider_id IS NULL FOR UPDATE`,
    oid
  ).first()
  if (!ready) return
  const due = await sql(
    tx,
    `SELECT order_id FROM jobs WHERE order_id=? AND due_at<=${NOW} FOR UPDATE`,
    oid
  ).first()
  if (!due) return
  await sql(
    tx,
    `UPDATE offers SET state='EXPIRED' WHERE order_id=? AND state='PENDING'
    AND expires_at<=${NOW}`,
    oid
  ).all()
  const [x, y, z] = vector(job)
  const span = ((radius / EARTH) * 180) / Math.PI
  const maxDistance = 4 * Math.sin(radius / (2 * EARTH)) ** 2
  const candidates = await sql(
    tx,
    `SELECT p.rider_id, POW(p.x-?,2)+POW(p.y-?,2)+POW(p.z-?,2) AS d2
    FROM positions p JOIN actors a ON a.id=p.rider_id
    WHERE p.realm=? AND p.lat BETWEEN ? AND ? AND p.seen_at>${NOW}-60000
    AND NOT EXISTS (SELECT 1 FROM offers WHERE order_id=? AND rider_id=a.id AND expires_at>${NOW}-60000)
    AND (SELECT COUNT(*) FROM orders WHERE rider_id=a.id AND status IN ('READY','PICKED_UP'))
       +(SELECT COUNT(*) FROM offers WHERE rider_id=a.id AND state='PENDING' AND expires_at>${NOW}) < a.capacity
    HAVING d2<=? ORDER BY d2,p.rider_id LIMIT 12`,
    x,
    y,
    z,
    job.realm,
    job.lat - span,
    job.lat + span,
    oid,
    maxDistance
  ).all()
  for (const r of candidates.results) {
    if (!(await freeSlot(tx, r.rider_id, true))) continue
    const offerId = uuid()
    const made = await sql(
      tx,
      `INSERT INTO offers(id,order_id,rider_id,state,created_at,expires_at,surge,queue_depth)
      SELECT ?,?,rider_id,'PENDING',${NOW},${NOW}+30000,?,? FROM positions
      WHERE rider_id=? AND seen_at>${NOW}-60000 AND POW(x-?,2)+POW(y-?,2)+POW(z-?,2)<=?`,
      offerId,
      oid,
      Number(job.surge),
      job.depth,
      r.rider_id,
      x,
      y,
      z,
      maxDistance
    ).all()
    if (made.meta.changes) {
      await sql(
        tx,
        'UPDATE jobs SET due_at=(SELECT expires_at FROM offers WHERE id=?) WHERE order_id=?',
        offerId,
        oid
      ).all()
      return
    }
  }
  await sql(
    tx,
    `UPDATE jobs SET due_at=${NOW}+? WHERE order_id=?`,
    job.surge ? 750 : 1500,
    oid
  ).all()
}

export async function acceptMySQL(tx, id, offerId) {
  const offer = await sql(
    tx,
    'SELECT order_id FROM offers WHERE id=? AND rider_id=?',
    offerId,
    id
  ).first()
  check(offer, 404, 'OFFER_NOT_FOUND', 'Offer not found for this rider')
  const oid = offer.order_id
  const ready = await sql(
    tx,
    `SELECT id FROM orders WHERE id=? AND status='READY'
    AND rider_id IS NULL FOR UPDATE`,
    oid
  ).first()
  check(
    ready && (await freeSlot(tx, id, false)),
    409,
    'OFFER_UNAVAILABLE',
    'Order taken or rider full'
  )
  const changed = await sql(
    tx,
    `UPDATE orders o JOIN offers f ON f.order_id=o.id
    JOIN positions p ON p.rider_id=f.rider_id
    SET o.rider_id=?,o.assigned_at=${NOW},o.updated_at=${NOW},o.version=o.version+1
    WHERE o.id=? AND f.id=? AND f.rider_id=? AND f.state='PENDING'
    AND f.expires_at>${NOW} AND p.seen_at>${NOW}-60000`,
    id,
    oid,
    offerId,
    id
  ).all()
  check(
    changed.meta.changes === 1,
    409,
    'OFFER_UNAVAILABLE',
    'Expired, offline or already assigned'
  )
  await pairOrders(tx, oid, id).all()
  await sql(tx, "UPDATE offers SET state='ACCEPTED' WHERE id=?", offerId).all()
  await sql(tx, 'DELETE FROM jobs WHERE order_id=?', oid).all()
  await audit(tx, oid).all()
  return visible(await sql(tx, 'SELECT * FROM orders WHERE id=?', oid).first())
}
