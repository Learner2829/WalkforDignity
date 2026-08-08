import { config } from './config.mjs'

const PHOTON = 'https://photon.komoot.io/api/'
const GOOGLE_GEOCODE = 'https://maps.googleapis.com/maps/api/geocode/json'

/** Geocode a free-text query. Prefers Google if a key is set, else Photon (free, no key). */
export async function geocode(query) {
  const q = String(query || '').trim()
  if (!q) throw new Error('Missing query')
  if (config.googleGeocodeApiKey) {
    try {
      const url =
        `${GOOGLE_GEOCODE}?address=${encodeURIComponent(q)}&region=in&key=${config.googleGeocodeApiKey}`
      const res = await fetch(url)
      const data = await res.json()
      if (data.status === 'OK' && data.results?.length) {
        const r = data.results[0]
        return {
          lat: r.geometry.location.lat,
          lng: r.geometry.location.lng,
          displayName: r.formatted_address,
          provider: 'google',
        }
      }
    } catch {
      /* fall through to Photon */
    }
  }
  const url = `${PHOTON}?q=${encodeURIComponent(q)}&limit=1&lang=en`
  const res = await fetch(url)
  const data = await res.json()
  const feature = data.features?.[0]
  if (!feature) throw new Error(`No result for "${q}"`)
  const [lng, lat] = feature.geometry.coordinates
  const props = feature.properties || {}
  return {
    lat,
    lng,
    displayName: [props.name, props.city, props.state, props.country].filter(Boolean).join(', '),
    provider: 'photon',
  }
}
