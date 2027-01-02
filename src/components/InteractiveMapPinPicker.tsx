import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { MapPin, Minus, Plus, Search, X } from 'lucide-react'
import { parseMapPinInput } from '../lib/openPlay'

export interface MapPin {
  lat: number
  lng: number
}

export interface PickedPlace {
  name?: string
  address?: string
  city?: string
  lat: number
  lng: number
}

interface NominatimHit {
  place_id: number
  display_name: string
  lat: string
  lon: string
  name?: string
  address?: {
    city?: string
    town?: string
    municipality?: string
    village?: string
    road?: string
    suburb?: string
  }
}

const TILE_SIZE = 256
const DEFAULT_CENTER: MapPin = { lat: 6.1164, lng: 125.1716 }
const MIN_ZOOM = 5
const MAX_ZOOM = 18

function clampLat(lat: number): number {
  return Math.max(-85.0511, Math.min(85.0511, lat))
}

function wrapLng(lng: number): number {
  let n = lng
  while (n < -180) n += 360
  while (n > 180) n -= 360
  return n
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

function latLngToWorldPx(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * 2 ** zoom
  const sLat = clampLat(lat)
  const rad = (sLat * Math.PI) / 180
  const x = ((wrapLng(lng) + 180) / 360) * scale
  const y = (0.5 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / (2 * Math.PI)) * scale
  return { x, y }
}

function worldPxToLatLng(x: number, y: number, zoom: number): MapPin {
  const scale = TILE_SIZE * 2 ** zoom
  const lng = wrapLng((x / scale) * 360 - 180)
  const n = Math.PI - (2 * Math.PI * y) / scale
  const lat = clampLat((180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))))
  return { lat: round6(lat), lng: round6(lng) }
}

/**
 * Dependency-free OpenStreetMap slippy map pin picker with:
 * - "Find on map" search (Nominatim PH) + direct `lat, lng` / Google Maps URL paste
 * - Click map to drop pin
 * - Drag map to pan, drag pin marker to fine-tune
 * - Zoom + / − and Clear pin buttons (all >= 48px touch targets)
 */
export function InteractiveMapPinPicker({
  id = 'host-place-pin',
  pin,
  onChange,
  onPlacePicked,
}: {
  id?: string
  pin: MapPin | null
  onChange: (pin: MapPin | null) => void
  onPlacePicked?: (place: PickedPlace) => void
}) {
  const [center, setCenter] = useState<MapPin>(pin ?? DEFAULT_CENTER)
  const [zoom, setZoom] = useState(pin ? 15 : 13)
  const [query, setQuery] = useState(pin ? `${pin.lat}, ${pin.lng}` : '')
  const [results, setResults] = useState<NominatimHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [mapSize, setMapSize] = useState({ width: 420, height: 256 })

  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    kind: 'pan' | 'pin'
    startX: number
    startY: number
    startCenterPx: { x: number; y: number }
    moved: boolean
    pointerId: number
  } | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setMapSize({ width: Math.round(rect.width), height: Math.round(rect.height) })
      }
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Keep map centered if an external edit populates a pin (e.g. loading an existing event)
  const prevPinKeyRef = useRef<string>('')
  useEffect(() => {
    const key = pin ? `${pin.lat},${pin.lng}` : ''
    if (pin && key !== prevPinKeyRef.current) {
      setCenter(pin)
    }
    prevPinKeyRef.current = key
  }, [pin])

  const centerPx = useMemo(() => latLngToWorldPx(center.lat, center.lng, zoom), [center, zoom])
  const tileRange = useMemo(() => {
    const maxIndex = 2 ** zoom - 1
    const left = centerPx.x - mapSize.width / 2
    const top = centerPx.y - mapSize.height / 2
    const minTx = Math.floor(left / TILE_SIZE)
    const maxTx = Math.floor((left + mapSize.width) / TILE_SIZE)
    const minTy = Math.max(0, Math.floor(top / TILE_SIZE))
    const maxTy = Math.min(maxIndex, Math.floor((top + mapSize.height) / TILE_SIZE))
    const tiles: Array<{ key: string; url: string; x: number; y: number }> = []
    for (let tx = minTx; tx <= maxTx; tx += 1) {
      const wrappedTx = ((tx % (maxIndex + 1)) + (maxIndex + 1)) % (maxIndex + 1)
      for (let ty = minTy; ty <= maxTy; ty += 1) {
        tiles.push({
          key: `${zoom}/${tx}/${ty}`,
          url: `https://tile.openstreetmap.org/${zoom}/${wrappedTx}/${ty}.png`,
          x: tx * TILE_SIZE - left,
          y: ty * TILE_SIZE - top,
        })
      }
    }
    return tiles
  }, [centerPx, mapSize.width, mapSize.height, zoom])

  const pinScreen = useMemo(() => {
    if (!pin) return null
    const p = latLngToWorldPx(pin.lat, pin.lng, zoom)
    return {
      x: p.x - (centerPx.x - mapSize.width / 2),
      y: p.y - (centerPx.y - mapSize.height / 2),
    }
  }, [pin, zoom, centerPx, mapSize.width, mapSize.height])

  function handleQueryChange(next: string) {
    setQuery(next)
    setSearchError(null)
    const parsed = parseMapPinInput(next)
    if (parsed) {
      setCenter(parsed)
      setZoom((z) => Math.max(z, 15))
      setResults([])
      prevPinKeyRef.current = `${parsed.lat},${parsed.lng}`
      onChange(parsed)
    }
  }

  async function runSearch() {
    const clean = query.trim()
    if (!clean) return
    const parsed = parseMapPinInput(clean)
    if (parsed) {
      setCenter(parsed)
      setZoom((z) => Math.max(z, 15))
      setResults([])
      prevPinKeyRef.current = `${parsed.lat},${parsed.lng}`
      onChange(parsed)
      return
    }
    setSearching(true)
    setSearchError(null)
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5&countrycodes=ph&q=${encodeURIComponent(clean)}`
      const res = await fetch(url, { headers: { Accept: 'application/json' } })
      if (!res.ok) throw new Error('Search unavailable')
      const rows = (await res.json()) as NominatimHit[]
      setResults(rows)
      if (rows.length === 0) {
        setSearchError('No places found. Try clicking the map directly or pasting coordinates.')
      }
    } catch {
      setSearchError('Place search is unavailable offline. Click the map or paste coordinates / Google Maps URL.')
      setResults([])
    } finally {
      setSearching(false)
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault()
      void runSearch()
    }
  }

  function pickResult(hit: NominatimHit) {
    const lat = round6(Number(hit.lat))
    const lng = round6(Number(hit.lon))
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return
    const nextPin = { lat, lng }
    prevPinKeyRef.current = `${lat},${lng}`
    setCenter(nextPin)
    setZoom(16)
    setResults([])
    setQuery(hit.display_name.split(',')[0] ?? `${lat}, ${lng}`)
    onChange(nextPin)
    const city = hit.address?.city ?? hit.address?.town ?? hit.address?.municipality ?? undefined
    const address = hit.display_name
    onPlacePicked?.({
      name: hit.name || hit.display_name.split(',')[0] || undefined,
      address,
      city,
      lat,
      lng,
    })
  }

  function clientPointToLatLng(clientX: number, clientY: number): MapPin | null {
    const el = containerRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    const localX = clientX - rect.left
    const localY = clientY - rect.top
    const worldX = centerPx.x - rect.width / 2 + localX
    const worldY = centerPx.y - rect.height / 2 + localY
    return worldPxToLatLng(worldX, worldY, zoom)
  }

  function handleMapPointerDown(e: PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('button')) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      startCenterPx: centerPx,
      moved: false,
      pointerId: e.pointerId,
    }
  }

  function handlePinPointerDown(e: PointerEvent<HTMLDivElement>) {
    e.stopPropagation()
    containerRef.current?.setPointerCapture?.(e.pointerId)
    dragRef.current = {
      kind: 'pin',
      startX: e.clientX,
      startY: e.clientY,
      startCenterPx: centerPx,
      moved: false,
      pointerId: e.pointerId,
    }
  }

  function handleMapPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (Math.hypot(dx, dy) > 4) d.moved = true
    if (d.kind === 'pan' && d.moved) {
      const nextCenter = worldPxToLatLng(d.startCenterPx.x - dx, d.startCenterPx.y - dy, zoom)
      setCenter(nextCenter)
    } else if (d.kind === 'pin' && d.moved) {
      const nextPin = clientPointToLatLng(e.clientX, e.clientY)
      if (nextPin) {
        prevPinKeyRef.current = `${nextPin.lat},${nextPin.lng}`
        onChange(nextPin)
      }
    }
  }

  function handleMapPointerUp(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    dragRef.current = null
    if (!d.moved && d.kind === 'pan') {
      const dropped = clientPointToLatLng(e.clientX, e.clientY)
      if (dropped) {
        prevPinKeyRef.current = `${dropped.lat},${dropped.lng}`
        onChange(dropped)
      }
    }
  }

  function handleClear() {
    prevPinKeyRef.current = ''
    setQuery('')
    setResults([])
    setSearchError(null)
    onChange(null)
  }

  return (
    <div className="space-y-2.5">
      <div className="space-y-1">
        <label className="label" htmlFor={id}>Find on map</label>
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-0 flex-1 basis-48">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden />
            <input
              id={id}
              className="input min-h-12 pl-9!"
              value={query}
              onChange={(e) => handleQueryChange(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Search venue, paste lat, lng or Google Maps link"
            />
          </div>
          <button
            type="button"
            disabled={searching || !query.trim()}
            onClick={() => void runSearch()}
            className="btn-secondary min-h-12"
          >
            {searching ? 'Searching…' : 'Search'}
          </button>
          <button
            type="button"
            disabled={!pin}
            onClick={handleClear}
            className="btn-secondary min-h-12"
          >
            <X size={16} aria-hidden /> Clear pin
          </button>
        </div>
        <p className="text-caption text-muted">
          Search for a place, or click the map to drop the pin. Drag the pin to fine-tune.
        </p>
      </div>

      {searchError ? <p role="note" className="text-caption font-semibold text-warn">{searchError}</p> : null}

      {results.length > 0 ? (
        <ul className="divide-y divide-line rounded-xl border border-line bg-white" aria-label="Map search results">
          {results.map((hit) => (
            <li key={hit.place_id}>
              <button
                type="button"
                onClick={() => pickResult(hit)}
                className="flex min-h-12 w-full items-start gap-2 px-3 py-2 text-left text-body text-ink hover:bg-slate-50"
              >
                <MapPin size={16} className="mt-0.5 shrink-0 text-brand-700" aria-hidden />
                <span className="min-w-0">{hit.display_name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div
        ref={containerRef}
        data-testid="interactive-map-canvas"
        role="application"
        aria-label="Interactive map — click to drop pin or drag to pan"
        onPointerDown={handleMapPointerDown}
        onPointerMove={handleMapPointerMove}
        onPointerUp={handleMapPointerUp}
        onPointerCancel={handleMapPointerUp}
        className="relative h-64 w-full touch-none select-none overflow-hidden rounded-xl border border-line bg-slate-100 cursor-crosshair"
      >
        {tileRange.map((t) => (
          <img
            key={t.key}
            src={t.url}
            alt=""
            draggable={false}
            width={TILE_SIZE}
            height={TILE_SIZE}
            style={{ transform: `translate(${t.x}px, ${t.y}px)` }}
            className="pointer-events-none absolute left-0 top-0 max-w-none select-none"
          />
        ))}

        {pin && pinScreen ? (
          <div
            data-testid="interactive-map-pin"
            role="img"
            aria-label={`Selected pin at ${pin.lat}, ${pin.lng}`}
            onPointerDown={handlePinPointerDown}
            style={{ left: `${pinScreen.x}px`, top: `${pinScreen.y}px` }}
            className="absolute -translate-x-1/2 -translate-y-full cursor-grab active:cursor-grabbing"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-brand-700 text-white shadow-md">
              <MapPin size={20} aria-hidden />
            </div>
          </div>
        ) : null}

        <div className="absolute left-2 top-2 flex flex-col gap-1.5">
          <button
            type="button"
            aria-label="Zoom in map"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 1))}
            className="control-feedback inline-flex min-h-12 min-w-12 items-center justify-center rounded-xl border border-field bg-white/95 text-ink shadow-sm disabled:opacity-40"
          >
            <Plus size={18} aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Zoom out map"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 1))}
            className="control-feedback inline-flex min-h-12 min-w-12 items-center justify-center rounded-xl border border-field bg-white/95 text-ink shadow-sm disabled:opacity-40"
          >
            <Minus size={18} aria-hidden />
          </button>
        </div>

        <span className="pointer-events-none absolute bottom-1 right-2 rounded bg-white/85 px-1.5 py-0.5 text-[11px] text-slate-700">
          © OpenStreetMap contributors
        </span>
      </div>

      {pin ? (
        <p className="text-caption font-semibold text-ok">
          Pin saved: {pin.lat}, {pin.lng}
        </p>
      ) : (
        <p className="text-caption text-muted">No map pin dropped yet (optional).</p>
      )}
    </div>
  )
}
