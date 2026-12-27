import { normalizeLon, type AreaMeasurement, type Coordinate } from '@crawlfoundry/contracts/documents'

// Fractional coordinates in a Web Mercator world. Wrap east/west around the centre.
function world({ lon, lat }: Coordinate) {
  const radians = (Math.min(85.05112878, Math.max(-85.05112878, lat)) * Math.PI) / 180
  return { x: (lon + 180) / 360, y: (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 }
}
// Room above and below the grid for what lies on the map.
export type Inset = { top: number; bottom: number }
export type Extent = Pick<AreaMeasurement, 'center' | 'radiusM'> & { inset?: Inset | undefined }
// Room around the circle for the pins. A low map keeps most of its height for the grid.
const around = (room: number) => Math.min(76, room * 0.3)
export function viewport({ center, radiusM, inset }: Extent, width: number, height: number) {
  const w = Math.max(width, 1),
    h = Math.max(height, 1)
  const { top, bottom } = inset ?? { top: 0, bottom: 0 }
  const span = (2 * radiusM) / (40075016.686 * Math.max(0.086, Math.cos((center.lat * Math.PI) / 180)))
  const room = Math.min(w, h - top - bottom)
  const pixels = Math.max(1, room - around(room)) / span
  const { x, y } = world(center)
  return { center: { x, y: y - (top - bottom) / (2 * pixels) }, width: w, height: h, pixels }
}
export const latitudeOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI
// The circle around the grid, in pixels.
export function circleOf(body: Extent, width: number, height: number) {
  const { top, bottom } = body.inset ?? { top: 0, bottom: 0 }
  const tall = height - top - bottom
  const room = Math.min(width, tall)
  return { x: width / 2, y: top + tall / 2, r: Math.max(1, room - around(room)) / 2 }
}
export function positionOnMap(body: Extent, point: Coordinate, width: number, height: number) {
  const view = viewport(body, width, height)
  return {
    left: 50 + (((100 * normalizeLon(point.lon - body.center.lon)) / 360) * view.pixels) / view.width,
    top: 50 + (100 * (world(point).y - view.center.y) * view.pixels) / view.height,
  }
}
