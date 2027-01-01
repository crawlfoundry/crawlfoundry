import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parse } from './page-parser.ts'
import { contrastOnWhite, textContrast } from '@crawlfoundry/contracts/documents'
import { ImageRequestPath, sniffImage, type Fetched } from '@crawlfoundry/contracts/fetch'
import { BrandHints } from '@crawlfoundry/contracts/shared-reports'

// The look of a website as its start page declares it: colors, type and logo. Only the page
// itself and pictures of the same address are read. Page text is data, so every value goes
// through the schema of the report brand.
type Picture = Extract<Fetched, { ok: true }>['image']
type ReadPicture = (path: string) => Promise<Picture | undefined>
type Logo = { path: string; dark: boolean }
const logoAttempts = 3

const hexOf = (channels: number[]) =>
  '#' +
  channels
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
const channelsOf = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))

function hslColor(h: number, s: number, l: number) {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const channel = (n: number) => {
    const k = (n + h / 30) % 12
    return 255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
  }
  return hexOf([channel(0), channel(8), channel(4)])
}
// One CSS color as #rrggbb. Transparent ones and names stay out.
function cssColor(raw: string) {
  const value = raw.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)?.[1]
  if (hex) return '#' + (hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex)
  const rgb = /^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/.exec(value)
  if (rgb) return hexOf(rgb.slice(1).map(Number))
  const hsl =
    /^(?:hsl\()?\s*(\d{1,3}(?:\.\d+)?)(?:deg)?[\s,]+(\d{1,3}(?:\.\d+)?)%[\s,]+(\d{1,3}(?:\.\d+)?)%\s*\)?$/.exec(
      value,
    )
  return hsl ? hslColor(Number(hsl[1]), Number(hsl[2]), Number(hsl[3])) : undefined
}
// Black, white and grays say nothing about a brand.
const colorful = (color: string) => {
  const channels = channelsOf(color)
  return Math.max(...channels) - Math.min(...channels) >= 32
}
// A report writes text in the primary color, so a light one gets darker.
function readable(color: string) {
  let result = color
  for (let share = 0.95; contrastOnWhite(result) < textContrast && share > 0; share -= 0.05)
    result = hexOf(channelsOf(color).map((c) => c * share))
  return result
}

class Votes {
  readonly #counts = new Map<string, number>()
  add(value: string | undefined, weight: number) {
    if (value) this.#counts.set(value, (this.#counts.get(value) ?? 0) + weight)
  }
  get ranked() {
    return [...this.#counts].sort((a, b) => b[1] - a[1]).map(([value]) => value)
  }
}

const monospace = /mono(?:space)?\b|courier|consolas/i
const serif =
  /(?<!sans[- ])\bserif\b|georgia|times|garamond|playfair|merriweather|\blora\b|baskerville|caslon|bodoni|didot|cormorant|crimson|spectral/i
const icons = /icon|awesome|symbol|glyph|dashicon/i
function fontKind(family: string) {
  if (monospace.test(family)) return 'technical'
  return serif.test(family) ? 'classic' : 'modern'
}

export function brandHints(html: string, url: string) {
  const [primary, accent, used, fonts] = [new Votes(), new Votes(), new Votes(), new Votes()]
  const logos: Logo[] = []
  const paths = new Set<string>()
  const color = (raw: string) => {
    const value = cssColor(raw)
    return value && colorful(value) ? value : undefined
  }
  const logo = (raw: string | undefined, hint = '') => {
    const target = raw ? URL.parse(raw.trim(), url) : null
    if (!target || target.origin !== new URL(url).origin) return
    if (!ImageRequestPath.safeParse(target.pathname).success) return
    if (paths.has(target.pathname)) return
    paths.add(target.pathname)
    const dark = /white|weiss|negativ|invers|invert|on-dark/i.test(hint + target.pathname)
    logos.push({ path: target.pathname, dark })
  }
  const css = (text: string) => {
    for (const [, name = '', value = ''] of text.matchAll(/([\w-]{3,80})\s*:\s*([^;{}]{1,300})/g)) {
      const property = name.toLowerCase()
      if (property === 'font-family') {
        if (!icons.test(value) && !/var\(|inherit/i.test(value)) fonts.add(fontKind(value), 1)
      } else if (property.startsWith('--')) {
        // Preset palettes of a page builder list colors the page never shows.
        if (/(?:^|-)(?:primary|brand|main)(?:-color|-500|-600)?$/.test(property))
          primary.add(color(value), 60)
        if (/(?:^|-)(?:accent|secondary|highlight)(?:-color|-500|-600)?$/.test(property))
          accent.add(color(value), 60)
      } else if (/^(?:color|background(?:-color)?|border-color|fill)$/.test(property))
        used.add(color(value), 1)
    }
  }
  const visit = (node: Tree.Node, inLogo: boolean) => {
    let within = inLogo
    if ('tagName' in node) {
      const of = (name: string) => node.attrs.find((attr) => attr.name === name)?.value
      const text = () => node.childNodes.map((child) => ('value' in child ? child.value : '')).join('')
      const marks = [of('id'), of('class'), of('alt'), of('src')].join(' ')
      within ||= /logo/i.test([of('id'), of('class')].join(' '))
      const rel = of('rel')?.toLowerCase() ?? ''
      if (node.tagName === 'meta' && /^(?:theme-color|msapplication-tilecolor)$/i.test(of('name') ?? ''))
        primary.add(color(of('content') ?? ''), 40)
      if (node.tagName === 'link' && rel === 'mask-icon') primary.add(color(of('color') ?? ''), 40)
      if (node.tagName === 'link' && /fonts\.(?:googleapis|bunny)/.test(of('href') ?? ''))
        for (const family of URL.parse(of('href')!, url)?.searchParams.getAll('family') ?? [])
          if (!icons.test(family)) fonts.add(fontKind(family), 2)
      if (node.tagName === 'style') css(text())
      if (node.tagName === 'img' && (within || /logo/i.test(marks)))
        logo(of('src')?.startsWith('data:') ? of('data-src') : of('src'), marks)
      if (of('style')) css(of('style')!)
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, within)
  }
  const page = parse(html)
  visit(page, false)
  const main = primary.ranked[0] ?? used.ranked[0]
  const second = [...accent.ranked, ...used.ranked].find((value) => value !== main)
  return {
    primary: main ? readable(main) : null,
    accent: second ?? null,
    font: (fonts.ranked[0] ?? null) as BrandHints['font'],
    logos,
  }
}

// The hints with the pictures themselves. A logo that is too large for a report is left out.
export async function readBrand(html: string, url: string, picture: ReadPicture): Promise<BrandHints> {
  const { logos, ...hints } = brandHints(html, url)
  const found: Pick<BrandHints, 'logoLight' | 'logoDark'> = { logoLight: null, logoDark: null }
  for (const { path, dark } of logos.slice(0, logoAttempts)) {
    const slot = dark ? 'logoDark' : 'logoLight'
    if (found[slot]) continue
    const image = await picture(path)
    // The bytes prove the type, the label of the service alone does not.
    if (!image || sniffImage(Buffer.from(image.data, 'base64')) !== image.type) continue
    const value = BrandHints.shape.logoLight.safeParse(`data:${image.type};base64,${image.data}`)
    if (value.success) found[slot] = value.data
  }
  return BrandHints.parse({ ...hints, ...found })
}
