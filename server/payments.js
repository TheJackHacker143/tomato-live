import { key } from './auth.js'
import { check } from './validation.js'
const encode = (value) => new TextEncoder().encode(value)
function signedBytes(t, raw) {
  const prefix = encode(t + '.')
  const bytes = new Uint8Array(prefix.length + raw.length)
  bytes.set(prefix)
  bytes.set(raw, prefix.length)
  return bytes
}
export async function verifyPayment(req, secret, raw) {
  const match = /^t=(\d{1,12}),\s*v1=([\da-f]{64})$/i.exec(req.headers.get('x-signature') || '')
  const bad = () => check(false, 401, 'BAD_SIGNATURE', 'Invalid or stale webhook signature')
  if (!match || Math.abs(Date.now() / 1000 - Number(match[1])) > 300) bad()
  const sig = Uint8Array.from(match[2].match(/../g), (pair) => parseInt(pair, 16))
  if (!(await crypto.subtle.verify('HMAC', await key(secret), sig, signedBytes(match[1], raw))))
    bad()
}
export async function signDemo(url, secret, order) {
  const t = Math.floor(Date.now() / 1000)
  const raw = encode(
    JSON.stringify({
      id: crypto.randomUUID(),
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total }
    })
  )
  const mac = await crypto.subtle.sign('HMAC', await key(secret), signedBytes(t, raw))
  const hex = Array.from(new Uint8Array(mac), (x) => x.toString(16).padStart(2, '0')).join('')
  return new Request(new URL('/api/payments/webhook', url), {
    method: 'POST',
    headers: { 'X-Signature': 't=' + t + ',v1=' + hex },
    body: raw
  })
}
