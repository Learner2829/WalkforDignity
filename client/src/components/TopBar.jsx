const PROVIDERS = [
  { id: 'osrm', label: 'OSRM · free, no key' },
  { id: 'mapbox', label: 'Mapbox Directions' },
  { id: 'google', label: 'Google Directions' },
]

export default function TopBar({
  meta,
  stats,
  provider,
  onProviderChange,
  highwayStrict,
  onHighwayStrictChange,
  autoRoute,
  onAutoRouteChange,
  onFullRoute,
  onClear,
  onAddPoint,
  routing,
  hasRoute,
}) {
  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark">W</div>
        <div className="brand-text">
          <h1>Walk For Dignity</h1>
          <span className="brand-sub">All India Trip · Interactive GIS Map</span>
        </div>
      </div>

      <div className="stats">
        <span className="stat">
          <b>{stats.total}</b> stops plotted
        </span>
        <span className="stat">
          <b>{stats.geocoded}</b> auto-geocoded
        </span>
        <span className={`stat ${stats.pending ? 'warn' : 'ok'}`}>
          <b>{stats.pending}</b> pending coords
        </span>
      </div>

      <div className="controls">
        <label className="field">
          <span>Routing</span>
          <select value={provider} onChange={(e) => onProviderChange(e.target.value)}>
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        <label className="toggle">
          <input
            type="checkbox"
            checked={highwayStrict}
            onChange={(e) => onHighwayStrictChange(e.target.checked)}
          />
          <span>Highway-strict</span>
        </label>

        <label className="toggle">
          <input
            type="checkbox"
            checked={autoRoute}
            onChange={(e) => onAutoRouteChange(e.target.checked)}
          />
          <span>Route on click</span>
        </label>

        <button className="btn primary" onClick={onFullRoute} disabled={routing}>
          {routing ? 'Routing…' : 'Draw Full Route'}
        </button>
        <button className="btn primary" onClick={onAddPoint}>
          + New Stop
        </button>
        <a className="btn primary" href="/api/export.xlsx">
          Export Excel
        </a>
        <button className="btn ghost" onClick={onClear} disabled={!hasRoute || routing}>
          Clear Route
        </button>
      </div>
    </header>
  )
}
