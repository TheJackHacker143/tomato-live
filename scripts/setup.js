import { writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'

function newKey() {
  return randomBytes(32).toString('hex')
}

const settings = [
  'JWT_SECRET=' + newKey(),
  'WEBHOOK_SECRET=' + newKey(),
  'ENABLE_EVAL=true',
  'PORT=3000',
  'MONGODB_URI=',
  ''
]
try {
  writeFileSync('.env', settings.join('\n'), { flag: 'wx', mode: 0o600 })
  console.log('Local .env created. Next run npm run dev.')
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  console.log('Kept your existing .env.')
}
