import { check } from './validation.js'
const encode = (value) => new TextEncoder().encode(value)
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}
function decode64(s) {
  return Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
}
const pack = (data) => base64url(encode(JSON.stringify(data)))
const jwtHeader = pack({ alg: 'HS256', typ: 'JWT' })
export async function key(secret) {
  return crypto.subtle.importKey('raw', encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify'
  ])
}
export async function issue(secret, id, role) {
  const iat = Math.floor(Date.now() / 1000)
  const data = jwtHeader + '.' + pack({ sub: id, role, iss: 'tomato', iat, exp: iat + 86400 })
  return (
    data +
    '.' +
    base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await key(secret), encode(data))))
  )
}
export async function authenticate(req, secret) {
  const token = req.headers.get('authorization')?.match(/^Bearer ([\w.-]{1,2048})$/i)?.[1]
  try {
    const [h, p, s, ...extra] = token.split('.')
    if (
      !extra.length &&
      h === jwtHeader &&
      base64url(decode64(s)) === s &&
      (await crypto.subtle.verify('HMAC', await key(secret), decode64(s), encode(h + '.' + p)))
    ) {
      const claims = JSON.parse(new TextDecoder().decode(decode64(p)))
      if (claims.iss === 'tomato' && claims.exp > Date.now() / 1000 && claims.sub) return claims
    }
  } catch {}
  check(false, 401, 'UNAUTHORIZED', 'A valid Bearer token is required')
}
export function role(user, ...allowed) {
  check(allowed.includes(user.role), 403, 'FORBIDDEN', 'Role cannot perform this action')
}
export function self(user, id) {
  role(user, 'rider')
  check(user.sub === id, 403, 'FORBIDDEN', 'Use your own rider ID')
}
