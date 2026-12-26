import { MongoClient } from 'mongodb'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

// Local mode launches a real mongod. A replica set is needed for transactions.
// Atlas users can directly set MONGODB_URI and skip this helper.
export async function startLocalMongo(temporary = false) {
  const { MongoMemoryReplSet } = await import('mongodb-memory-server-core')
  const instance = {
    args: process.platform === 'win32' ? [] : ['--nounixsocket'],
    launchTimeout: 30000
  }
  if (!temporary) {
    instance.port = Number(process.env.LOCAL_MONGO_PORT || 27027)
    instance.dbPath = resolve('data')
    await mkdir(instance.dbPath, { recursive: true })
  }
  return MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [instance]
  })
}

export async function connect(uri) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 })
  await client.connect()
  try {
    const database = client.db()
    const hello = await database.command({ hello: 1 })
    if (!hello.setName && hello.msg !== 'isdbgrid') {
      throw Error('Use a MongoDB replica set. For local development leave MONGODB_URI empty.')
    }

    const db = {
      client,
      actors: database.collection('actors'),
      riders: database.collection('riders'),
      orders: database.collection('orders'),
      payments: database.collection('payments'),
      limits: database.collection('limits')
    }

    // MongoDB uses this index for the nearest-rider search.
    await db.riders.createIndex({ pool: 1, point: '2dsphere' })
    // Submit all order indexes together to reduce round trips on a cold start.
    await db.orders.createIndexes([
      { key: { customer_id: 1, key: 1 }, unique: true },
      { key: { nextAttempt: 1 }, sparse: true },
      { key: { 'offer.rider_id': 1, 'offer.expires': 1 } },
      { key: { 'offer.offer_id': 1 }, unique: true, sparse: true },
      { key: { rider_id: 1, status: 1 } },
      { key: { batch_id: 1 }, sparse: true }
    ])
    await db.payments.createIndex({ order_id: 1 }, { unique: true })
    await db.limits.createIndex({ deleteAt: 1 }, { expireAfterSeconds: 0 })
    return db
  } catch (error) {
    await client.close()
    throw error
  }
}

// Ek transaction ke saare writes saath mein commit ya rollback hote hain.
// The MongoDB driver retries transient conflicts. Keep HTTP calls outside.
export function transaction(db, work) {
  return db.client.withSession((session) =>
    session.withTransaction(() => work(session), {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' }
    })
  )
}
