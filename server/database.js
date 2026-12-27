import mysql from 'mysql2/promise'
import { readFileSync } from 'node:fs'
import { reserveMySQL, acceptMySQL } from './mysql-dispatch.js'

// Both adapters expose first(), all() and atomic batches to the shared API.
function adapter(client) {
  function prepare(text) {
    function bind(...values) {
      async function run(connection = client) {
        const [data] = await connection.execute(text, values)
        return Array.isArray(data)
          ? { results: data, meta: { changes: 0 } }
          : { results: [], meta: { changes: data.affectedRows } }
      }
      return { run, all: () => run(), first: async () => (await run()).results[0] ?? null }
    }
    return { bind }
  }
  return { kind: 'mysql', prepare }
}

export async function connectMySQL(url) {
  if (!url) throw Error('Set MYSQL_URL to a MySQL 8 database')
  const pool = mysql.createPool({
    uri: url,
    connectionLimit: 16,
    flags: '-FOUND_ROWS',
    serverPublicKey: process.env.MYSQL_SERVER_KEY_FILE
      ? readFileSync(process.env.MYSQL_SERVER_KEY_FILE, 'utf8')
      : undefined,
    ...(process.env.MYSQL_CA_FILE ? { ssl: { ca: readFileSync(process.env.MYSQL_CA_FILE) } } : {})
  })
  try {
    const schema = readFileSync(new URL('./mysql.sql', import.meta.url), 'utf8')
    for (const query of schema.split(';')) if (query.trim()) await pool.query(query)
  } catch (e) {
    await pool.end()
    throw e
  }

  // Hold one connection per transaction. A deadlock rolls back the entire attempt.
  const configured = new WeakSet()
  async function transaction(action) {
    for (let attempt = 1; ; attempt++) {
      const conn = await pool.getConnection()
      try {
        if (!configured.has(conn.connection)) {
          await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED')
          configured.add(conn.connection)
        }
        await conn.beginTransaction()
        const value = await action(adapter(conn), conn)
        await conn.commit()
        return value
      } catch (error) {
        await conn.rollback()
        if (error.code !== 'ER_LOCK_DEADLOCK' || attempt >= 4) throw error
      } finally {
        conn.release()
      }
    }
  }
  return {
    ...adapter(pool),
    close: () => pool.end(),
    transaction,
    reserve: (job, radius) => transaction((tx) => reserveMySQL(tx, job, radius)),
    accept: (id, offer) => transaction((tx) => acceptMySQL(tx, id, offer)),
    batch: (statements) =>
      transaction(async (_tx, conn) => {
        const results = []
        for (const statement of statements) results.push(await statement.run(conn))
        return results
      })
  }
}
