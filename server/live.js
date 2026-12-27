import { sql, delay } from './validation.js'
import { readOrder } from './orders.js'
import { snapshot } from './tracking.js'
export function stream(db, initial, user, signal, expiresAt) {
  const enc = new TextEncoder()
  let stopped = false,
    current = initial,
    version = 0,
    last = '',
    lastWrite = 0
  const body = new ReadableStream({
    async pull(controller) {
      while (!stopped && !signal.aborted && Date.now() < expiresAt) {
        if (version) {
          await delay(850)
          if (stopped || signal.aborted) break
          current = await readOrder(db, initial.id, user)
        }
        const data = snapshot(current)
        const stamp = [
          data.version,
          current.seq,
          Boolean(data.location),
          current.partner_status
        ].join('-')
        let chunk = ''
        if (version && data.version > version + 1) {
          const changes = await sql(
            db,
            `SELECT * FROM history WHERE order_id=? AND version>?
            AND version<? ORDER BY version`,
            initial.id,
            version,
            data.version
          ).all()
          for (const event of changes.results) {
            chunk +=
              'event: status\ndata: ' +
              JSON.stringify({ ...event, paid: Boolean(event.paid) }) +
              '\n\n'
          }
        }
        if (stamp !== last) {
          chunk += 'id: ' + stamp + '\nevent: tracking\ndata: ' + JSON.stringify(data) + '\n\n'
          version = data.version
          last = stamp
        } else if (Date.now() - lastWrite > 12000) chunk = ': heartbeat\n\n'
        if (stopped) return
        if (chunk) {
          controller.enqueue(enc.encode(chunk))
          lastWrite = Date.now()
          if (['DELIVERED', 'CANCELLED'].includes(data.status)) controller.close()
          return
        }
      }
      if (!stopped) controller.close()
    },
    cancel() {
      stopped = true
    }
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no'
    }
  })
}
