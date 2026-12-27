import { sql, NOW } from './validation.js'
export async function dispatchMetrics(db) {
  const [summary, violations] = await db.batch([
    sql(
      db,
      `SELECT
      (SELECT count(*) FROM jobs) queued,
      (SELECT count(*) FROM jobs WHERE due_at<=${NOW}) due,
      (SELECT count(*) FROM positions WHERE seen_at>${NOW}-60000) online_riders,
      (SELECT count(*) FROM offers WHERE state='PENDING' AND expires_at>${NOW}) pending,
      (SELECT count(*) FROM offers WHERE state='EXPIRED' OR
        (state='PENDING' AND expires_at<=${NOW})) expired,
      (SELECT count(*) FROM offers WHERE surge=1) surge_offers,
      (SELECT count(*) FROM batches) batches_created,
      (SELECT count(*) FROM orders WHERE status='DELIVERED') delivered`
    ),
    sql(
      db,
      `WITH occupied AS (
        SELECT rider_id FROM orders WHERE status IN ('READY','PICKED_UP') AND rider_id IS NOT NULL
        UNION ALL
        SELECT rider_id FROM offers WHERE state='PENDING' AND expires_at>${NOW}
      )
      SELECT
        (SELECT count(*) FROM (SELECT rider_id FROM occupied x JOIN actors a ON a.id=x.rider_id
          GROUP BY rider_id HAVING count(*)>max(a.capacity)) full_riders) over_capacity,
        (SELECT count(*) FROM (SELECT order_id FROM offers WHERE state='ACCEPTED'
          GROUP BY order_id HAVING count(*)>1) duplicate_orders) double_assigned,
        (SELECT count(*) FROM orders o LEFT JOIN jobs j ON j.order_id=o.id
          WHERE o.status='READY' AND o.rider_id IS NULL AND j.order_id IS NULL) missing_jobs`
    )
  ])
  return { ...summary.results[0], violations: violations.results[0], observed_at: Date.now() }
}
