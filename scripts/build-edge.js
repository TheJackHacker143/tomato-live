// Bundle the whole web client, Swagger UI and SQL API. No web requests go to Render.
import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile, copyFile } from 'node:fs/promises'
const assets = {}
async function embed(url, type, path) {
  assets[url] = [type, await readFile(path, 'utf8')]
}
await embed('/', 'text/html', 'client/dist/index.html')
await embed('/tomato.svg', 'image/svg+xml', 'client/dist/tomato.svg')
for (const f of await readdir('client/dist/assets')) {
  await embed(
    '/assets/' + f,
    f.endsWith('.css') ? 'text/css' : 'application/javascript',
    'client/dist/assets/' + f
  )
}
assets['/docs'] = [
  'text/html',
  `<!doctype html><html lang="en"><head><title>Tomato Live | Swagger UI</title>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/docs/swagger-ui.css"></head>
<body style="margin:0"><div id="swagger-ui"></div><script src="/docs/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url:'/openapi.json',dom_id:'#swagger-ui',deepLinking:true,validatorUrl:null})</script></body></html>`
]
await embed('/docs/swagger-ui.css', 'text/css', 'node_modules/swagger-ui-dist/swagger-ui.css')
await embed(
  '/docs/swagger-ui-bundle.js',
  'application/javascript',
  'node_modules/swagger-ui-dist/swagger-ui-bundle.js'
)
await mkdir('dist/server', { recursive: true })
await mkdir('dist/drizzle', { recursive: true })
await writeFile('dist/assets.js', 'export default ' + JSON.stringify(assets))
await build({
  entryPoints: ['server/edge.js'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: 'dist/server/index.js'
})
for (const name of ['0000_core.sql', '0001_routes.sql'])
  await copyFile('server/' + name, 'dist/drizzle/' + name)
try {
  await mkdir('dist/.openai', { recursive: true })
  await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json')
} catch (e) {
  if (e.code !== 'ENOENT') throw e
}
console.log('Built SQL Worker and two ordered schema migrations')
