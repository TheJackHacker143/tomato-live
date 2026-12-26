import { createSecretKey } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { check, ApiError } from './validation.js'

// Reuse the parsed key for this process. Every request still verifies its own JWT.
let key
function signingKey() {
  if (!key) key = createSecretKey(Buffer.from(process.env.JWT_SECRET, 'utf8'))
  return key
}

export function issueToken(userId, role) {
  return jwt.sign({ role }, signingKey(), {
    algorithm: 'HS256',
    subject: userId,
    issuer: 'tomato',
    expiresIn: '24h'
  })
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, signingKey(), {
      algorithms: ['HS256'],
      issuer: 'tomato'
    })
  } catch {
    throw new ApiError(401, 'UNAUTHORIZED', 'Send a valid Bearer token')
  }
}

// Express middleware. The token decides identity, never the request body.
export function loginRequired(req, res, next) {
  const header = req.get('Authorization') || ''
  const token = header.match(/^Bearer (\S+)$/i)?.[1]
  req.user = verifyToken(token)
  next()
}

export function allow(user, ...roles) {
  check(roles.includes(user.role), 403, 'FORBIDDEN', 'This role cannot do that')
}

export function ownRider(req, res, next) {
  allow(req.user, 'rider')
  check(req.user.sub === req.params.id, 403, 'FORBIDDEN', 'Use your own rider ID')
  next()
}

// Fixed one-minute buckets. MongoDB removes old counters automatically.
export async function rateLimit(db, key, maximum) {
  const minute = Math.floor(Date.now() / 60000)
  const counter = await db.limits.findOneAndUpdate(
    { _id: key + ':' + minute },
    { $inc: { count: 1 }, $setOnInsert: { deleteAt: new Date(Date.now() + 120000) } },
    { upsert: true, returnDocument: 'after' }
  )
  check(counter.count <= maximum, 429, 'RATE_LIMITED', 'Try again next minute')
}
