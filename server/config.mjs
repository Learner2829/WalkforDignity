import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

dotenv.config({ path: path.join(__dirname, '..', '.env') })

export const config = {
  port: Number(process.env.PORT || 4000),
  mapboxToken: process.env.MAPBOX_TOKEN || '',
  googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
  googleRoadsApiKey: process.env.GOOGLE_ROADS_API_KEY || '',
  googleGeocodeApiKey: process.env.GOOGLE_GEOCODE_API_KEY || '',
  pointsFile:
    process.env.POINTS_FILE ||
    path.join(__dirname, '..', 'client', 'public', 'data', 'points.json'),
  dbFile:
    process.env.DB_FILE || path.join(__dirname, 'data', 'walkfordignity.db'),
  clientDist: path.join(__dirname, '..', 'client', 'dist'),
}
