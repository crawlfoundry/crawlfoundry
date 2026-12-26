// How well a color with six digits stands out from white. The displays of chat programs check
// brand colors with it too, so nothing larger belongs in here.
export function contrastOnWhite(color: string) {
  const channel = (i: number) => {
    const c = parseInt(color.slice(1 + i * 2, 3 + i * 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2)
  return 1.05 / (l + 0.05)
}
export const textContrast = 4.5
