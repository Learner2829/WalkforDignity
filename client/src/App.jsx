import { useCallback, useEffect, useMemo, useState } from 'react'
import TripMap from './components/TripMap'
import Sidebar from './components/Sidebar'
import TopBar from './components/TopBar'
import {
  fetchPoints,
  fetchSchema,
  fetchRoute,
  updatePoint,
  createPoint,
  deletePoint,
  pointToPayload,
  PROVIDERS,
} from './lib/api'

export default function App() {
  const [points, setPoints] = useState([])
  const [meta, setMeta] = useState(null)
  const [schema, setSchema] = useState({ groups: [] })
  const [loadingData, setLoadingData] = useState(true)
  const [dataError, setDataError] = useState(null)

  const [selected, setSelected] = useState(null)
  const [route, setRoute] = useState(null)
  const [routing, setRouting] = useState(false)
  const [routeError, setRouteError] = useState(null)

  const [provider, setProvider] = useState('osrm')
  const [highwayStrict, setHighwayStrict] = useState(true)
  const [autoRoute, setAutoRoute] = useState(true)

  const [editingId, setEditingId] = useState(null)
  const [saveError, setSaveError] = useState(null)

  const loadData = useCallback(async () => {
    setLoadingData(true)
    setDataError(null)
    try {
      const [data, sch] = await Promise.all([fetchPoints(), fetchSchema()])
      setPoints(data.points || [])
      setMeta(data.meta || null)
      setSchema(sch || { groups: [] })
    } catch (err) {
      setDataError(err.message)
    } finally {
      setLoadingData(false)
    }
  }, [])

  useEffect(() => {
    loadData()
  }, [loadData])

  const runRoute = useCallback(
    async (indices) => {
      const coords = indices
        .map((i) => points[i])
        .filter((p) => p && p.location && Number.isFinite(p.location.lat))
        .map((p) => [p.location.lat, p.location.lng])
      if (coords.length < 2) {
        setRouteError('Need at least 2 geocoded stops to draw a route.')
        setRoute(null)
        return
      }
      setRouting(true)
      setRouteError(null)
      try {
        const result = await fetchRoute({ points: coords, provider, highwayStrict })
        setRoute({ ...result, points: coords })
      } catch (err) {
        setRouteError(err.message)
        setRoute(null)
      } finally {
        setRouting(false)
      }
    },
    [points, provider, highwayStrict],
  )

  const handleMarkerClick = useCallback(
    (point) => {
      setSelected(point)
      setEditingId(null)
      setSaveError(null)
      if (autoRoute) {
        const idx = points.findIndex((p) => p.id === point.id)
        runRoute(Array.from({ length: idx + 1 }, (_, i) => i))
      }
    },
    [autoRoute, points, runRoute],
  )

  const handleMovePoint = useCallback(
    async (id, lat, lng) => {
      const point = points.find((p) => p.id === id)
      if (!point) return
      const moved = {
        ...point,
        location: { ...point.location, lat, lng, geocoded: false, geocoder: null },
      }
      setPoints((prev) => prev.map((p) => (p.id === id ? moved : p)))
      setSelected((cur) => (cur && cur.id === id ? moved : cur))
      try {
        await updatePoint(id, pointToPayload(moved, schema))
        setSaveError(null)
      } catch (err) {
        setSaveError(`Move not saved: ${err.message}`)
      }
    },
    [points, schema],
  )

  const handleSavePoint = useCallback(
    async (pointId, payload) => {
      try {
        const updated = await updatePoint(pointId, payload)
        setPoints((prev) => prev.map((p) => (p.id === pointId ? updated : p)))
        setSelected(updated)
        setEditingId(null)
        setSaveError(null)
        const sch = await fetchSchema()
        setSchema(sch || { groups: [] })
      } catch (err) {
        setSaveError(`Save failed: ${err.message}`)
        throw err
      }
    },
    [],
  )

  const handleAddPoint = useCallback(async () => {
    const base = points.length ? points[points.length - 1] : null
    const location = base
      ? { lat: base.location.lat + 0.02, lng: base.location.lng, geocoded: false, geocoder: null, query: null }
      : { lat: 20.5937, lng: 78.9629, geocoded: false, geocoder: null, query: null }
    try {
      const created = await createPoint({
        day: points.length + 1,
        date: '',
        location,
        fields: [],
      })
      setPoints((prev) => [...prev, created])
      setSelected(created)
      setEditingId(created.id)
      setSaveError(null)
    } catch (err) {
      setSaveError(`Add failed: ${err.message}`)
    }
  }, [points])

  const handleDeleteSelected = useCallback(async () => {
    if (!selected) return
    try {
      await deletePoint(selected.id)
      setPoints((prev) => prev.filter((p) => p.id !== selected.id))
      setSelected(null)
      setEditingId(null)
      setSaveError(null)
    } catch (err) {
      setSaveError(`Delete failed: ${err.message}`)
    }
  }, [selected])

  const drawFullRoute = useCallback(() => {
    runRoute(points.map((_, i) => i))
  }, [points, runRoute])

  const drawRouteToSelected = useCallback(() => {
    if (!selected) return
    const idx = points.findIndex((p) => p.id === selected.id)
    if (idx >= 0) runRoute(Array.from({ length: idx + 1 }, (_, i) => i))
  }, [selected, points, runRoute])

  const clearRoute = useCallback(() => {
    setRoute(null)
    setRouteError(null)
  }, [])

  const stats = useMemo(() => {
    const total = points.length
    const geocoded = points.filter((p) => p.location && p.location.geocoded).length
    const withCoords = points.filter((p) => p.location && Number.isFinite(p.location.lat)).length
    return { total, geocoded, withCoords, pending: total - withCoords }
  }, [points])

  return (
    <div className="app">
      <TopBar
        meta={meta}
        stats={stats}
        provider={provider}
        onProviderChange={setProvider}
        highwayStrict={highwayStrict}
        onHighwayStrictChange={setHighwayStrict}
        autoRoute={autoRoute}
        onAutoRouteChange={setAutoRoute}
        onFullRoute={drawFullRoute}
        onClear={clearRoute}
        onAddPoint={handleAddPoint}
        routing={routing}
        hasRoute={Boolean(route)}
      />

      <main className="map-stage">
        <TripMap
          points={points}
          selected={selected}
          onMarkerClick={handleMarkerClick}
          onMovePoint={handleMovePoint}
          route={route}
          routing={routing}
        />

        <Sidebar
          point={selected}
          schema={schema}
          autoEdit={selected?.id === editingId}
          saveError={saveError}
          route={route}
          routing={routing}
          routeError={routeError}
          onClose={() => {
            setSelected(null)
            setEditingId(null)
          }}
          onRouteToThis={drawRouteToSelected}
          onSave={handleSavePoint}
          onDelete={handleDeleteSelected}
        />

        {loadingData && <div className="toast">Loading trip data…</div>}
        {!loadingData && dataError && (
          <div className="toast error">Data error: {dataError}. Is the API server running?</div>
        )}
        {!loadingData && !dataError && stats.total === 0 && (
          <div className="toast">
            No stops found in the database. Run `npm --prefix server run seed` and refresh.
          </div>
        )}
      </main>
    </div>
  )
}
