import { open } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { promisify } from 'node:util'
import { brotliDecompress, crc32 } from 'node:zlib'
import { areaMaxLat, type AreaLocation } from '@crawlfoundry/contracts/documents'
import { placeKey } from './place-key.ts'

const decompress = promisify(brotliDecompress)

// Three sorted ranges from tools/places.mjs: city names, postal codes and aliases.
// Aliases point back to the same city. Only the displayed rows need objects.
function index(bytes: Buffer) {
  const count = bytes.readUInt32LE(0)
  const total = bytes.readUInt32LE(4)
  const cities = bytes.readUInt32LE(8)
  let start = 12
  function column(size: number) {
    const at = start
    start += 4 * size
    return (i: number) => bytes.readInt32LE(at + 4 * i)
  }
  const lat = column(count)
  const lon = column(count)
  const population = column(count)
  const alias = column(total - count)
  function offsets(size: number) {
    const from = start
    start += size
    const values = new Uint32Array(size + 1)
    for (let i = 0; i < size; i++) {
      values[i] = start
      start += bytes[from + i]!
    }
    values[size] = start
    return values
  }
  if (!cities || cities > count || count > total || total > 500000 || start > bytes.length)
    throw new Error('Invalid place counts')
  const keys = offsets(total)
  const labels = offsets(count)
  if (start !== bytes.length) throw new Error('Invalid place columns')
  const key = (i: number) => bytes.toString('utf8', keys[i], keys[i + 1])
  function first(prefix: string, lo: number, hi: number) {
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (key(mid) < prefix) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  async function search(q: string, market: string, suggest: boolean) {
    const query = placeKey(q)
    const code = query.match(/\b\d{4,5}\b/)?.[0]
    const name = code ? query.replace(code, '').trim() : query
    const words = name.split(' ')
    const prefix = code ?? words[0] ?? ''
    const best: { id: number; score: number }[] = []
    const home = Buffer.from(market.toUpperCase()).readUInt16BE()
    function label(id: number) {
      const text = bytes.toString('utf8', labels[id], labels[id + 1])
      const [display, region, district, postal] = text.slice(2).split('\t')
      const original = key(id)
      return {
        name: display || original.charAt(0).toUpperCase() + original.slice(1),
        country: text.slice(0, 2),
        region: region || null,
        district: district || null,
        postalCode: id >= cities ? original : postal || null,
      }
    }
    function consider(i: number, approximate = false) {
      const id = i < count ? i : alias(i - count)
      // A full name in the website country leads. Either one alone still outweighs population.
      const local = bytes.readUInt16BE(labels[id]) === home
      const written = key(i)
      const exact = written === name || written === prefix
      const score = (population(id) + 1) * (local ? (exact ? 50000 : 50) : exact ? 100 : 1)
      if (best.length === 20 && score <= best[19]!.score) return
      if (Math.abs(lat(id)) > areaMaxLat * 1e5 || lon(id) >= 180 * 1e5) return
      const known = best.findIndex((row) => row.id === id)
      if (known >= 0 && best[known]!.score >= score) return
      if (!approximate && name && (code || name !== prefix)) {
        const row = label(id)
        const town = code ? placeKey(row.name) : key(i)
        const region = row.region === 'Nordrhein-Westfalen' ? 'NRW NW ' + row.region : row.region
        const extra = placeKey([region, row.district, row.country].join(' '))
        const parts = (town + ' ' + extra).split(' ')
        if (!words.every((word) => parts.some((part) => part.startsWith(word)))) return
      }
      if (known >= 0) best.splice(known, 1)
      const at = best.findIndex((row) => score > row.score)
      best.splice(at < 0 ? best.length : at, 0, { id, score })
      if (best.length > 20) best.pop()
    }

    async function direct(lo: number, hi: number) {
      for (let i = first(prefix, lo, hi); i < hi; i++) {
        const value = key(i)
        if (code ? value !== code : !value.startsWith(prefix)) break
        consider(i)
        if (i % 2048 === 0) await setImmediate()
      }
    }
    if (!prefix) return []
    if (code) await direct(cities, count)
    else {
      await direct(0, cities)
      await direct(count, total)
    }
    const suggestion = !best.length && suggest && !code && name.length >= 4 && !/\d/.test(name)
    if (suggestion) {
      // Skip impossible lengths and initials without decoding a name. Yield between slices.
      const needle = Buffer.from(name)
      for (let i = 0; i < total; i++) {
        if (i === cities) i = count
        if (i % 32768 === 0) await setImmediate()
        const at = keys[i]!
        if (Math.abs(keys[i + 1]! - at - needle.length) > 1) continue
        if (bytes[at] !== needle[0] && bytes[at] !== needle[1] && bytes[at + 1] !== needle[0]) continue
        if (oneEdit(key(i), name)) consider(i, true)
      }
    }
    return best.map(({ id }): AreaLocation => ({
      ...label(id),
      center: { lat: lat(id) / 1e5, lon: lon(id) / 1e5 },
      address: null,
      source: 'geonames',
      suggestion,
    }))
  }
  function exact(name: string, country?: string) {
    let found: number | undefined
    for (const [lo, hi] of [
      [0, cities],
      [count, total],
      [cities, count],
    ] as const) {
      for (let n = first(name, lo, hi); n < hi && key(n) === name; n++) {
        const id = n < count ? n : alias(n - count)
        if (country && bytes.toString('utf8', labels[id], labels[id]! + 2) !== country.toUpperCase())
          continue
        if (!country && found !== undefined && found !== id) return undefined
        found ??= id
      }
    }
    if (found === undefined) return
    const [display, region] = bytes
      .toString('utf8', labels[found], labels[found + 1])
      .slice(2)
      .split('\t')
    return { name: display || key(found), region }
  }
  return { search, exact, byteLength: bytes.length + keys.byteLength + labels.byteLength }
}

function oneEdit(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i)
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1)
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  )
}

async function load(file: URL) {
  await using handle = await open(file, 'r')
  const stat = await handle.stat()
  if (!stat.isFile() || stat.size > 6000000) return null
  const data = await handle.readFile()
  const compressed = data.subarray(4)
  if (data.readUInt32LE() !== crc32(compressed)) return null
  return index(await decompress(compressed, { maxOutputLength: 24000000 }))
}

export function placeList(file = new URL('./places.br', import.meta.url)) {
  let loaded: Promise<ReturnType<typeof index> | null> | undefined
  return () => (loaded ??= load(file).catch(() => null))
}

export const places = placeList()
