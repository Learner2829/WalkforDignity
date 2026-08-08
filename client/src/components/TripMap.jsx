import { useEffect, useMemo, useRef } from 'react'
import { MapContainer, TileLayer, Marker, useMap } from 'react-leaflet'
import MarkerClusterGroup from 'react-leaflet-cluster'
import L from 'leaflet'
import RouteLayer from './RouteLayer'

function makeIcon(point, isSelected) {
  const day = point.day ?? point.id
  return L.divIcon({
    className: 'trip-marker',
    html: `
      <div class="pin${isSelected ? ' active' : ''}${point.location?.geocoded ? ' geocoded' : ''}">
        <span>${day}</span>
      </div>`,
    iconSize: isSelected ? [34, 34] : [28, 28],
    iconAnchor: isSelected ? [17, 17] : [14, 14],
  })
}

function FlyTo({ point }) {
  const map = useMap()
  useEffect(() => {
    if (!point) return
    map.flyTo([point.location.lat, point.location.lng], Math.max(map.getZoom(), 11), {
      duration: 0.9,
    })
  }, [point, map])
  return null
}

/** Draggable marker for the selected stop (drag updates coordinates live). */
function SelectedMarker({ point, onMovePoint }) {
  const markerRef = useRef()
  return (
    <Marker
      ref={markerRef}
      position={[point.location.lat, point.location.lng]}
      draggable
      zIndexOffset={1000}
      icon={makeIcon(point, true)}
      eventHandlers={{
        click: () => {},
        dragend: () => {
          const m = markerRef.current
          if (!m) return
          const latlng = m.getLatLng()
          onMovePoint(point.id, latlng.lat, latlng.lng)
        },
      }}
    />
  )
}

export default function TripMap({ points, selected, onMarkerClick, onMovePoint, route, routing }) {
  const selectedId = selected?.id ?? null

  const markers = useMemo(
    () =>
      points
        .filter((p) => p.location && Number.isFinite(p.location.lat))
        .filter((p) => p.id !== selectedId) // selected stop rendered as a draggable marker
        .map((p) => (
          <Marker
            key={p.id}
            position={[p.location.lat, p.location.lng]}
            icon={makeIcon(p, false)}
            eventHandlers={{ click: () => onMarkerClick(p) }}
          />
        )),
    [points, selectedId, onMarkerClick],
  )

  const hasSelectedCoords =
    selected && selected.location && Number.isFinite(selected.location.lat)

  return (
    <MapContainer
      center={[22.85, 79.02]}
      zoom={5}
      minZoom={4}
      maxZoom={18}
      worldCopyJump
      className="leaflet-map"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />

      <MarkerClusterGroup chunkedLoading maxClusterRadius={55} showCoverageOnHover={false}>
        {markers}
      </MarkerClusterGroup>

      {hasSelectedCoords && <SelectedMarker point={selected} onMovePoint={onMovePoint} />}

      <RouteLayer route={route} />

      <FlyTo point={selected} />
      {routing && <div className="map-badge">Calculating highway-strict route…</div>}
    </MapContainer>
  )
}
