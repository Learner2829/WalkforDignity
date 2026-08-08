import path from 'node:path'
import fs from 'node:fs'
import express from 'express'
import cors from 'cors'
import { config } from './config.mjs'
import { computeRoute, PROVIDERS } from './routing.mjs'
import { geocode } from './geocode.mjs'
import { seedFromPointsFile, getAllPoints, getSchema, getPoint, createPoint, updatePoint, deletePoint } from './db.mjs'
import { buildExcelBuffer } from './export.mjs'

seedFromPointsFile()

const app = express()
app.use(cors())
app.use(express.json({ limit: '2mb' }))

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    providers: PROVIDERS,
    keysConfigured: {
      mapbox: Boolean(config.mapboxToken),
      googleMaps: Boolean(config.googleMapsApiKey),
      googleRoads: Boolean(config.googleRoadsApiKey),
    },
  })
})

// Points CRUD ---------------------------------------------------------------
app.get('/api/points', (_req, res) => {
  res.json(getAllPoints())
})

app.get('/api/points/:id', (req, res) => {
  const point = getPoint(Number(req.params.id))
  if (!point) return res.status(404).json({ error: 'Point not found' })
  res.json(point)
})

app.post('/api/points', (req, res) => {
  try {
    const { day, date, location, fields } = req.body || {}
    if (!location || location.lat === undefined) {
      return res.status(400).json({ error: 'A location with lat/lng is required' })
    }
    const point = createPoint({ day, date, location, fields })
    res.status(201).json(point)
  } catch (err) {
    res.status(400).json({ error: err.message })
  }
})

app.put('/api/points/:id', (req, res) => {
  try {
    const { day, date, location, fields } = req.body || {}
    const point = updatePoint(Number(req.params.id), { day, date, location, fields })
    if (!point) return res.status(404).json({ error: 'Point not found' })
    res.json(point)
  } catch (err) {
    res.status(400).json({ error: err.message })
  }
})

app.delete('/api/points/:id', (req, res) => {
  const ok = deletePoint(Number(req.params.id))
  if (!ok) return res.status(404).json({ error: 'Point not found' })
  res.json({ ok: true })
})

// Schema: group/field definitions (including user-added fields) --------------
app.get('/api/schema', (_req, res) => {
  res.json(getSchema())
})

app.post('/api/route', async (req, res) => {
  try {
    const { points, provider = 'osrm', highwayStrict = true } = req.body || {}
    const result = await computeRoute(points, { provider, highwayStrict })
    res.json(result)
  } catch (err) {
    res.status(400).json({ error: err.message })
  }
})

app.get('/api/geocode', async (req, res) => {
  try {
    res.json(await geocode(req.query.q))
  } catch (err) {
    res.status(404).json({ error: err.message })
  }
})

// Excel export (live DB data)
app.get('/api/export.xlsx', (_req, res) => {
  try {
    const buffer = buildExcelBuffer()
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="walkfordignity_all_stops.xlsx"',
    )
    res.send(buffer)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ---------------------------------------------------------------------------
// Production: serve the built React app
// ---------------------------------------------------------------------------
if (fs.existsSync(config.clientDist)) {
  app.use(express.static(config.clientDist))
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(config.clientDist, 'index.html'))
  })
}

app.listen(config.port, () => {
  console.log(`[WalkForDignity API] http://localhost:${config.port}`)
  console.log('  providers:', PROVIDERS.join(', '))
  console.log('  sqlite db:', config.dbFile)
})
