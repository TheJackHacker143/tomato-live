import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

// A small D1-compatible adapter for local development and integration tests.
export function connectSQLite(path = process.env.SQLITE_PATH || './data/tomato.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const conn = new DatabaseSync(path)
  conn.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;')
  const migrations = ['0000_core.sql', '0001_routes.sql']
  conn.exec('BEGIN IMMEDIATE')
  try {
    const applied = conn.prepare('PRAGMA user_version').get().user_version
    if (applied > migrations.length) throw Error('Database is newer than this application')
    for (const file of migrations.slice(applied)) {
      conn.exec(readFileSync(new URL('./' + file, import.meta.url), 'utf8'))
    }
    conn.exec('PRAGMA user_version=' + migrations.length)
    conn.exec('COMMIT')
  } catch (e) {
    conn.exec('ROLLBACK')
    throw e
  }
  const cache = new Map()
  function prepare(text) {
    if (!cache.has(text)) cache.set(text, conn.prepare(text))
    const stmt = cache.get(text)
    return {
      bind(...values) {
        const args = text.includes('?1')
          ? [Object.fromEntries(values.map((v, i) => ['?' + (i + 1), v]))]
          : values
        return {
          first() {
            return stmt.get(...args) ?? null
          },
          all() {
            const results = stmt.all(...args)
            return { results, meta: { changes: conn.prepare('SELECT changes() AS n').get().n } }
          }
        }
      }
    }
  }
  return {
    kind: 'sqlite',
    close: () => conn.close(),
    conn,
    prepare,
    batch(statements) {
      conn.exec('BEGIN IMMEDIATE')
      try {
        const out = statements.map((s) => s.all())
        conn.exec('COMMIT')
        return out
      } catch (e) {
        conn.exec('ROLLBACK')
        throw e
      }
    }
  }
}
