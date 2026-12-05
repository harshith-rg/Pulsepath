/**
 * Road geometry for the traffic overlay: OpenStreetMap ways loaded from the
 * Overpass API in small fixed tiles.
 *
 * Why tiles (the old code asked for the whole visible map in one request):
 *  - small queries finish well inside Overpass limits instead of timing out;
 *  - a tile is cached by a stable key, so panning/zooming re-uses data instead of
 *    re-downloading it (old cache keys were the exact viewport and never matched);
 *  - tiles are cached in memory AND IndexedDB (7 days), so a reload is instant;
 *  - requests are queued: max 2 in flight, minimum gap between starts, retry with
 *    back-off, and mirrors that answer 429/5xx/time out are put on cool-down.
 *
 * Roads are split into three tiers so a zoomed-out map never downloads
 * residential streets:   major (motorway/trunk/primary)  tile 0.12 deg
 *                        mid   (secondary/tertiary)      tile 0.08 deg
 *                        local (residential etc.)        tile 0.04 deg
 */
import { BENGALURU_BOUNDS } from '../data/bengaluru'

export interface BBox { south: number; west: number; north: number; east: number }

/** One OpenStreetMap way. coords are [lat, lng]. */
export interface RoadWay { id: number; hw: string; name?: string; ref?: string; coords: Array<[number, number]> }

export type RoadTier = 'major' | 'mid' | 'local'

interface TierSpec { classes: string[]; tileDeg: number }
export const TIERS: Record<RoadTier, TierSpec> = {
  major: { classes: ['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link'], tileDeg: 0.12 },
  mid: { classes: ['secondary', 'secondary_link', 'tertiary', 'tertiary_link'], tileDeg: 0.08 },
  local: { classes: ['unclassified', 'residential', 'living_street'], tileDeg: 0.04 },
}

/** Smallest zoom at which the overlay is drawn. */
export const MIN_TRAFFIC_ZOOM = 10

export function tiersForZoom(zoom: number): RoadTier[] {
  if (zoom < MIN_TRAFFIC_ZOOM) return []
  // City-wide views load main roads only; from zoom 13 the smaller streets are added so the
  // coverage looks complete without flooding Overpass at wide zoom levels.
  if (zoom <= 12) return ['major', 'mid']
  return ['major', 'mid', 'local']
}

export const DEFAULT_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]

/* ------------------------------ tile keys ------------------------------ */

export interface TileRef { key: string; tier: RoadTier; bbox: BBox; cx: number; cy: number }

const tileKey = (tier: RoadTier, ix: number, iy: number) => `${tier}:${ix}:${iy}`

/** All tiles of a tier that intersect a box (clamped to the Bengaluru operating area). */
export function tilesForBox(box: BBox, tier: RoadTier): TileRef[] {
  const d = TIERS[tier].tileDeg
  const s = Math.max(box.south, BENGALURU_BOUNDS.south)
  const n = Math.min(box.north, BENGALURU_BOUNDS.north)
  const w = Math.max(box.west, BENGALURU_BOUNDS.west)
  const e = Math.min(box.east, BENGALURU_BOUNDS.east)
  if (s >= n || w >= e) return []
  const out: TileRef[] = []
  for (let iy = Math.floor(s / d); iy <= Math.floor(n / d); iy += 1) {
    for (let ix = Math.floor(w / d); ix <= Math.floor(e / d); ix += 1) {
      const bbox = { south: iy * d, north: (iy + 1) * d, west: ix * d, east: (ix + 1) * d }
      out.push({ key: tileKey(tier, ix, iy), tier, bbox, cx: (bbox.west + bbox.east) / 2, cy: (bbox.south + bbox.north) / 2 })
    }
  }
  return out
}

export function overpassQuery(tile: TileRef): string {
  const { south, west, north, east } = tile.bbox
  const classes = TIERS[tile.tier].classes.join('|')
  // Skip private roads and tunnels (not visible on satellite imagery).
  return `[out:json][timeout:20];way["highway"~"^(${classes})$"]["access"!~"^(private|no)$"]["tunnel"!~"^(yes|building_passage|culvert)$"](${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)});out geom qt;`
}

interface OverpassJson {
  remark?: string
  elements?: Array<{ id: number; tags?: Record<string, string>; geometry?: Array<{ lat: number; lon: number }> }>
}

/** Overpass JSON -> ways. Throws when Overpass reports a runtime error inside a 200 response. */
export function parseOverpass(json: OverpassJson): RoadWay[] {
  // Overpass answers HTTP 200 with an empty result and a "remark" when a query timed out or ran out of memory.
  if (json.remark && /error|timed out|out of memory|too many/i.test(json.remark)) throw new Error(`Overpass: ${json.remark}`)
  const ways: RoadWay[] = []
  for (const el of json.elements ?? []) {
    const hw = el.tags?.highway
    if (!hw || !el.geometry || el.geometry.length < 2) continue
    const way: RoadWay = { id: el.id, hw, coords: el.geometry.map((g) => [g.lat, g.lon] as [number, number]) }
    if (el.tags?.name) way.name = el.tags.name
    if (el.tags?.ref) way.ref = el.tags.ref
    ways.push(way)
  }
  return ways
}

/* ------------------------------- storage ------------------------------- */

export interface TileStore {
  get(key: string): Promise<{ t: number; ways: RoadWay[] } | undefined>
  set(key: string, value: { t: number; ways: RoadWay[] }): Promise<void>
}

const DB_NAME = 'aidflow-road-tiles'
const DB_VERSION = 1
const TTL_MS = 7 * 24 * 60 * 60 * 1000

/** IndexedDB-backed store. Every failure is swallowed: persistence is a bonus, never a requirement. */
export function createIndexedDbStore(): TileStore {
  let dbPromise: Promise<IDBDatabase | null> | null = null
  const open = () => {
    if (dbPromise) return dbPromise
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') { resolve(null); return }
        const req = indexedDB.open(DB_NAME, DB_VERSION)
        req.onupgradeneeded = () => { req.result.createObjectStore('tiles') }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
        req.onblocked = () => resolve(null)
      } catch { resolve(null) }
    })
    return dbPromise
  }
  return {
    async get(key) {
      const db = await open()
      if (!db) return undefined
      return new Promise((resolve) => {
        try {
          const req = db.transaction('tiles', 'readonly').objectStore('tiles').get(key)
          req.onsuccess = () => resolve(req.result as { t: number; ways: RoadWay[] } | undefined)
          req.onerror = () => resolve(undefined)
        } catch { resolve(undefined) }
      })
    },
    async set(key, value) {
      const db = await open()
      if (!db) return
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction('tiles', 'readwrite')
          tx.objectStore('tiles').put(value, key)
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
          tx.onabort = () => resolve()
        } catch { resolve() }
      })
    },
  }
}

/* -------------------------------- loader -------------------------------- */

export interface LoaderOptions {
  endpoints?: string[]
  fetchImpl?: typeof fetch
  store?: TileStore | null
  /** max simultaneous Overpass requests */
  concurrency?: number
  /** minimum time between the start of two requests */
  minGapMs?: number
  requestTimeoutMs?: number
  maxAttempts?: number
  /** attempt back-off base; tests set 0 */
  backoffMs?: number
  now?: () => number
}

export interface TileProgress {
  total: number
  loaded: number
  failed: number
  lastError?: string
}

interface EndpointState { url: string; downUntil: number; fails: number }

/** Never retry a failed tile again sooner than this (a map pan does not re-hammer a failing server). */
const FAILED_TILE_COOLDOWN_MS = 25_000

export class RoadTileLoader {
  private readonly endpoints: EndpointState[]
  private readonly fetchImpl: typeof fetch
  private readonly store: TileStore | null
  private readonly concurrency: number
  private readonly minGapMs: number
  private readonly timeoutMs: number
  private readonly maxAttempts: number
  private readonly backoffMs: number
  private readonly now: () => number

  private readonly memory = new Map<string, RoadWay[]>()
  /** tile key -> earliest time it may be retried. An entry stays until the tile loads, so a failure is never forgotten. */
  private readonly failedUntil = new Map<string, number>()
  private readonly inflight = new Set<string>()
  private queue: TileRef[] = []
  private active = 0
  private lastStart = 0
  private pumpTimer: ReturnType<typeof setTimeout> | undefined
  private rotate = 0
  private disposed = false
  private listeners = new Set<() => void>()
  lastError: string | undefined
  /** number of network requests started (used by tests/diagnostics) */
  requestsStarted = 0

  constructor(opts: LoaderOptions = {}) {
    this.endpoints = (opts.endpoints ?? DEFAULT_ENDPOINTS).map((url) => ({ url, downUntil: 0, fails: 0 }))
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args))
    this.store = opts.store === undefined ? createIndexedDbStore() : opts.store
    this.concurrency = opts.concurrency ?? 2
    this.minGapMs = opts.minGapMs ?? 450
    this.timeoutMs = opts.requestTimeoutMs ?? 24_000
    this.maxAttempts = opts.maxAttempts ?? 3
    this.backoffMs = opts.backoffMs ?? 700
    this.now = opts.now ?? (() => Date.now())
  }

  onChange(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  private emit() { this.listeners.forEach((fn) => { try { fn() } catch { /* listener errors must not break loading */ } }) }

  dispose() { this.disposed = true; this.queue = []; if (this.pumpTimer) clearTimeout(this.pumpTimer); this.listeners.clear() }

  /** Forget failures and endpoint cool-downs (the "Retry" button). */
  retry() {
    this.failedUntil.clear()
    this.endpoints.forEach((e) => { e.downUntil = 0; e.fails = 0 })
    this.lastError = undefined
  }

  /** Tiles that must be loaded for a view; schedules the missing ones (nearest to `centre` first). */
  request(box: BBox, zoom: number, centre: { lat: number; lng: number }): TileRef[] {
    const want = tiersForZoom(zoom).flatMap((tier) => tilesForBox(box, tier))
    const dist = (t: TileRef) => (t.cx - centre.lng) ** 2 + (t.cy - centre.lat) ** 2
    // Cheaper tiers first, then nearest to the middle of the view.
    const rank: Record<RoadTier, number> = { major: 0, mid: 1, local: 2 }
    want.sort((a, b) => rank[a.tier] - rank[b.tier] || dist(a) - dist(b))
    const now = this.now()
    const missing = want.filter((t) => !this.memory.has(t.key) && !this.inflight.has(t.key) && (this.failedUntil.get(t.key) ?? 0) <= now)
    // Several satellite maps share this loader. Merge requests instead of replacing
    // the queue: otherwise the last map to refresh starves the other two maps of
    // their road tiles, leaving traffic colours visible on only a few roads.
    const queued = new Set(this.queue.map((t) => t.key))
    for (const tile of missing) {
      if (!queued.has(tile.key)) {
        this.queue.push(tile)
        queued.add(tile.key)
      }
    }
    // Keep nearby tiles first while retaining requests made by the other maps.
    this.queue.sort((a, b) => rank[a.tier] - rank[b.tier] || dist(a) - dist(b))
    this.schedulePump(0)
    return want
  }

  progress(want: TileRef[]): TileProgress {
    let loaded = 0
    let failed = 0
    for (const t of want) {
      if (this.memory.has(t.key)) loaded += 1
      else if (this.failedUntil.has(t.key) && !this.inflight.has(t.key)) failed += 1
    }
    return { total: want.length, loaded, failed, lastError: this.lastError }
  }

  /** True while any wanted tile is waiting or downloading. */
  isBusy(want: TileRef[]): boolean {
    return want.some((t) => this.inflight.has(t.key) || this.queue.some((q) => q.key === t.key))
  }

  /** Ways of the loaded tiles of a view, de-duplicated (a long road is returned by every tile it crosses). */
  waysFor(want: TileRef[]): RoadWay[] {
    const seen = new Set<number>()
    const out: RoadWay[] = []
    for (const t of want) {
      const ways = this.memory.get(t.key)
      if (!ways) continue
      for (const w of ways) {
        if (seen.has(w.id)) continue
        seen.add(w.id)
        out.push(w)
      }
    }
    return out
  }

  /** Test helper / pre-seeding: mark a tile as loaded. */
  seed(tile: TileRef, ways: RoadWay[]) { this.memory.set(tile.key, ways) }

  /* ---------------- queue ---------------- */

  private schedulePump(delay: number) {
    if (this.disposed) return
    if (this.pumpTimer) clearTimeout(this.pumpTimer)
    this.pumpTimer = setTimeout(() => this.pump(), delay)
  }

  private pump() {
    if (this.disposed) return
    while (this.active < this.concurrency && this.queue.length > 0) {
      const wait = this.lastStart + this.minGapMs - this.now()
      if (wait > 0) { this.schedulePump(wait); return }
      const tile = this.queue.shift()!
      if (this.memory.has(tile.key) || this.inflight.has(tile.key)) continue
      this.lastStart = this.now()
      this.inflight.add(tile.key)
      this.active += 1
      void this.loadTile(tile).finally(() => {
        this.active -= 1
        this.inflight.delete(tile.key)
        this.emit()
        this.schedulePump(0)
      })
    }
  }

  private async loadTile(tile: TileRef): Promise<void> {
    // 1) persistent cache
    if (this.store) {
      const hit = await this.store.get(tile.key)
      if (hit && this.now() - hit.t < TTL_MS && Array.isArray(hit.ways)) {
        this.memory.set(tile.key, hit.ways)
        return
      }
    }
    // 2) network with retry / mirror rotation
    let lastErr: unknown
    for (let attempt = 0; attempt < this.maxAttempts && !this.disposed; attempt += 1) {
      // Every mirror is cooling down after errors: fail fast instead of queueing doomed requests.
      if (this.allDown()) { lastErr = lastErr ?? new Error(this.lastError ?? 'Road data services are temporarily unavailable'); break }
      const endpoint = this.pickEndpoint()
      try {
        const ways = await this.fetchTile(endpoint, tile)
        endpoint.fails = 0
        endpoint.downUntil = 0
        this.memory.set(tile.key, ways)
        this.failedUntil.delete(tile.key)
        this.lastError = undefined
        if (this.store) void this.store.set(tile.key, { t: this.now(), ways })
        return
      } catch (error) {
        lastErr = error
        this.lastError = error instanceof Error ? error.message : 'Road data request failed'
        this.markEndpointDown(endpoint, error)
        if (attempt + 1 < this.maxAttempts) await sleep(this.backoffMs * 2 ** attempt + Math.random() * this.backoffMs * 0.4)
      }
    }
    this.lastError = lastErr instanceof Error ? lastErr.message : 'Road data request failed'
    this.failedUntil.set(tile.key, this.now() + FAILED_TILE_COOLDOWN_MS)
  }

  private allDown(): boolean {
    const now = this.now()
    return this.endpoints.every((e) => e.downUntil > now)
  }

  private pickEndpoint(): EndpointState {
    const now = this.now()
    for (let i = 0; i < this.endpoints.length; i += 1) {
      const e = this.endpoints[(this.rotate + i) % this.endpoints.length]
      if (e.downUntil <= now) { this.rotate = (this.rotate + i + 1) % this.endpoints.length; return e }
    }
    // everything is cooling down: use the one that recovers first
    return [...this.endpoints].sort((a, b) => a.downUntil - b.downUntil)[0]
  }

  private markEndpointDown(e: EndpointState, error: unknown) {
    e.fails += 1
    const rateLimited = error instanceof HttpError && error.status === 429
    const base = rateLimited ? 60_000 : 15_000
    e.downUntil = this.now() + Math.min(5 * 60_000, base * 2 ** Math.min(4, e.fails - 1))
  }

  private async fetchTile(endpoint: EndpointState, tile: TileRef): Promise<RoadWay[]> {
    this.requestsStarted += 1
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs)
    try {
      // POST with a form body: no URL-length limit and no CORS pre-flight.
      const res = await this.fetchImpl(endpoint.url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: `data=${encodeURIComponent(overpassQuery(tile))}`,
      })
      if (!res.ok) throw new HttpError(res.status, `Road data service returned HTTP ${res.status}`)
      let json: OverpassJson
      try { json = (await res.json()) as OverpassJson } catch { throw new Error('Road data service sent an unreadable response') }
      return parseOverpass(json)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw new Error('Road data request timed out')
      if (error instanceof TypeError) throw new Error('Road data service unreachable (network blocked or offline)')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

let shared: RoadTileLoader | null = null
/** One loader (one queue, one cache) for every map on the page. */
export function getSharedRoadLoader(): RoadTileLoader {
  if (!shared) {
    const custom = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_OVERPASS_URLS
    const endpoints = custom ? custom.split(',').map((s) => s.trim()).filter(Boolean) : undefined
    shared = new RoadTileLoader({ endpoints })
  }
  return shared
}
