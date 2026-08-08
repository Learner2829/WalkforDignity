import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { config } from './config.mjs'
import { DEFAULT_GROUPS, DEFAULT_GROUP_MAP, defaultLabel } from './fieldGroups.mjs'

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------
fs.mkdirSync(path.dirname(config.dbFile), { recursive: true })
export const db = new DatabaseSync(config.dbFile)

db.exec('PRAGMA journal_mode = WAL;')
db.exec('PRAGMA foreign_keys = ON;')

db.exec(`
  CREATE TABLE IF NOT EXISTS group_defs (
    key        TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS fields (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    group_key  TEXT NOT NULL REFERENCES group_defs(key) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    label      TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    UNIQUE(group_key, key)
  );

  CREATE TABLE IF NOT EXISTS points (
    id         INTEGER PRIMARY KEY,
    day        INTEGER,
    date       TEXT,
    lat        REAL,
    lng        REAL,
    geocoded   INTEGER NOT NULL DEFAULT 0,
    geocoder   TEXT,
    query      TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS point_values (
    point_id INTEGER NOT NULL REFERENCES points(id) ON DELETE CASCADE,
    field_id INTEGER NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
    value    TEXT,
    PRIMARY KEY (point_id, field_id)
  );

  -- Tracks whether points.json changed since the last seed, so the database
  -- is re-imported automatically on boot without wiping UI-saved data.
  CREATE TABLE IF NOT EXISTS sync_meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_fields_group   ON fields(group_key);
  CREATE INDEX IF NOT EXISTS idx_values_point   ON point_values(point_id);
  CREATE INDEX IF NOT EXISTS idx_values_field   ON point_values(field_id);
`)

// ---------------------------------------------------------------------------
// Prepared statements
// ---------------------------------------------------------------------------
const stmts = {
  groupCount: db.prepare('SELECT COUNT(*) AS c FROM group_defs'),
  pointCount: db.prepare('SELECT COUNT(*) AS c FROM points'),
  maxPointId: db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM points'),
  syncMetaGet: db.prepare('SELECT value FROM sync_meta WHERE key = ?'),
  syncMetaSet: db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)'),
  nextGroupOrder: db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM group_defs'),
  nextFieldOrder: db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM fields WHERE group_key = ?'),
  getGroup: db.prepare('SELECT * FROM group_defs WHERE key = ?'),
  insertGroup: db.prepare('INSERT INTO group_defs (key, title, sort_order) VALUES (?, ?, ?)'),
  getField: db.prepare('SELECT * FROM fields WHERE group_key = ? AND key = ?'),
  insertField: db.prepare('INSERT INTO fields (group_key, key, label, sort_order) VALUES (?, ?, ?, ?)'),
  insertPoint: db.prepare(
    'INSERT INTO points (id, day, date, lat, lng, geocoded, geocoder, query) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ),
  updatePoint: db.prepare(
    `UPDATE points SET day = ?, date = ?, lat = ?, lng = ?, geocoded = ?, geocoder = ?, query = ?,
     updated_at = datetime('now') WHERE id = ?`,
  ),
  getPointRow: db.prepare('SELECT * FROM points WHERE id = ?'),
  deletePointRow: db.prepare('DELETE FROM points WHERE id = ?'),
  deletePointValues: db.prepare('DELETE FROM point_values WHERE point_id = ?'),
  insertValue: db.prepare('INSERT OR REPLACE INTO point_values (point_id, field_id, value) VALUES (?, ?, ?)'),
  pointValues: db.prepare(
    `SELECT pv.value AS value, f.key AS field_key, f.group_key AS group_key, f.id AS field_id
     FROM point_values pv
     JOIN fields f ON f.id = pv.field_id
     WHERE pv.point_id = ?
     ORDER BY f.group_key, f.sort_order, f.key`,
  ),
  schema: db.prepare(
    `SELECT g.key AS group_key, g.title AS group_title, g.sort_order AS group_order,
            f.key AS field_key, f.label AS field_label, f.sort_order AS field_order
     FROM group_defs g
     JOIN fields f ON f.group_key = g.key
     ORDER BY g.sort_order, g.key, f.sort_order, f.key`,
  ),
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function ensureGroup(key, title) {
  const cleanKey = String(key || '').trim()
  if (!cleanKey) throw new Error('Field group key is required')
  const existing = stmts.getGroup.get(cleanKey)
  if (existing) return cleanKey
  const next = stmts.nextGroupOrder.get().m + 10
  stmts.insertGroup.run(cleanKey, String(title || cleanKey).trim() || cleanKey, next)
  return cleanKey
}

function ensureField(groupKey, fieldKey, label) {
  const cleanKey = String(fieldKey || '').trim()
  if (!cleanKey) throw new Error('Field key is required')
  const existing = stmts.getField.get(groupKey, cleanKey)
  if (existing) return existing.id
  const next = stmts.nextFieldOrder.get(groupKey).m + 1
  const lbl = String(label ?? defaultLabel(groupKey, cleanKey) ?? cleanKey)
  stmts.insertField.run(groupKey, cleanKey, lbl, next)
  return stmts.getField.get(groupKey, cleanKey).id
}

/**
 * Make sure every field defined in DEFAULT_GROUPS exists in the schema, even
 * when no stop has a value for it yet. Otherwise the schema (and the "Add
 * field" picker built from it) would silently omit empty fields.
 */
function ensureDefaultSchema() {
  for (const g of DEFAULT_GROUPS) {
    const groupKey = ensureGroup(g.key, g.title)
    for (const fieldKey of Object.keys(g.labels || {})) {
      ensureField(groupKey, fieldKey, g.labels[fieldKey])
    }
  }
}

ensureDefaultSchema()

function toLocation(row) {
  return {
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    geocoded: Boolean(row.geocoded),
    geocoder: row.geocoder ?? null,
    query: row.query ?? null,
  }
}

function pointFromRow(row) {
  if (!row) return null
  const groups = {}
  for (const v of stmts.pointValues.all(row.id)) {
    if (!groups[v.group_key]) groups[v.group_key] = {}
    if (v.value !== null && v.value !== '') groups[v.group_key][v.field_key] = v.value
  }
  return {
    id: row.id,
    day: row.day ?? null,
    date: row.date ?? null,
    location: toLocation(row),
    groups,
  }
}

/** Store a flat field list [{group, key, label, value}] against a point id. */
function writePointValues(pointId, fields) {
  const sorted = Array.isArray(fields) ? fields : []
  const updateFieldOrder = db.prepare('UPDATE fields SET sort_order = ? WHERE id = ?')
  stmts.deletePointValues.run(pointId)
  sorted.forEach((entry, index) => {
    if (entry.value === undefined || entry.value === null || String(entry.value).trim() === '') return
    const groupKey = ensureGroup(entry.group, entry.groupTitle)
    const fieldId = ensureField(groupKey, entry.key, entry.label)
    stmts.insertValue.run(pointId, fieldId, entry.value)
    updateFieldOrder.run(index, fieldId)
  })
}

// ---------------------------------------------------------------------------
// Seeding / auto-sync from points.json
// ---------------------------------------------------------------------------

/** Flatten a point's groups into the flat field list the writer expects. */
function flattenGroups(p) {
  const fields = []
  for (const [groupKey, values] of Object.entries(p.groups || {})) {
    for (const [fieldKey, value] of Object.entries(values || {})) {
      fields.push({
        group: groupKey,
        groupTitle: DEFAULT_GROUP_MAP[groupKey]?.title,
        key: fieldKey,
        label: defaultLabel(groupKey, fieldKey) || fieldKey,
        value,
      })
    }
  }
  return fields
}

function insertPointFromJson(p, fallbackId) {
  const id = p.id ?? fallbackId
  const loc = p.location || {}
  stmts.insertPoint.run(
    id,
    p.day ?? null,
    p.date ?? null,
    loc.lat ?? null,
    loc.lng ?? null,
    loc.geocoded ? 1 : 0,
    loc.geocoder ?? null,
    loc.query ?? null,
  )
  writePointValues(id, flattenGroups(p))
  return id
}

/**
 * Overwrite a point's core data and its JSON-defined fields while keeping any
 * DB-only field values (e.g. geo_intel_data added from the UI) intact.
 */
function mergePointFromJson(id, p) {
  const loc = p.location || {}
  stmts.updatePoint.run(
    p.day ?? null,
    p.date ?? null,
    loc.lat ?? null,
    loc.lng ?? null,
    loc.geocoded ? 1 : 0,
    loc.geocoder ?? null,
    loc.query ?? null,
    id,
  )
  const jsonFields = flattenGroups(p)
  const jsonKeys = new Set(jsonFields.map((f) => `${f.group}:${f.key}`))
  const preserved = stmts.pointValues
    .all(id)
    .filter((v) => !jsonKeys.has(`${v.group_key}:${v.field_key}`))
    .map((v) => ({ group: v.group_key, key: v.field_key, value: v.value }))
  writePointValues(id, [...jsonFields, ...preserved])
}

function currentFileHash() {
  if (!fs.existsSync(config.pointsFile)) return null
  return crypto.createHash('sha256').update(fs.readFileSync(config.pointsFile)).digest('hex')
}

function storedFileHash() {
  return stmts.syncMetaGet.get('points_file_hash')?.value ?? null
}

function recordFileHash(hash) {
  stmts.syncMetaSet.run('points_file_hash', hash)
}

/**
 * Import client/public/data/points.json into SQLite.
 *
 *  - Fresh/empty database: full seed.
 *  - Existing database with an unchanged points.json: no-op.
 *  - points.json changed since the last seed: re-import changed points while
 *    preserving DB-only field values (e.g. AI geo-intel data) and DB-only
 *    points (e.g. stops added from the UI).
 */
export function seedFromPointsFile() {
  if (!fs.existsSync(config.pointsFile)) return
  let payload
  try {
    payload = JSON.parse(fs.readFileSync(config.pointsFile, 'utf-8'))
  } catch (err) {
    console.warn('[db] could not read points.json for seeding:', err.message)
    return
  }
  const source = payload.points || []
  const hash = currentFileHash()
  const pointCount = stmts.pointCount.get().c

  if (pointCount === 0) {
    db.exec('BEGIN')
    try {
      source.forEach((p, idx) => insertPointFromJson(p, idx + 1))
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    recordFileHash(hash)
    console.log(`[db] seeded ${source.length} points from ${config.pointsFile}`)
    return
  }

  if (hash === storedFileHash()) return

  db.exec('BEGIN')
  try {
    source.forEach((p, idx) => {
      const id = p.id ?? idx + 1
      if (stmts.getPointRow.get(id)) mergePointFromJson(id, p)
      else insertPointFromJson(p, id)
    })
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  recordFileHash(hash)
  console.log(`[db] synced ${source.length} points from ${config.pointsFile} (file changed)`)
}

// ---------------------------------------------------------------------------
// Public queries
// ---------------------------------------------------------------------------
export function getAllPoints() {
  const rows = db.prepare('SELECT * FROM points ORDER BY id').all()
  const points = rows.map(pointFromRow)
  const withCoords = points.filter((p) => Number.isFinite(p.location.lat)).length
  const geocoded = points.filter((p) => p.location.geocoded).length
  return {
    meta: {
      totalPoints: points.length,
      withCoordinates: withCoords,
      geocoded,
      needsGeocoding: points.length - withCoords,
      storedIn: 'sqlite',
      dbFile: config.dbFile,
    },
    points,
  }
}

export function getSchema() {
  const groups = {}
  for (const r of stmts.schema.all()) {
    if (!groups[r.group_key]) {
      groups[r.group_key] = { key: r.group_key, title: r.group_title, fields: [] }
    }
    groups[r.group_key].fields.push({ key: r.field_key, label: r.field_label })
  }
  const ordered = Object.values(groups).sort((a, b) => {
    const ai = DEFAULT_GROUPS.findIndex((g) => g.key === a.key)
    const bi = DEFAULT_GROUPS.findIndex((g) => g.key === b.key)
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi) || a.key.localeCompare(b.key)
  })
  return { groups: ordered }
}

export function getPoint(id) {
  return pointFromRow(stmts.getPointRow.get(id))
}

export function createPoint({ day, date, location = {}, fields = [] }) {
  const nextId = stmts.maxPointId.get().m + 1
  const loc = location || {}
  stmts.insertPoint.run(
    nextId,
    day ?? null,
    date ?? null,
    loc.lat ?? null,
    loc.lng ?? null,
    loc.geocoded ? 1 : 0,
    loc.geocoder ?? null,
    loc.query ?? null,
  )
  writePointValues(nextId, fields)
  return getPoint(nextId)
}

export function updatePoint(id, { day, date, location = {}, fields = [] }) {
  const existing = stmts.getPointRow.get(id)
  if (!existing) return null
  const loc = location || {}
  stmts.updatePoint.run(
    day ?? null,
    date ?? null,
    loc.lat ?? null,
    loc.lng ?? null,
    loc.geocoded ? 1 : 0,
    loc.geocoder ?? null,
    loc.query ?? null,
    id,
  )
  writePointValues(id, fields)
  return getPoint(id)
}

export function deletePoint(id) {
  return stmts.deletePointRow.run(id).changes > 0
}
