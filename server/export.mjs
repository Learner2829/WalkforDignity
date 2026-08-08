import XLSX from 'xlsx'
import { getAllPoints, getSchema } from './db.mjs'

/** Always-first columns that are not part of any group. */
const LEAD_COLUMNS = [
  { label: 'ID', get: (p) => p.id },
  { label: 'Day', get: (p) => p.day ?? '' },
  { label: 'Date', get: (p) => p.date ?? '' },
  { label: 'Latitude', get: (p) => p.location?.lat ?? '' },
  { label: 'Longitude', get: (p) => p.location?.lng ?? '' },
]

// LLM output is not consistent about key casing/spacing. Match whatever variant
// the model happened to use so exports still show the data in a readable form.
const NAME_KEYS = ['name', 'Name', 'title', 'Title', 'placeName', 'institution', 'Institution']
const VALUE_KEYS = [
  ['Address', ['address', 'Address']],
  ['Phone', ['phone', 'Phone', 'contact', 'Contact', 'contactNumber', 'Contact Number', 'mobile', 'Mobile', 'telephone', 'Telephone']],
  ['Distance (km)', ['distance_km', 'Distance from input coordinates (km)', 'distanceKm', 'distance', 'Distance']],
  ['Latitude', ['latitude', 'Latitude']],
  ['Longitude', ['longitude', 'Longitude']],
  ['Source', ['source', 'Source']],
]
const KNOWN_KEYS = new Set([...NAME_KEYS, ...VALUE_KEYS.flatMap(([, keys]) => keys)])

const ACRO = new Set(['CSC', 'PHC', 'CHC', 'NGO', 'ATM', 'IT', 'GPS'])

function titleCase(key) {
  return String(key)
    .replace(/_/g, ' ')
    .split(' ')
    .map((w) => (ACRO.has(w.toUpperCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
}

function pickValue(item, keys) {
  if (!item || typeof item !== 'object') return undefined
  for (const k of keys) {
    if (item[k] !== undefined && item[k] !== null && String(item[k]).trim() !== '') return item[k]
  }
  return undefined
}

/**
 * Turn the stringified AI JSON into readable multi-line text. "Not Available"
 * placeholders are skipped to keep the cell clean.
 */
function formatAiData(raw) {
  if (!raw) return ''
  let data
  try {
    data = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    return String(raw)
  }
  if (!data || typeof data !== 'object') return String(data ?? '')

  const blocks = []
  for (const [category, items] of Object.entries(data)) {
    if (!Array.isArray(items) || items.length === 0) continue
    const lines = [titleCase(category)]
    for (const item of items) {
      const name = pickValue(item, NAME_KEYS)
      lines.push(`  \u2022 ${name ?? '(unnamed)'}`)
      for (const [label, keys] of VALUE_KEYS) {
        const v = pickValue(item, keys)
        if (v === undefined || v === null) continue
        const s = String(v).trim()
        if (s === '' || s === 'Not Available') continue
        lines.push(`    ${label}: ${s}`)
      }
      for (const [k, v] of Object.entries(item || {})) {
        if (KNOWN_KEYS.has(k)) continue
        if (v === undefined || v === null || String(v).trim() === '' || String(v).trim() === 'Not Available') continue
        lines.push(`    ${titleCase(k)}: ${v}`)
      }
    }
    blocks.push(lines.join('\n'))
  }
  return blocks.join('\n\n')
}

function buildColumns(schema) {
  const cols = LEAD_COLUMNS.map((c) => ({ ...c }))
  const used = new Set(cols.map((c) => c.label))

  for (const g of schema?.groups || []) {
    // AI data is exported as its own formatted column at the end.
    if (g.key === 'ai_intelligence') continue
    for (const f of g.fields || []) {
      // Day / Date already exported as leading columns from the points table.
      if (g.key === 'locationDetails' && (f.key === 'day' || f.key === 'date')) continue
      let header = f.label || f.key
      let n = 1
      while (used.has(header)) {
        n += 1
        header = `${f.label || f.key} (${g.title}${n > 2 ? ` ${n - 1}` : ''})`
      }
      used.add(header)
      const groupKey = g.key
      cols.push({
        label: header,
        get: (p) => p.groups?.[groupKey]?.[f.key] ?? '',
      })
    }
  }

  cols.push({
    label: 'AI Geo-Intelligence',
    get: (p) => formatAiData(p.groups?.ai_intelligence?.geo_intel_data),
  })
  return cols
}

/** Build an .xlsx buffer of every stop and its full metadata (live from the DB). */
export function buildExcelBuffer() {
  const { points } = getAllPoints()
  const schema = getSchema()
  const cols = buildColumns(schema)
  const header = cols.map((c) => c.label)
  const rows = points.map((p) => cols.map((c) => c.get(p)))

  const ws = XLSX.utils.aoa_to_sheet([header, ...rows])
  ws['!cols'] = cols.map((c) =>
    c.label === 'AI Geo-Intelligence'
      ? { wch: 70 }
      : { wch: Math.max(10, Math.min(45, c.label.length + 5)) },
  )

  // Let Excel wrap the multi-line AI text (newlines in the cell only render when
  // wrap text is on; leave the row heights auto so Excel fits the wrapped text).
  const aiCol = cols.length - 1
  for (let r = 1; r <= rows.length; r++) {
    const addr = XLSX.utils.encode_cell({ r, c: aiCol })
    if (ws[addr]) ws[addr].s = { alignment: { wrapText: true } }
  }

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'All Stops')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}
