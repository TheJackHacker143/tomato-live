import api from './app.js'
import assets from '../dist/assets.js'

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const path = url.pathname === '/docs/' ? '/docs' : url.pathname
    if (['GET', 'HEAD'].includes(request.method) && Object.hasOwn(assets, path)) {
      const [type, text] = assets[path]
      return new Response(request.method === 'HEAD' ? null : text, {
        headers: {
          'Content-Type': type + '; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': path.startsWith('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache'
        }
      })
    }
    return api.fetch(request, env, ctx)
  },
  scheduled: api.scheduled
}
