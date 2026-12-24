import { Server } from 'socket.io'
import { verifyToken } from './auth.js'
import { subscribe } from './tracking.js'

// For judges and other HTTP clients. Validate ownership before opening SSE.
export async function streamOrder(db, req, res) {
  function send(event, data) {
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
  }
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no'
  })
  const stop = await subscribe(db, req.user, req.params.id, send, () => res.end())
  if (res.destroyed || res.writableEnded) return stop()
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000)
  res.on('close', () => {
    clearInterval(heartbeat)
    stop()
  })
}

// For React. One connection follows one authorized order.
export function attachSockets(server, db) {
  const io = new Server(server)
  io.use((socket, next) => {
    try {
      socket.user = verifyToken(socket.handshake.auth.token)
      next()
    } catch {
      next(new Error('Invalid token'))
    }
  })
  io.on('connection', async (socket) => {
    try {
      const orderId = socket.handshake.auth.orderId
      const send = (type, data) => socket.emit(type, data)
      const finish = () => {
        socket.emit('complete')
        socket.disconnect()
      }
      const stop = await subscribe(db, socket.user, orderId, send, finish)
      if (!socket.connected) return stop()
      socket.once('disconnect', stop)
    } catch {
      socket.emit('tracking_error', 'Cannot track this order')
      socket.disconnect()
    }
  })
  return io
}
