type Bounds = { left: number; top: number; right: number; bottom: number }
type Size = { width: number; height: number }
const limit = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

// Coordinates are viewport pixels at the effective page zoom.
export function placement(rect: Bounds, card: Size, view: Size, top: number, bottom: number) {
  const width = view.width
  const phone = width < 768
  const left = limit(rect.left - 5, 4, width - 6)
  const right = limit(rect.right + 5, left + 1, width - 4)
  const start = limit(rect.top - 5, top, bottom - 1)
  const end = limit(rect.bottom + 5, start + 1, bottom)
  const margin = phone ? 8 : 16
  const lastX = width - card.width - margin
  const lastY = view.height - card.height - 12
  let x = phone ? (width - card.width) / 2 : limit(rect.left, margin, lastX)
  let y = lastY
  let cut = end
  if (end + 11 <= lastY) y = phone ? lastY : end + 11
  else if (start > card.height + 24) y = phone ? 12 : start - card.height - 12
  else if (!phone && right + 12 <= lastX) {
    x = right + 12
    y = limit(start, 12, lastY)
  } else if (!phone && left > card.width + 24) {
    x = left - card.width - 12
    y = limit(start, 12, lastY)
  } else cut = Math.min(end, y - 12)
  return { x, y, left, top: start, width: right - left, height: Math.max(1, cut - start) }
}
