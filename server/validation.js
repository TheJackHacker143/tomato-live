export class Problem extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}
export function check(condition, status, code, message) {
  if (!condition) throw new Problem(status, code, message)
}
export function validate(condition, message) {
  check(condition, 400, 'INVALID_INPUT', message)
}
export function identifier(s, name = 'id') {
  validate(typeof s === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(s), 'Invalid ' + name)
  return s
}
export function point(p) {
  validate(
    Number.isFinite(p?.lat) &&
      Math.abs(p.lat) <= 90 &&
      Number.isFinite(p?.lng) &&
      Math.abs(p.lng) <= 180,
    'Expected valid numeric lat and lng'
  )
  return { lat: p.lat, lng: p.lng }
}
export function integer(n, min, max, name) {
  validate(
    Number.isSafeInteger(n) && n >= min && n <= max,
    name + ' must be an integer in ' + min + '..' + max
  )
  return n
}
export function sql(db, statement, ...args) {
  // Statement text is static. Request data is always bound separately.
  if (db.kind === 'mysql')
    statement = statement.replaceAll(NOW, '(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000)')
  return db.prepare(statement).bind(...args)
}
export const insertOnce = (db) => (db.kind === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE')
export const uuid = () => crypto.randomUUID()
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Database clock for hard deadlines. D1 and local SQLite evaluate it at statement execution.
export const NOW =
  "(CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))"
export function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
export async function rawBody(req) {
  const max = 32768
  check(Number(req.headers.get('content-length')) <= max, 413, 'TOO_LARGE', 'Limit is 32 KiB')
  if (!req.body) return new Uint8Array()
  const buf = new Uint8Array(max)
  let size = 0
  for await (const chunk of req.body) {
    check(size + chunk.length <= max, 413, 'TOO_LARGE', 'Limit is 32 KiB')
    buf.set(chunk, size)
    size += chunk.length
  }
  return buf.subarray(0, size)
}
export function parse(bytes) {
  let data
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {}
  validate(data && typeof data === 'object' && !Array.isArray(data), 'Expected a JSON object')
  return data
}
export async function limit(db, subject, max) {
  const minute = Math.floor(Date.now() / 60000)
  const update =
    db.kind === 'mysql'
      ? 'ON DUPLICATE KEY UPDATE used=IF(bucket=?,used+1,1),bucket=?'
      : 'ON CONFLICT(subject) DO UPDATE SET used=CASE WHEN bucket=? THEN used+1 ELSE 1 END,bucket=?'
  const [, rows] = await db.batch([
    sql(
      db,
      'INSERT INTO quotas(subject,bucket,used) VALUES(?,?,1) ' + update,
      subject,
      minute,
      minute,
      minute
    ),
    sql(db, 'SELECT used FROM quotas WHERE subject=?', subject)
  ])
  check(rows.results[0].used <= max, 429, 'RATE_LIMITED', 'Try again next minute')
}
