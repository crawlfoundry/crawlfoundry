import { normalizeLon, type AreaMeasurement, type Coordinate } from '@crawlfoundry/contracts/documents'

// Fractional coordinates in a Web Mercator world. Wrap east/west around the centre.
export function world({ lon, lat }: Coordinate) {
  const radians = (Math.min(85.05112878, Math.max(-85.05112878, lat)) * Math.PI) / 180
  return { x: (lon + 180) / 360, y: (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 }
}
type Extent = Pick<AreaMeasurement, 'center' | 'radiusM'>
export function viewport({ center, radiusM }: Extent, width: number, height: number) {
  const w = Math.max(width, 1),
    h = Math.max(height, 1)
  const span = (2 * radiusM) / (40075016.686 * Math.max(0.086, Math.cos((center.lat * Math.PI) / 180)))
  const pixels = Math.max(1, Math.min(w, h) - 76) / span
  return { center: world(center), width: w, height: h, pixels }
}
export function positionOnMap(body: Extent, point: Coordinate, width: number, height: number) {
  const view = viewport(body, width, height)
  return {
    left: 50 + (((100 * normalizeLon(point.lon - body.center.lon)) / 360) * view.pixels) / view.width,
    top: 50 + (100 * (world(point).y - view.center.y) * view.pixels) / view.height,
  }
}
