import { useMemo, useState } from 'react'
import { LOOKS_LIKE_PROMPT, parseLenientJson } from '../lib/lenientJson'

const TABS = [
  { id: 'view', label: 'View' },
  { id: 'prompt', label: 'Generate Prompt' },
  { id: 'paste', label: 'Paste JSON' },
]

const KNOWN_ACRONYMS = new Set(['CSC', 'PHC', 'CHC', 'NGO', 'ATM', 'IT', 'GPS'])

function titleCaseWord(word) {
  const upper = word.toUpperCase()
  if (KNOWN_ACRONYMS.has(upper)) return upper
  return word.charAt(0).toUpperCase() + word.slice(1)
}

function formatCategory(key) {
  return String(key)
    .replace(/_/g, ' ')
    .split(' ')
    .map(titleCaseWord)
    .join(' ')
}

// LLMs return field keys in inconsistent casing/spacing (e.g. "Name" vs "name",
// "Contact Number" vs "contact_number"). Pick the first key that has a value.
const NAME_KEYS = ['name', 'Name', 'title', 'Title', 'placeName', 'institution', 'Institution']
const VALUE_KEYS = [
  ['Address', ['address', 'Address']],
  ['Phone', ['phone', 'Phone', 'contact', 'Contact', 'contactNumber', 'Contact Number', 'mobile', 'Mobile', 'telephone', 'Telephone']],
  ['Distance', ['distance_km', 'Distance from input coordinates (km)', 'distanceKm', 'distance', 'Distance']],
  ['Latitude', ['latitude', 'Latitude']],
  ['Longitude', ['longitude', 'Longitude']],
  ['Source', ['source', 'Source']],
]
const KNOWN_KEYS = new Set([
  ...NAME_KEYS,
  ...VALUE_KEYS.flatMap(([, keys]) => keys),
])

function pickValue(item, keys) {
  if (!item || typeof item !== 'object') return undefined
  for (const k of keys) {
    if (item[k] !== undefined && item[k] !== null && String(item[k]).trim() !== '') return item[k]
  }
  return undefined
}

function formatFieldKey(key) {
  return String(key)
    .replace(/_/g, ' ')
    .split(' ')
    .map(titleCaseWord)
    .join(' ')
}

function buildPrompt(lat, lng) {
  return `You are an expert Geo-Information and Location Intelligence Agent.

INPUT
Latitude,Longitude: ${lat}, ${lng}
Search Radius: 10 km

OBJECTIVE
Using the provided GPS coordinates, identify ALL relevant places, institutions, offices, and contacts located within a 10 km radius.

Rules

1. Use the given latitude and longitude as the center point.
2. Search only within a 10 km radius.
3. Include every verified result found within the radius.
4. Sort every category by distance (nearest first).
5. Never invent names, phone numbers, or contacts.
6. If information cannot be verified, return "Not Available".
7. Include: Name, Address, Latitude, Longitude, Distance from input coordinates (km), Contact Number (if available), Source.
8. If multiple results exist, return all of them.
9. Output valid, STRICT JSON only, and nothing else. Follow the exact rules below:
   a. Return ONLY the JSON object — no markdown code fences (no \`\`\`json), no prose, no comments, no explanations before or after.
   b. Use double quotes (") for every key and every string value — never single quotes (') and never unquoted keys.
   c. No trailing commas — every comma must be followed by another key/value pair, a closing }, or a closing ].
   d. Use JSON literals true / false / null — never True / False / None.
   e. The response must parse with a standard JSON.parse() with zero edits.

Find ALL available records within 10 km for:
• District Collector Office
• Gram Panchayat
• Sarpanch
• Talati
• CSC Centres
• Government Schools
• Private Schools
• Colleges
• Hospitals
• PHCs
• CHCs
• Police Stations
• NGOs
• Labour Chowks
• Worker Clusters
• Local Media Offices
• Reporters
• Local Influencers
• Volunteer Groups
• Hotels
• Guest Houses
• Dharamshalas
• Lodges
• Medical Stores
• Ambulance Services
• Local Sponsors
• Community Halls
• Government Offices
• Banks
• ATMs
• Bus Stops
• Railway Stations
• Public Toilets
• Drinking Water Facilities

Return JSON in the following format:
{
"input_location": {
"latitude": "${lat}",
"longitude": "${lng}",
"radius_km": 10
},
"district_collector_offices": [],
"gram_panchayats": [],
"sarpanchs": [],
"talatis": [],
"csc_centres": [],
"schools": [],
"colleges": [],
"hospitals": [],
"phcs": [],
"police_stations": [],
"ngos": [],
"labour_chowks": [],
"worker_clusters": [],
"media": [],
"reporters": [],
"influencers": [],
"volunteers": [],
"accommodations": [],
"medical_support": [],
"local_sponsors": [],
"government_offices": [],
"banks": [],
"bus_stops": [],
"railway_stations": [],
"other_nearby_places": []
}
`
}

/**
 * Build the flat field payload the API expects, preserving every existing
 * group value and merging the AI JSON under `ai_intelligence.geo_intel_data`.
 */
function buildPayload(point, parsedData) {
  const fields = []
  for (const [groupKey, values] of Object.entries(point.groups || {})) {
    for (const [fieldKey, value] of Object.entries(values || {})) {
      if (value === undefined || value === null || String(value).trim() === '') continue
      fields.push({ group: groupKey, key: fieldKey, value })
    }
  }
  fields.push({
    group: 'ai_intelligence',
    key: 'geo_intel_data',
    value: JSON.stringify(parsedData),
  })
  return {
    day: point.day,
    date: point.date,
    location: point.location || {},
    fields,
  }
}

/**
 * Same as buildPayload but EXCLUDES the AI-generated data, so the server's
 * field writer (which replaces a point's values with the given list) deletes
 * only `ai_intelligence.geo_intel_data` and keeps everything else.
 */
function buildPayloadWithoutIntel(point) {
  const fields = []
  for (const [groupKey, values] of Object.entries(point.groups || {})) {
    for (const [fieldKey, value] of Object.entries(values || {})) {
      if (groupKey === 'ai_intelligence' && fieldKey === 'geo_intel_data') continue
      if (value === undefined || value === null || String(value).trim() === '') continue
      fields.push({ group: groupKey, key: fieldKey, value })
    }
  }
  return {
    day: point.day,
    date: point.date,
    location: point.location || {},
    fields,
  }
}

export default function GeoIntelManager({ point, onUpdate }) {
  const [activeTab, setActiveTab] = useState('view')
  const [jsonInput, setJsonInput] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [saved, setSaved] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [copySuccess, setCopySuccess] = useState(false)

  const lat = point?.location?.lat
  const lng = point?.location?.lng
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng)
  const prompt = hasCoords ? buildPrompt(lat, lng) : null

  const parsed = useMemo(() => {
    const raw = point?.groups?.ai_intelligence?.geo_intel_data
    if (!raw) return null
    try {
      const data = typeof raw === 'string' ? JSON.parse(raw) : raw
      return data && typeof data === 'object' ? data : null
    } catch {
      return null
    }
  }, [point])

  const categories = useMemo(
    () =>
      parsed
        ? Object.entries(parsed).filter(([, v]) => Array.isArray(v) && v.length > 0)
        : [],
    [parsed],
  )

  async function handleCopy() {
    if (!prompt) return
    try {
      await navigator.clipboard.writeText(prompt)
      setCopySuccess(true)
      setTimeout(() => setCopySuccess(false), 2000)
    } catch {
      setError('Could not copy to clipboard. Copy the text manually.')
    }
  }

  async function handleSave() {
    setError(null)
    setSaved(false)
    setDeleted(false)
    if (!jsonInput.trim()) {
      setError('Paste some JSON first before saving.')
      return
    }
    let parsedData
    try {
      parsedData = parseLenientJson(jsonInput)
    } catch (err) {
      if (LOOKS_LIKE_PROMPT.test(jsonInput)) {
        setError(
          'That looks like the prompt text, not a JSON response. Paste the LLM\u2019s JSON output instead.',
        )
      } else {
        setError(`Invalid JSON: ${err.message}${err.hint ? ` \u2014 ${err.hint}` : ''}`)
      }
      return
    }
    setSaving(true)
    try {
      await onUpdate(buildPayload(point, parsedData))
      setJsonInput('')
      setActiveTab('view')
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    } catch (err) {
      setError(`Save failed: ${err.message}`)
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteIntel() {
    if (!parsed) return
    if (!window.confirm('Delete ONLY the AI-generated data for this stop? All other metadata is kept.')) return
    setError(null)
    setSaved(false)
    setDeleted(false)
    setDeleting(true)
    try {
      await onUpdate(buildPayloadWithoutIntel(point))
      setDeleted(true)
      setTimeout(() => setDeleted(false), 2500)
    } catch (err) {
      setError(`Delete failed: ${err.message}`)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <section className="intel-panel">
      <div className="intel-head">
        <h4>AI Geo-Intelligence</h4>
        <span className="intel-status">
          {hasCoords ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : 'No coordinates'}
        </span>
      </div>

      <div className="intel-tabs">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`intel-tab${activeTab === t.id ? ' active' : ''}`}
            onClick={() => {
              setActiveTab(t.id)
              setError(null)
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="intel-error">{error}</div>}
      {saved && <div className="intel-success">Saved. AI data is now stored for this stop.</div>}
      {deleted && <div className="intel-success">AI data removed. All other metadata is kept.</div>}

      {activeTab === 'view' && (
        <div className="intel-body">
          {!parsed ? (
            <div className="intel-empty">
              No AI data for this stop yet. Use the &ldquo;Generate Prompt&rdquo; tab to build a
              query, then paste the LLM JSON into &ldquo;Paste JSON&rdquo;.
            </div>
          ) : categories.length === 0 ? (
            <div className="intel-empty">
              AI data is saved for this stop, but the JSON does not contain any non-empty
              category arrays to display.
            </div>
          ) : (
            categories.map(([key, items]) => (
              <div className="intel-category" key={key}>
                <h5>{formatCategory(key)}</h5>
                {items.map((item, i) => {
                  const name = pickValue(item, NAME_KEYS)
                  const extras = Object.entries(item || {}).filter(([k]) => !KNOWN_KEYS.has(k))
                  return (
                    <div className="intel-item" key={`${key}:${i}`}>
                      {name != null && <div className="intel-item-name">{name}</div>}
                      {VALUE_KEYS.map(([label, keys]) => {
                        const v = pickValue(item, keys)
                        if (v == null) return null
                        return (
                          <div className="intel-item-line" key={label}>
                            <span>{label}:</span> {v}
                          </div>
                        )
                      })}
                      {extras.map(([k, v]) => {
                        if (v === undefined || v === null || String(v).trim() === '') return null
                        return (
                          <div className="intel-item-line" key={k}>
                            <span>{formatFieldKey(k)}:</span> {String(v)}
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            ))
          )}
          {parsed && (
            <div className="btn-row intel-delete-row">
              <button
                className="btn danger block"
                onClick={handleDeleteIntel}
                disabled={deleting}
              >
                {deleting ? 'Deleting…' : 'Delete AI data for this stop'}
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'prompt' && (
        <div className="intel-body">
          {prompt ? (
            <>
              <textarea className="intel-textarea" readOnly value={prompt} rows={18} />
              <div className="btn-row">
                <button className="btn accent block" onClick={handleCopy}>
                  {copySuccess ? 'Copied ✓' : 'Copy to Clipboard'}
                </button>
              </div>
            </>
          ) : (
            <div className="intel-empty">
              This stop has no coordinates, so a prompt cannot be generated.
            </div>
          )}
        </div>
      )}

      {activeTab === 'paste' && (
        <div className="intel-body">
          <textarea
            className="intel-textarea"
            placeholder="Paste the LLM JSON response here. Markdown fences (```json) are stripped automatically."
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            rows={18}
          />
          <div className="btn-row">
            <button className="btn accent block" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving…' : 'Save to this stop'}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
