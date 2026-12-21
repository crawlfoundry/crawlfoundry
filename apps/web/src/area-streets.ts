import Pbf from 'pbf'
import { VectorTile } from '@mapbox/vector-tile'
import type { viewport } from './area-projection.ts'

type View = ReturnType<typeof viewport>
const service = 'https://tiles.openfreemap.org/planet'
const options = { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' } as const
let address: string | undefined
async function template(signal: AbortSignal) {
  if (address) return address
  const r = await fetch(service, { ...options, signal })
  if (!r.ok) throw new Error('Tile index unavailable')
  const json: unknown = await r.json()
  const url =
    json && typeof json === 'object' && 'tiles' in json && Array.isArray(json.tiles)
      ? (json.tiles[0] as unknown)
      : undefined
  if (
    typeof url !== 'string' ||
    !url.startsWith(service + '/') ||
    !/^[\w-]+\/\{z\}\/\{x\}\/\{y\}\.pbf$/.test(url.slice(service.length + 1))
  )
    throw new Error('Unknown tile format')
  return (address = url)
}
const light = [
  '#eeefeb',
  '#bedec7',
  '#98cfed',
  '#dee3e4',
  '#bbbfc5',
  '#fff',
  '#d9dcd8',
  '#ffedc5',
  '#536777',
]
const dark = [
  '#1b2b3a',
  '#204539',
  '#124569',
  '#223545',
  '#506071',
  '#405466',
  '#374b60',
  '#665d54',
  '#c0cfe0',
]
const roads = new Map([
  ['service', 0.75],
  ['minor', 1.45],
  ['tertiary', 2.4],
  ['secondary', 3.1],
  ['primary', 3.8],
  ['trunk', 4.4],
  ['motorway', 4.9],
])
const green = new Set([
  'grass',
  'wood',
  'forest',
  'cemetery',
  'park',
  'recreation_ground',
  'garden',
  'meadow',
])
const layers = [
  'landcover',
  'landuse',
  'park',
  'building',
  'waterway',
  'water',
  'transportation',
  'place',
  'water_name',
  'transportation_name',
]
type Label = { x: number; y: number; text: string; size: number; angle: number }

type MapTile = { x: number; y: number; tile: VectorTile }
function tilePaths({ x, y, tile }: MapTile, side: number, labels: Label[]) {
  const paths = new Map<string, Path2D>()
  for (const key of layers) {
    const layer = tile.layers[key]
    if (!layer) continue
    const scale = side / layer.extent
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i),
        cls = String(f.properties.class)
      const kind =
        key === 'transportation' ? cls : key === 'landcover' || key === 'landuse' ? 'park' : key
      if (key === 'transportation' && !roads.has(cls) && cls !== 'rail') continue
      if (kind === 'park' && key !== 'park' && !green.has(cls)) continue
      const shape = f.loadGeometry()
      if (key === 'place' || key.endsWith('_name')) {
        const text = f.properties['name:de'] ?? f.properties.name
        const line = shape[0],
          a = line?.[0],
          b = line?.at(-1)
        if (!a || !b || typeof text !== 'string' || text.length > 36) continue
        const size = key === 'place' ? 13 : key === 'water_name' ? 12 : 10
        if (
          key === 'transportation_name' &&
          (!roads.has(cls) || Math.hypot(a.x - b.x, a.y - b.y) * scale < text.length * 6 + 30)
        )
          continue
        const angle = Math.atan((b.y - a.y) / (b.x - a.x)) || 0
        labels.push({
          text,
          size,
          angle,
          x: x + ((a.x + b.x) * scale) / 2,
          y: y + ((a.y + b.y) * scale) / 2,
        })
        continue
      }
      let path = paths.get(kind)
      if (!path) {
        path = new Path2D()
        paths.set(kind, path)
      }
      for (const ring of shape) {
        for (let j = 0; j < ring.length; j++) {
          const p = ring[j]!
          if (j === 0) path.moveTo(x + p.x * scale, y + p.y * scale)
          else path.lineTo(x + p.x * scale, y + p.y * scale)
        }
        if (f.type === 3) path.closePath()
      }
    }
  }
  return paths
}

// A fixed north-up map. Only tile coordinates leave the browser. No place lookups.
export async function drawStreets(canvas: HTMLCanvasElement, v: View, signal: AbortSignal) {
  const maxTilesAcross = Math.max(360, v.width / 4)
  const z = Math.min(14, Math.max(0, Math.floor(Math.log2(v.pixels / maxTilesAcross))))
  const count = 2 ** z,
    side = v.pixels / count
  const x0 = v.center.x * count - v.width / 2 / side,
    y0 = v.center.y * count - v.height / 2 / side
  const url = await template(signal)
  const load = async (x: number, y: number) => {
    const source = url
      .replace('{z}', String(z))
      .replace('{x}', String((x + count) % count))
      .replace('{y}', String(y))
    const result = await fetch(source, { ...options, signal })
    if (!result.ok) {
      address = undefined
      throw new Error('Map unavailable')
    }
    const bytes = await result.arrayBuffer()
    if (bytes.byteLength > 8_000_000) throw new Error('Invalid map')
    return {
      x: (x - x0) * side,
      y: (y - y0) * side,
      tile: new VectorTile(new Pbf(new Uint8Array(bytes))),
    }
  }
  const jobs = []
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(count, y0 + v.height / side); y++) {
    for (let x = Math.floor(x0); x < x0 + v.width / side; x++) jobs.push(load(x, y))
  }
  const tiles = await Promise.all(jobs)
  signal.throwIfAborted()
  const g = canvas.getContext('2d')
  if (!g || !tiles.length) throw new Error('Map unavailable')
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.round(v.width * ratio)
  canvas.height = Math.round(v.height * ratio)
  g.scale(ratio, ratio)
  const palette = document.documentElement.dataset.theme === 'dark' ? dark : light
  g.fillStyle = palette[0]!
  g.fillRect(0, 0, v.width, v.height)
  g.lineCap = 'round'
  g.lineJoin = 'round'
  const labels: Label[] = []
  for (const tile of tiles) {
    const { x, y } = tile
    g.save()
    g.beginPath()
    g.rect(x - 0.25, y - 0.25, side + 0.5, side + 0.5)
    g.clip()
    const paths = tilePaths(tile, side, labels)
    function paint(key: string, color: number, width = 0) {
      const path = paths.get(key)
      if (!path || !g) return
      if (width) {
        g.strokeStyle = palette[color]!
        g.lineWidth = width
        g.stroke(path)
      } else {
        g.fillStyle = palette[color]!
        g.fill(path)
      }
    }
    paint('park', 1)
    paint('building', 3)
    paint('waterway', 2, 1.3)
    paint('water', 2)
    paint('rail', 4, 0.75)
    for (const [road, width] of roads) if (width > 2) paint(road, 6, width + 1.25)
    for (const [road, width] of roads) paint(road, width >= 3.8 ? 7 : 5, width)
    g.restore()
  }
  const visible: Label[] = []
  for (const l of labels.sort((a, b) => b.size - a.size)) {
    if (
      l.x < 26 ||
      l.x > v.width - 26 ||
      l.y < 18 ||
      l.y > v.height - 18 ||
      visible.some((p) => (Math.abs(p.x - l.x) < 110 && Math.abs(p.y - l.y) < 58) || p.text === l.text)
    )
      continue
    visible.push(l)
    g.save()
    g.translate(l.x, l.y)
    g.rotate(l.angle)
    g.font = '600 ' + l.size + 'px system-ui'
    g.textAlign = 'center'
    g.strokeStyle = palette[0]!
    g.lineWidth = 3
    g.strokeText(l.text, 0, 0)
    g.fillStyle = palette[8]!
    g.fillText(l.text, 0, 0)
    g.restore()
  }
}
