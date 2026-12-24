// A single fetch helper for all React components. Never log credentials.
export function createApi(log, base = '') {
  return async function request(path, actor, body, options = {}) {
    const headers = { 'Content-Type': 'application/json' }
    if (actor) headers.Authorization = 'Bearer ' + actor.token
    if (options.key) headers['Idempotency-Key'] = options.key
    const method = body === undefined ? 'GET' : 'POST'
    const response = await fetch(base + '/api/' + path, {
      method,
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    })
    const data = await response.json()
    const safe = path === 'demo' ? { message: 'Test accounts created. Tokens hidden.' } : data
    log({ method, path: path.replace(/[a-f0-9-]{36}/g, ':id'), code: response.status, data: safe })
    if (options.race) return response.status
    if (!response.ok) throw Error(data.error.message)
    return data
  }
}
