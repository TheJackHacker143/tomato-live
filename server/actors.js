import { randomUUID } from 'node:crypto'
import { issueToken } from './auth.js'
import { check, coordinates, geoPoint, integer, validate } from './validation.js'

export async function createActors(db, input, demo = false) {
  const near = coordinates(input.near)
  const capacity = integer(input.rider_capacity ?? 2, 1, 10, 'rider_capacity')
  // A demo gets its own pool so website visitors cannot take judge orders.
  const pool = demo ? randomUUID() : 'eval'
  const result = { riders: [], restaurants: [], customers: [] }
  const actorDocs = []
  const riderDocs = []

  for (const role of ['customer', 'restaurant', 'rider']) {
    const group = role + 's'
    const count = integer(input[group] ?? 0, 0, 500, group)
    for (let i = 0; i < count; i++) {
      const id = randomUUID()
      const account = { id, token: issueToken(id, role) }
      if (role === 'rider') {
        account.capacity = capacity
        riderDocs.push({
          _id: id,
          pool,
          capacity,
          point: geoPoint(near),
          seenAt: new Date(),
          sequence: 1,
          slots: []
        })
      } else {
        const location =
          role === 'customer'
            ? { lat: Math.min(90, near.lat + 0.012), lng: Math.min(180, near.lng + 0.012) }
            : near
        actorDocs.push({ _id: id, role, pool, location })
      }
      result[group].push(account)
    }
  }
  validate(actorDocs.length + riderDocs.length > 0, 'Request at least one actor')
  if (actorDocs.length) await db.actors.insertMany(actorDocs)
  if (riderDocs.length) await db.riders.insertMany(riderDocs)
  return result
}

export async function updateLocation(db, riderId, input) {
  const location = coordinates(input)
  // Ek rider, ek document. Har ping par purani location replace hoti hai.
  const rider = await db.riders.findOneAndUpdate(
    { _id: riderId },
    { $set: { point: geoPoint(location) }, $currentDate: { seenAt: true }, $inc: { sequence: 1 } },
    { returnDocument: 'after', projection: { seenAt: 1, sequence: 1 } }
  )
  check(rider, 404, 'RIDER_NOT_FOUND', 'Unknown rider')
  return {
    rider_id: riderId,
    ...location,
    seen_at: rider.seenAt.getTime(),
    seq: rider.sequence,
    online: true
  }
}
