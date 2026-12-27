import { vector } from './geo.js'
import { issue } from './auth.js'
import { sql, NOW, integer, point, uuid, validate } from './validation.js'

function positionWrite(db, id, realm, p) {
  return sql(
    db,
    `INSERT INTO positions(rider_id,realm,lat,lng,x,y,z,seen_at,seq)
    VALUES(?,?,?,?,?,?,?,${NOW},1)
`,
    id,
    realm,
    p.lat,
    p.lng,
    ...vector(p)
  )
}
export async function ping(db, id, body) {
  const p = point(body)
  // A rider receives one position row during registration. Pings replace only that row.
  const [, rows] = await db.batch([
    sql(
      db,
      `UPDATE positions SET lat=?,lng=?,x=?,y=?,z=?,seen_at=${NOW},seq=seq+1
    WHERE rider_id=?`,
      p.lat,
      p.lng,
      ...vector(p),
      id
    ),
    sql(db, 'SELECT seen_at,seq FROM positions WHERE rider_id=?', id)
  ])
  const result = rows.results[0]
  validate(result, 'Rider does not exist')
  return { rider_id: id, ...p, ...result, online: true }
}
export async function seed(env, b, demo = false) {
  const origin = point(b.near)
  const capacity = integer(b.rider_capacity ?? 2, 1, 10, 'rider_capacity')
  const counts = ['riders', 'restaurants', 'customers'].map((k) => integer(b[k] ?? 0, 0, 500, k))
  validate(counts.some(Boolean), 'Request at least one actor')
  const realm = demo ? uuid() : 'eval'
  const out = { riders: [], restaurants: [], customers: [] }
  const statements = [],
    tokens = []
  for (const [index, roleName] of ['rider', 'restaurant', 'customer'].entries()) {
    for (let i = 0; i < counts[index]; i++) {
      const id = uuid(),
        cap = roleName === 'rider' ? capacity : 0
      const offset = roleName === 'customer' ? 0.012 : 0
      const p = { lat: Math.min(90, origin.lat + offset), lng: Math.min(180, origin.lng + offset) }
      statements.push(
        sql(
          env.DB,
          'INSERT INTO actors(id,role,capacity,lat,lng,realm) VALUES(?,?,?,?,?,?)',
          id,
          roleName,
          cap,
          p.lat,
          p.lng,
          realm
        )
      )
      if (cap) statements.push(positionWrite(env.DB, id, realm, p))
      const actor = { id }
      if (cap) actor.capacity = cap
      out[roleName + 's'].push(actor)
      tokens.push(
        issue(env.JWT_SECRET, id, roleName).then((token) => {
          actor.token = token
        })
      )
    }
  }
  await Promise.all(tokens)
  for (let i = 0; i < statements.length; i += 80) await env.DB.batch(statements.slice(i, i + 80))
  return out
}
