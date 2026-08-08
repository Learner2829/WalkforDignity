/**
 * Re-seed the SQLite database from points.json.
 * Backs up the current DB, deletes it, and re-imports
 * client/public/data/points.json. Existing DB data is NOT merged.
 * Run with: npm --prefix server run seed
 */
import fs from 'node:fs'
import { config } from './config.mjs'

function resetDb() {
  const backup = `${config.dbFile}.bak`
  for (const f of [config.dbFile, `${config.dbFile}-wal`, `${config.dbFile}-shm`]) {
    if (fs.existsSync(f) && f === config.dbFile) fs.copyFileSync(f, backup)
    if (fs.existsSync(f)) fs.rmSync(f, { force: true })
  }
}

console.log(`db file : ${config.dbFile}`)
resetDb()

const { db, seedFromPointsFile, getAllPoints } = await import('./db.mjs')
seedFromPointsFile()

const { meta, points } = getAllPoints()
const groups = db.prepare('SELECT COUNT(*) c FROM group_defs').get().c
const fields = db.prepare('SELECT COUNT(*) c FROM fields').get().c
console.log(`seeded  : ${points.length} points (${meta.withCoordinates} with coords)`)
console.log(`schema  : ${groups} groups / ${fields} fields`)
console.log(`backup  : ${config.dbFile}.bak (previous data)`)
