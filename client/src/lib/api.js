/**
 * Client wrapper for the SQLite-backed API. All requests are proxied through
 * the Express server on /api so keys never reach the browser.
 */

async function request(url, options = {}) {
  const res = await fetch(url, options)
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      message = (await res.json()).error || message
    } catch {
      /* keep default message */
    }
    throw new Error(message)
  }
  if (res.status === 204) return null
  return res.json()
}

function jsonBody(payload) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }
}

/** { meta, points } straight from SQLite. */
export async function fetchPoints() {
  return request('/api/points')
}

/** { groups: [{ key, title, fields: [{ key, label }] }] } */
export async function fetchSchema() {
  return request('/api/schema')
}

export async function updatePoint(id, payload) {
  return request(`/api/points/${id}`, { ...jsonBody(payload), method: 'PUT' })
}

export async function createPoint(payload) {
  return request('/api/points', jsonBody(payload))
}

export async function deletePoint(id) {
  return request(`/api/points/${id}`, { method: 'DELETE' })
}

/** Routing (unchanged behaviour, proxied through the server). */
export async function fetchRoute({ points, provider = 'osrm', highwayStrict = true }) {
  return request('/api/route', jsonBody({ points, provider, highwayStrict }))
}

/** Live geocode helper. */
export async function geocode(query) {
  return request(`/api/geocode?q=${encodeURIComponent(query)}`)
}

export const PROVIDERS = [
  { id: 'osrm', label: 'OSRM · free, no key' },
  { id: 'mapbox', label: 'Mapbox Directions' },
  { id: 'google', label: 'Google Directions' },
]

/**
 * Turn a point (as returned by the API) into the flat field payload the
 * PUT endpoint expects. schema is used to resolve labels for known fields.
 */
export function pointToFieldList(point, schema) {
  const labelFor = (groupKey, fieldKey) => {
    const group = schema?.groups?.find((g) => g.key === groupKey)
    return group?.fields?.find((f) => f.key === fieldKey)?.label || fieldKey
  }
  const fields = []
  for (const [groupKey, values] of Object.entries(point.groups || {})) {
    for (const [fieldKey, value] of Object.entries(values || {})) {
      if (value === undefined || value === null || String(value).trim() === '') continue
      fields.push({ group: groupKey, key: fieldKey, label: labelFor(groupKey, fieldKey), value })
    }
  }
  return fields
}

/** Payload builder for saving a point back to the API. */
export function pointToPayload(point, schema) {
  return {
    day: point.day,
    date: point.date,
    location: point.location || {},
    fields: pointToFieldList(point, schema),
  }
}
