import { connectSQLite } from '../server/sqlite.js'
import { connectMySQL } from '../server/database.js'
import { randomUUID } from 'node:crypto'

// Never reuse a deployment database for tests. MySQL requires an explicit URL for an empty schema.
export async function isolatedDB() {
  if (!process.env.TEST_MYSQL_URL) return connectSQLite(':memory:')
  const db = await connectMySQL(process.env.TEST_MYSQL_URL)
  const row = await db.prepare('SELECT COUNT(*) n FROM actors').bind().first()
  if (row.n) {
    await db.close()
    throw Error('Choose a fresh, empty test database')
  }
  return db
}
export function testSettings() {
  return { JWT_SECRET: randomUUID(), WEBHOOK_SECRET: randomUUID(), ENABLE_EVAL: 'true' }
}
