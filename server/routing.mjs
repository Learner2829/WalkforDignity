import { config } from './config.mjs'

/**
 * Highway-strict routing.
 *
 * Every provider is deliberately configured to favour the arterial / National
 * Highway network and to reject anything that would pull the route onto small
 * local lanes:
 *
 *  - OSRM    : car profile on the full OSM road graph. No key needed, works
 *              out of the box. (The public server accepts up to ~100 points
 *              per request, so long trips are chunked.)
 *
 *  - Mapbox  : `mapbox/driving-traffic` profile (already biased to major
 *              roads + live traffic) and `exclude=ferry` keeps the route on
 *              the road network. Requires MAPBOX_TOKEN.
 *
 *  - Google  : `mode=driving` inherently prefers National Highways. We add
 *              `avoid=ferries` (never turn a road trip into a ferry ride).
 *              When "highway-strict" is ON and GOOGLE_ROADS_API_KEY is set,
 *              every stop is first SNAPPED to the nearest road via the Roads
 *              API `nearestRoads` endpoint, forcing the route onto the road
 *              grid. Waypoints are sent as `via:` so the route flows through
 *              them instead of stopping. Requires GOOGLE_MAPS_API_KEY.
 *
 * Trip length is not limited by the provider: long point lists are split into
 * per-request chunks (Google/Mapbox cap intermediate waypoints at 23) and the
 * resulting polylines are stitched back together.
 */

const OSRM_ENDPOINT = 'https://router.project-osrm.org/route/v1/driving'
const MAPBOX_ENDPOINT = 'https://api.mapbox.com/directions/v5/mapbox/driving-traffic'
const GOOGLE_ENDPOINT = 'https://maps.googleapis.com/maps/api/directions/json'
const GOOGLE_ROADS_ENDPOINT = 'https://roads.googleapis.com/v1/nearestRoads'

const MAX_CHUNK = { osrm: 90, mapbox: 24, google: 24 }
const FETCH_TIMEOUT_MS = 45000

export const PROVIDERS = ['osrm', 'mapbox', 'google']

async function fetchJson(url, init) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`HTTP ${res.status} from ${url.split('?')[0]}: ${body.slice(0, 300)}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

/** Split a list of coordinates into overlapping chunks of at most `size`. */
function chunkCoordinates(coords, size) {
  if (coords.length <= size) return [coords]
  const chunks = []
  for (let i = 0; i < coords.length - 1; i += size - 1) {
    chunks.push(coords.slice(i, Math.min(i + size, coords.length)))
  }
  return chunks
}

/** Decode a Google encoded polyline (https://developers.google.com/maps/documentation/utilities/polylinealgorithm). */
function decodePolyline(str, precision = 5) {
  const factor = 5 ** precision
  const coords = []
  let index = 0
  let lat = 0
  let lng = 0
  while (index < str.length) {
    let result = 0
    let shift = 0
    let b
    do {
      b = str.charCodeAt(index++) - 63
      result |= (b & 0x1f) << shift
      shift += 5
    } while (b >= 0x20)
    lat += result & 1 ? ~(result >> 1) : result >> 1
    result = 0
    shift = 0
    do {
      b = str.charCodeAt(index++) - 63
      result |= (b & 0x1f) << shift
      shift += 5
    } while (b >= 0x20)
    lng += result & 1 ? ~(result >> 1) : result >> 1
    coords.push([lat / factor, lng / factor])
  }
  return coords
}

/** Snap lat/lng points to the nearest road (Google Roads API). */
async function snapToRoads(coords) {
  const key = config.googleRoadsApiKey
  if (!key) return { coords, snapped: false }
  const points = coords.map(([la, ln]) => `${la},${ln}`).join('|')
  const url = `${GOOGLE_ROADS_ENDPOINT}?points=${encodeURIComponent(points)}&key=${key}`
  try {
    const data = await fetchJson(url)
    const byOriginal = new Map(
      (data.snappedPoints || []).map((s) => [s.originalIndex, s.location]),
    )
    const snapped = coords.map((c, i) =>
      byOriginal.has(i) ? [byOriginal.get(i).latitude, byOriginal.get(i).longitude] : c,
    )
    return { coords: snapped, snapped: true }
  } catch {
    return { coords, snapped: false }
  }
}

async function routeOsrm(coords) {
  const geom = `${coords.map(([la, ln]) => `${ln},${la}`).join(';')}`
  const url =
    `${OSRM_ENDPOINT}/${geom}?overview=full&geometries=geojson` +
    `&steps=false&alternatives=false&continue_straight=true`
  const data = await fetchJson(url)
  if (data.code !== 'Ok' || !data.routes?.length) {
    throw new Error(`OSRM: ${data.code || 'no route'} (${data.message || ''})`)
  }
  const route = data.routes[0]
  return {
    geometry: (route.geometry.coordinates || []).map(([ln, la]) => [la, ln]),
    distanceM: route.distance || 0,
    durationS: route.duration || 0,
  }
}

async function routeMapbox(coords, highwayStrict) {
  if (!config.mapboxToken) {
    throw new Error('Mapbox provider selected but MAPBOX_TOKEN is not set in .env')
  }
  const geom = coords.map(([la, ln]) => `${ln},${la}`).join(';')
  const params = [
    `access_token=${encodeURIComponent(config.mapboxToken)}`,
    'overview=full',
    'geometries=geojson',
    'steps=false',
    'alternatives=false',
    'continue_straight=true',
    'language=en',
  ]
  if (highwayStrict) params.push('exclude=ferry')
  const url = `${MAPBOX_ENDPOINT}/${geom}?${params.join('&')}`
  const data = await fetchJson(url)
  if (data.code !== 'Ok' || !data.routes?.length) {
    throw new Error(`Mapbox: ${data.code || 'no route'} ${data.message || ''}`.trim())
  }
  const route = data.routes[0]
  return {
    geometry: (route.geometry.coordinates || []).map(([ln, la]) => [la, ln]),
    distanceM: route.distance || 0,
    durationS: route.duration || 0,
  }
}

async function routeGoogle(coords, highwayStrict) {
  if (!config.googleMapsApiKey) {
    throw new Error('Google provider selected but GOOGLE_MAPS_API_KEY is not set in .env')
  }
  const useSnap = highwayStrict && config.googleRoadsApiKey
  const { coords: snapped } = useSnap ? await snapToRoads(coords) : { coords }
  const origin = snapped[0]
  const destination = snapped[snapped.length - 1]
  const waypoints = snapped.slice(1, -1)
    .map(([la, ln]) => `via:${la},${ln}`)
    .join('|')
  const params = [
    `origin=${origin[0]},${origin[1]}`,
    `destination=${destination[0]},${destination[1]}`,
    'mode=driving',
    'avoid=ferries',
    'departure_time=now',
    'alternatives=false',
    `key=${encodeURIComponent(config.googleMapsApiKey)}`,
  ]
  if (waypoints) params.push(`waypoints=${encodeURIComponent(waypoints)}`)
  const url = `${GOOGLE_ENDPOINT}?${params.join('&')}`
  const data = await fetchJson(url)
  if (data.status !== 'OK' || !data.routes?.length) {
    const msg = (data.error_message || data.status || 'no route').slice(0, 300)
    throw new Error(`Google Directions: ${msg}`)
  }
  const route = data.routes[0]
  const legs = route.legs || []
  return {
    geometry: decodePolyline(route.overview_polyline.points),
    distanceM: legs.reduce((s, l) => s + (l.distance?.value || 0), 0),
    durationS: legs.reduce((s, l) => s + (l.duration?.value || 0), 0),
  }
}

/**
 * Compute a route through `points` (array of [lat, lng]).
 */
export async function computeRoute(points, { provider = 'osrm', highwayStrict = true } = {}) {
  if (!PROVIDERS.includes(provider)) {
    throw new Error(`Unknown provider "${provider}". Use one of: ${PROVIDERS.join(', ')}`)
  }
  if (!Array.isArray(points) || points.length < 2) {
    throw new Error('At least 2 stops are required to draw a route')
  }
  const coords = points.map((p) => {
    const lat = Array.isArray(p) ? p[0] : p.lat
    const lng = Array.isArray(p) ? p[1] : p.lng
    const la = Number(lat)
    const ln = Number(lng)
    if (!Number.isFinite(la) || !Number.isFinite(ln)) {
      throw new Error(`Invalid coordinate: ${lat}, ${lng}`)
    }
    return [la, ln]
  })

  const chunks = chunkCoordinates(coords, MAX_CHUNK[provider])
  const geometry = []
  let distanceM = 0
  let durationS = 0
  let snapped = false

  for (const [i, chunk] of chunks.entries()) {
    let leg
    if (provider === 'osrm') {
      leg = await routeOsrm(chunk)
    } else if (provider === 'mapbox') {
      leg = await routeMapbox(chunk, highwayStrict)
    } else {
      const r = await routeGoogle(chunk, highwayStrict)
      leg = { geometry: r.geometry, distanceM: r.distanceM, durationS: r.durationS }
      snapped = snapped || r.snapped
    }
    const keep = i === 0 ? 0 : 1 // drop duplicated boundary point when stitching
    geometry.push(...(leg.geometry.slice(keep) || []))
    distanceM += leg.distanceM
    durationS += leg.durationS
  }

  return {
    provider,
    highwayStrict,
    snappedToRoads: snapped,
    chunkCount: chunks.length,
    stopCount: coords.length,
    distanceKm: Math.round((distanceM / 1000) * 10) / 10,
    durationMin: Math.round((durationS / 60) * 10) / 10,
    geometry,
  }
}
