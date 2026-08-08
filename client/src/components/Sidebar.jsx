import { useCallback, useEffect, useMemo, useState } from 'react'
import GeoIntelManager from './GeoIntelManager'

// Groups managed by dedicated components (e.g. GeoIntelManager), so they are
// excluded from the generic dynamic field editor and view sections.
const HIDDEN_GROUPS = new Set(['ai_intelligence'])

const PHONE_FIELDS = new Set([
  'districtCollectorMobile',
  'sarpanchMobile',
  'talatiMobile',
  'cscMobile',
  'principalMobile',
  'hospitalContact',
  'policeContact',
  'ngoMobile',
  'reporterMobile',
  'influencerMobile',
  'volunteerMobile',
  'accommodationContact',
])

// Skipped from the dynamic field editor because they are edited in the "Core"
// section at the top of the form (they also live on the points table).
const CORE_DUPLICATES = new Set(['day', 'date'])

function slugify(value) {
  const slug = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
  return slug || `field_${Date.now()}`
}

function Section({ title, entries }) {
  if (!entries || entries.length === 0) return null
  return (
    <section className="meta-section">
      <h4>{title}</h4>
      {entries.map(([label, value, phone, key]) => {
        const display = String(value)
        let content = display
        if (phone) {
          const tel = display.replace(/[^\d+]/g, '')
          if (tel.length >= 6) content = <a href={`tel:${tel}`}>{display}</a>
        }
        return (
          <div className="field" key={key}>
            <span className="field-label">{label}</span>
            <span className="field-value">{content}</span>
          </div>
        )
      })}
    </section>
  )
}

export default function Sidebar({
  point,
  schema,
  autoEdit,
  saveError,
  route,
  routing,
  routeError,
  onClose,
  onRouteToThis,
  onSave,
  onDelete,
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState(null)

  const schemaByGroup = useMemo(() => {
    const map = {}
    for (const g of schema?.groups || []) map[g.key] = g
    return map
  }, [schema])

  const schemaOrder = useMemo(() => (schema?.groups || []).map((g) => g.key), [schema])

  const visibleSchema = useMemo(
    () => ({
      groups: (schema?.groups || []).filter((g) => !HIDDEN_GROUPS.has(g.key)),
    }),
    [schema],
  )

  const labelFor = useMemo(
    () => (groupKey, fieldKey) => {
      const g = schemaByGroup[groupKey]
      const f = g?.fields?.find((x) => x.key === fieldKey)
      return f?.label || fieldKey
    },
    [schemaByGroup],
  )

  function buildDraft(p) {
    const fields = []
    for (const [groupKey, values] of Object.entries(p.groups || {})) {
      if (HIDDEN_GROUPS.has(groupKey)) continue
      for (const [fieldKey, value] of Object.entries(values || {})) {
        if (CORE_DUPLICATES.has(fieldKey)) continue
        fields.push({
          id: `${groupKey}:${fieldKey}`,
          group: groupKey,
          groupTitle: schemaByGroup[groupKey]?.title,
          key: fieldKey,
          label: labelFor(groupKey, fieldKey),
          value: value ?? '',
        })
      }
    }
    return {
      day: p.day ?? '',
      date: p.date ?? '',
      lat: p.location?.lat ?? '',
      lng: p.location?.lng ?? '',
      fields,
    }
  }

  // Reset the form whenever a different point is selected.
  useEffect(() => {
    if (!point) return
    setEditing(Boolean(autoEdit))
    setFormError(null)
    if (autoEdit) setDraft(buildDraft(point))
  }, [point?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the coordinate inputs in sync when the marker is dragged on the map.
  useEffect(() => {
    if (!editing || !draft || !point) return
    const { lat, lng } = point.location || {}
    if (lat === undefined || lng === undefined) return
    setDraft((d) => ({ ...d, lat: lat ?? '', lng: lng ?? '' }))
  }, [point?.location?.lat, point?.location?.lng]) // eslint-disable-line react-hooks/exhaustive-deps

  // Edit-mode sections, grouped by (schema-first) group order.
  const editSections = useMemo(() => {
    if (!draft) return []
    const byGroup = {}
    for (const f of draft.fields) {
      if (!byGroup[f.group]) byGroup[f.group] = []
      byGroup[f.group].push(f)
    }
    return Object.entries(byGroup)
      .sort(([a], [b]) => {
        const ai = schemaOrder.indexOf(a)
        const bi = schemaOrder.indexOf(b)
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
      })
      .map(([g, fields]) => ({ g, title: schemaByGroup[g]?.title || g, fields }))
  }, [draft, schemaOrder, schemaByGroup])

  // View-mode sections, ordered by schema.
  const viewSections = useMemo(() => {
    if (!point) return []
    const groups = point.groups || {}
    const orderIndex = (k) => {
      const i = schemaOrder.indexOf(k)
      return i === -1 ? 999 : i
    }
    return Object.keys(groups)
      .filter((g) => !HIDDEN_GROUPS.has(g))
      .sort((a, b) => orderIndex(a) - orderIndex(b))
      .map((g) => ({
        g,
        title: schemaByGroup[g]?.title || g,
        entries: Object.entries(groups[g] || {})
          .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
          .map(([k, v]) => [labelFor(g, k), v, PHONE_FIELDS.has(k), `${g}:${k}`]),
      }))
      .filter((s) => s.entries.length > 0)
  }, [point, schemaOrder, schemaByGroup, labelFor])

  const handleIntelUpdate = useCallback(
    async (payload) => {
      await onSave(point.id, payload)
    },
    [onSave, point?.id],
  )

  if (!point) {
    return (
      <aside className="sidebar empty">
        <div className="sidebar-hint">
          <div className="hint-icon">📌</div>
          <p>Click any numbered pin to inspect the full metadata for that stop.</p>
          <p>
            Then press <strong>Route to this stop</strong> to draw the National-Highway
            route from Day 1 to that point.
          </p>
          <p>
            Use <strong>Edit</strong> in the panel to change coordinates or metadata, or add new fields.
          </p>
        </div>
      </aside>
    )
  }

  const loc = point.location || {}
  const routeButtonDisabled = routing || !Number.isFinite(loc.lat)
  const routeInfo = route
    ? `~${route.distanceKm.toLocaleString()} km · ${Math.floor(route.durationMin / 60)}h ${Math.round(
        route.durationMin % 60,
      )}m · ${route.stopCount} stops · ${route.provider}`
    : null

  if (!editing || !draft) {
    return (
      <aside className="sidebar open">
        <header className="sidebar-header">
          <div>
            <span className="sidebar-kicker">
              {point.groups?.locationDetails?.date ? `Stop #${point.id} · ${point.groups.locationDetails.date}` : `Stop #${point.id}`}
            </span>
            <h2>{point.groups?.locationDetails?.endPoint || 'Untitled stop'}</h2>
          </div>
          <button className="close-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="sidebar-tags">
          {Number.isFinite(loc.lat) ? (
            <span className="tag">
              {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
            </span>
          ) : (
            <span className="tag warn">Missing coordinates</span>
          )}
          {loc.geocoded && <span className="tag geo">Geocoded · {loc.geocoder}</span>}
          {point.groups?.locationDetails?.routeStatus && (
            <span className="tag status">{point.groups.locationDetails.routeStatus}</span>
          )}
        </div>

        <div className="sidebar-actions">
          <button
            className="btn primary block"
            onClick={onRouteToThis}
            disabled={routeButtonDisabled}
          >
            {routing ? 'Routing…' : 'Route to this stop'}
          </button>
          <div className="btn-row">
            <button className="btn accent block" onClick={startEditing}>
              Edit
            </button>
            <button className="btn danger block" onClick={onDelete}>
              Delete
            </button>
          </div>
        </div>

        <div className="sidebar-body">
          {viewSections.map((s) => (
            <Section key={s.g} title={s.title} entries={s.entries} />
          ))}
          <GeoIntelManager point={point} onUpdate={handleIntelUpdate} />
        </div>

        <footer className="sidebar-footer">
          {routing && <span className="foot-info">Calculating route…</span>}
          {routeError && <span className="foot-info error">{routeError}</span>}
          {saveError && <span className="foot-info error">{saveError}</span>}
          {routeInfo && <span className="foot-info">{routeInfo}</span>}
        </footer>
      </aside>
    )
  }

  function startEditing() {
    setDraft(buildDraft(point))
    setEditing(true)
    setFormError(null)
  }

  function updateField(id, patch) {
    setDraft((d) => ({
      ...d,
      fields: d.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }))
  }

  function addField(entry) {
    setDraft((d) => ({
      ...d,
      fields: [...d.fields, { ...entry, id: `${entry.group}:${entry.key}:${Date.now()}` }],
    }))
  }

  function removeField(id) {
    setDraft((d) => ({ ...d, fields: d.fields.filter((f) => f.id !== id) }))
  }

  async function saveDraft() {
    const lat = parseFloat(draft.lat)
    const lng = parseFloat(draft.lng)
    const hasCoords = draft.lat.toString().trim() !== '' || draft.lng.toString().trim() !== ''
    if (hasCoords && (!Number.isFinite(lat) || !Number.isFinite(lng))) {
      setFormError('Latitude and longitude must both be valid numbers (or both empty).')
      return
    }
    const day = parseInt(draft.day, 10)
    const fields = [
      ...draft.fields
        .filter((f) => f.value !== '' && f.value != null)
        .map((f) => ({ group: f.group, groupTitle: f.groupTitle, key: f.key, label: f.label, value: f.value })),
      ...(draft.day.toString().trim() !== '' || draft.date.trim() !== ''
        ? [
            ...(draft.day.toString().trim() !== '' ? [{ group: 'locationDetails', key: 'day', label: 'Day', value: Number.isNaN(day) ? null : day }] : []),
            ...(draft.date.trim() !== '' ? [{ group: 'locationDetails', key: 'date', label: 'Date', value: draft.date }] : []),
          ]
        : []),
    ].filter((f) => f.value !== '' && f.value != null)
    const payload = {
      day: Number.isNaN(day) ? null : day,
      date: draft.date,
      location: {
        lat: hasCoords ? lat : null,
        lng: hasCoords ? lng : null,
        geocoded: point.location?.geocoded ?? false,
        geocoder: point.location?.geocoder ?? null,
        query: point.location?.query ?? null,
      },
      fields,
    }
    setBusy(true)
    setFormError(null)
    try {
      await onSave(point.id, payload)
      setEditing(false)
      setDraft(null)
    } catch (err) {
      setFormError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="sidebar open">
      <header className="sidebar-header">
        <div>
          <span className="sidebar-kicker">Editing Stop #{point.id}</span>
          <h2>Edit stop & metadata</h2>
        </div>
        <button className="close-btn" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>

      <div className="sidebar-body edit-body">
        <section className="meta-section">
          <h4>Core</h4>
          <label className="edit-field">
            <span>Day</span>
            <input
              type="number"
              value={draft.day}
              onChange={(e) => setDraft((d) => ({ ...d, day: e.target.value }))}
            />
          </label>
          <label className="edit-field">
            <span>Date</span>
            <input
              type="text"
              placeholder="DD-MM-YYYY"
              value={draft.date}
              onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))}
            />
          </label>
          <div className="edit-row">
            <label className="edit-field">
              <span>Latitude</span>
              <input
                type="number"
                step="any"
                placeholder="23.0912"
                value={draft.lat}
                onChange={(e) => setDraft((d) => ({ ...d, lat: e.target.value }))}
              />
            </label>
            <label className="edit-field">
              <span>Longitude</span>
              <input
                type="number"
                step="any"
                placeholder="72.6600"
                value={draft.lng}
                onChange={(e) => setDraft((d) => ({ ...d, lng: e.target.value }))}
              />
            </label>
          </div>
        </section>

        {editSections.map((s) => (
          <section className="meta-section" key={s.g}>
            <h4>{s.title}</h4>
            {s.fields.map((f) => (
              <div className="edit-row" key={f.id}>
                <label className="edit-field edit-field-label">
                  <input
                    type="text"
                    title="Field label"
                    value={f.label}
                    onChange={(e) => updateField(f.id, { label: e.target.value })}
                  />
                </label>
                <label className="edit-field edit-field-value">
                  <input
                    type="text"
                    value={f.value}
                    onChange={(e) => updateField(f.id, { value: e.target.value })}
                  />
                </label>
                <button
                  className="icon-btn"
                  title="Remove this field"
                  onClick={() => removeField(f.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </section>
        ))}

        <AddFieldForm schema={visibleSchema} onAdd={addField} />
      </div>

      <footer className="sidebar-footer footer-col">
        {(formError || saveError) && (
          <span className="foot-info error">{formError || saveError}</span>
        )}
        <div className="btn-row">
          <button className="btn accent block" onClick={saveDraft} disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
          <button className="btn ghost-dark block" onClick={() => { setEditing(false); setDraft(null) }} disabled={busy}>
            Cancel
          </button>
        </div>
      </footer>
    </aside>
  )
}

function AddFieldForm({ schema, onAdd }) {
  const [choice, setChoice] = useState('__custom')
  const [useNewGroup, setUseNewGroup] = useState(false)
  const [group, setGroup] = useState(schema?.groups?.[0]?.key || '')
  const [groupKey, setGroupKey] = useState('')
  const [groupTitle, setGroupTitle] = useState('')
  const [key, setKey] = useState('')
  const [label, setLabel] = useState('')
  const [value, setValue] = useState('')

  const groups = schema?.groups || []
  const presetGroup = choice !== '__custom'
    ? groups.find((g) => choice.startsWith(`${g.key}:`))
    : null

  function handleFieldPick(v) {
    setChoice(v)
    if (v === '__custom') return
    const idx = v.indexOf(':')
    const gKey = v.slice(0, idx)
    const fKey = v.slice(idx + 1)
    const g = groups.find((x) => x.key === gKey)
    const f = g?.fields?.find((x) => x.key === fKey)
    if (g) setGroup(gKey)
    if (f) {
      setKey(fKey)
      setLabel(f.label)
    }
    setUseNewGroup(false)
    setGroupKey('')
    setGroupTitle('')
    setValue('')
  }

  function handleAdd() {
    const isCustom = choice === '__custom'
    const finalGroup = isCustom ? (useNewGroup ? slugify(groupKey) : group) : group
    if (!finalGroup) return
    if (isCustom && !key.trim()) return
    const finalKey = isCustom ? slugify(key) : key
    const g = groups.find((x) => x.key === finalGroup)
    onAdd({
      group: finalGroup,
      groupTitle: isCustom
        ? useNewGroup
          ? groupTitle.trim() || finalGroup
          : undefined
        : g?.title,
      key: finalKey,
      label: label.trim() || finalKey,
      value,
    })
    setKey('')
    setLabel('')
    setValue('')
  }

  const ready = choice === '__custom' ? Boolean(key.trim()) : Boolean(key && group)

  return (
    <section className="meta-section add-field">
      <h4>+ Add field</h4>
      <label className="edit-field">
        <span>Field</span>
        <select value={choice} onChange={(e) => handleFieldPick(e.target.value)}>
          <option value="__custom">Custom field…</option>
          {groups.map((g) => (
            <optgroup key={g.key} label={g.title}>
              {g.fields.map((f) => (
                <option key={`${g.key}:${f.key}`} value={`${g.key}:${f.key}`}>
                  {f.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      {presetGroup && (
        <div className="add-field-note">
          Will be added under <strong>{presetGroup.title}</strong>
        </div>
      )}

      {choice === '__custom' && (
        <>
          <label className="edit-field">
            <span>Group</span>
            <select
              value={useNewGroup ? '__new' : group}
              onChange={(e) => {
                const v = e.target.value
                setUseNewGroup(v === '__new')
                if (v !== '__new') setGroup(v)
              }}
            >
              {groups.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.title || g.key}
                </option>
              ))}
              <option value="__new">+ New group…</option>
            </select>
          </label>

          {useNewGroup && (
            <>
              <label className="edit-field">
                <span>New group key</span>
                <input
                  type="text"
                  placeholder="e.g. transport"
                  value={groupKey}
                  onChange={(e) => setGroupKey(e.target.value)}
                />
              </label>
              <label className="edit-field">
                <span>New group title</span>
                <input
                  type="text"
                  placeholder="e.g. Transport & Vehicles"
                  value={groupTitle}
                  onChange={(e) => setGroupTitle(e.target.value)}
                />
              </label>
            </>
          )}

          <label className="edit-field">
            <span>Field key</span>
            <input
              type="text"
              placeholder="e.g. vehicleNumber"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <label className="edit-field">
            <span>Label</span>
            <input
              type="text"
              placeholder="e.g. Vehicle Number"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
        </>
      )}

      <label className="edit-field">
        <span>Value</span>
        <input
          type="text"
          placeholder="Information for this stop"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <div className="btn-row">
        <button className="btn accent block" onClick={handleAdd} disabled={!ready}>
          Add to this stop
        </button>
      </div>
    </section>
  )
}
