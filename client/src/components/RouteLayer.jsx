import { CircleMarker, Polyline, Popup } from 'react-leaflet'

const ROUTE_STYLE = {
  color: '#1d6ff2',
  weight: 5,
  opacity: 0.85,
}

const EDGE_STYLE = {
  color: '#ffffff',
  weight: 9,
  opacity: 0.35,
}

export default function RouteLayer({ route }) {
  if (!route || !route.geometry || route.geometry.length === 0) return null

  const start = route.geometry[0]
  const end = route.geometry[route.geometry.length - 1]
  const hr = Math.floor(route.durationMin / 60)
  const min = Math.round(route.durationMin % 60)

  return (
    <>
      <Polyline positions={route.geometry} pathOptions={EDGE_STYLE} />
      <Polyline positions={route.geometry} pathOptions={ROUTE_STYLE} />

      <CircleMarker center={start} radius={8} pathOptions={{ color: '#16a34a', fillColor: '#16a34a', fillOpacity: 1 }} />
      <CircleMarker center={end} radius={8} pathOptions={{ color: '#dc2626', fillColor: '#dc2626', fillOpacity: 1 }} />

      <CircleMarker center={start} radius={16} pathOptions={{ color: '#16a34a', weight: 2, fillColor: '#16a34a', fillOpacity: 0.2 }}>
        <Popup>
          <strong>Trip Start</strong>
          <br />
          {start[0].toFixed(5)}, {start[1].toFixed(5)}
        </Popup>
      </CircleMarker>

      <CircleMarker center={end} radius={16} pathOptions={{ color: '#dc2626', weight: 2, fillColor: '#dc2626', fillOpacity: 0.2 }}>
        <Popup>
          <strong>Trip End</strong>
          <br />
          {end[0].toFixed(5)}, {end[1].toFixed(5)}
          <hr />
          {route.distanceKm.toLocaleString()} km · {hr}h {min}m
        </Popup>
      </CircleMarker>
    </>
  )
}
