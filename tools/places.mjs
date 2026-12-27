// node tools/places.mjs <directory with the four GeoNames archives>
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, constants, crc32, inflateRawSync } from 'node:zlib'
import { placeKey } from '../packages/core/src/place-key.ts'

const raw = process.argv[2]
if (!raw) throw new Error('Pass the directory with DE.zip, AT.zip, CH.zip and cities500.zip')
const target = new URL('../packages/core/src/places.br', import.meta.url)

// Read just the named deflated member of a local GeoNames ZIP, never extract paths.
function rows(base) {
  const zip = readFileSync(join(raw, base + '.zip'))
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06'))
  for (let at = zip.readUInt32LE(end + 16); at < end;) {
    const next = at + 46 + zip.readUInt16LE(at + 28)
    if (zip.toString('utf8', at + 46, next) === base + '.txt') {
      const header = zip.readUInt32LE(at + 42)
      const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28)
      const bytes = inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(at + 20)))
      if (crc32(bytes) !== zip.readUInt32LE(at + 16)) throw new Error('Invalid GeoNames input')
      return bytes.toString().split(/\r?\n/).filter(Boolean)
    }
    at = next + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  throw new Error('Missing GeoNames input')
}

const cityRows = rows('cities500')
const points = new Map()
function remember(country, name, lat, lon) {
  const key = country + placeKey(name)
  if (!points.has(key)) points.set(key, [])
  points.get(key).push([Number(lat), Number(lon)])
}
for (const line of cityRows) {
  const [, name, ascii, other, lat, lon, , , country] = line.split('\t')
  if (country !== 'DE' && country !== 'CH') continue
  for (const label of new Set([name, ascii, ...other.split(',')]))
    if (label) remember(country, label, lat, lon)
}

function confirmed(country, code, name, town, lat, lon) {
  const municipality = town
    .replace(/^(Kreisfreie Stadt|Stadtkreis|Stadt|Gemeinde) /i, '')
    .replace(/, Stadt$/i, '')
  if (placeKey(name) === placeKey(municipality)) return true
  // Confirmed municipality missing from cities500 and local geocoded postal rows.
  if (country === 'DE' && code === '74538' && name === 'Rosengarten') return true
  const rad = Math.PI / 180
  return points.get(country + placeKey(name))?.some(([y, x]) => {
    const h =
      Math.sin(((y - lat) * rad) / 2) ** 2 +
      Math.cos(lat * rad) * Math.cos(y * rad) * Math.sin(((x - lon) * rad) / 2) ** 2
    return h <= Math.sin(15 / (2 * 6371)) ** 2
  })
}

const stats = []
const post = []
const groups = new Map()
for (const base of ['DE', 'AT', 'CH']) {
  const lines = rows(base).map((line) => line.split('\t'))
  const codes = new Set()
  const kept = new Set()
  const start = post.length
  for (const [country, code, name, , , , , , , lat, lon, accuracy] of lines) {
    codes.add(code)
    if (accuracy && base !== 'AT') remember(country, name, lat, lon)
  }
  for (const [country, code, label, region, , county, , town, , lat, lon, accuracy] of lines) {
    const name = !accuracy && base === 'CH' ? label.replace(/ \d+$/, '') : label
    if (!accuracy && base !== 'AT' && !confirmed(country, code, name, town, Number(lat), Number(lon)))
      continue
    kept.add(code)
    const district = base === 'DE' ? town : county
    const entry = { country, name, region, district, lat: Number(lat), lon: Number(lon), code }
    post.push(entry)
    const key = country + placeKey(name)
    if (!groups.has(key)) groups.set(key, new Map())
    const areas = groups.get(key)
    const area = [region, district].join('\t')
    if (!areas.has(area)) areas.set(area, [])
    areas.get(area).push(entry)
  }
  const keptRows = post.length - start
  stats.push({
    country: base,
    keptRows,
    droppedRows: lines.length - keptRows,
    keptCodes: kept.size,
    droppedCodes: codes.size - kept.size,
  })
}

// Match the local spelling and administrative names only near the same point.
function nearby(city, names) {
  let nearest
  let best = 0.1 ** 2
  for (const name of names) {
    const areas = groups.get(city.country + placeKey(name))
    if (!areas) continue
    for (const entries of areas.values()) {
      for (const entry of entries) {
        const d = (city.lat - entry.lat) ** 2 + ((city.lon - entry.lon) * 0.7) ** 2
        if (d >= best) continue
        best = d
        nearest = entries
      }
    }
  }
  return nearest
}

const cities = []
const aliases = []
for (const line of cityRows) {
  const fields = line.split('\t')
  const [, name, ascii, other, lat, lon, , type, country, , region, district] = fields
  if (type === 'PPLX') continue
  const population = Number(fields[14])
  const city = { country, name, region, district, lat: Number(lat), lon: Number(lon), population }
  const names = [name, ascii]
  if (population >= 120000)
    names.push(...other.split(',').filter((s) => /^[\p{Script=Latin} .'’-]{3,60}$/u.test(s)))
  if (['DE', 'AT', 'CH'].includes(country)) {
    const area = nearby(city, names)
    if (area) {
      const first = area[0]
      city.name = first.name
      city.region = first.region
      city.district = first.district
      if (area.length === 1) city.code = first.code
      for (const entry of area) entry.population = population
    }
  }
  city.key = placeKey(city.name)
  cities.push(city)
  for (const key of new Set(names.map(placeKey))) {
    if (key && key !== city.key) aliases.push({ key, city })
  }
}
for (const areas of groups.values()) {
  for (const entries of areas.values()) {
    const first = entries[0]
    if (first.population === undefined)
      cities.push({ ...first, key: placeKey(first.name), code: entries.length === 1 ? first.code : '' })
  }
}
const compare = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
cities.sort(compare)
cities.forEach((city, i) => (city.id = i))
const records = [...cities, ...post.map((area) => ({ ...area, key: area.code })).sort(compare)]
aliases.sort(compare)
const keys = [...records, ...aliases]

// Column lengths precede UTF-8 bytes. The server only needs two offset arrays and the decoded buffer.
const header = Buffer.alloc(12)
header.writeUInt32LE(records.length)
header.writeUInt32LE(keys.length, 4)
header.writeUInt32LE(cities.length, 8)
function numbers(values) {
  const data = Buffer.alloc(4 * values.length)
  values.forEach((value, i) => data.writeInt32LE(value, 4 * i))
  return data
}
function strings(values) {
  const lengths = values.map((s) => Buffer.byteLength(s))
  if (Math.max(...new Set(lengths)) > 255) throw new Error('Oversized GeoNames field')
  return [Buffer.from(lengths), Buffer.from(values.join(''))]
}
const labels = records.map(({ name, region, district, country, code, key }) => {
  const label = key[0]?.toUpperCase() + key.slice(1) === name ? '' : name
  return [country + label, region, district, key === code ? '' : code].join('\t').replace(/\t+$/, '')
})
const input = Buffer.concat([
  header,
  numbers(records.map((row) => Math.round(row.lat * 1e5))),
  numbers(records.map((row) => Math.round(row.lon * 1e5))),
  numbers(records.map((row) => row.population || -1)),
  numbers(aliases.map(({ city }) => city.id)),
  ...strings(keys.map(({ key }) => key)),
  ...strings(labels),
])
const output = brotliCompressSync(input, {
  params: { [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_LGWIN]: 24 },
})
const checksum = Buffer.alloc(4)
checksum.writeUInt32LE(crc32(output))
console.log({
  cities: cities.length,
  postal: post.length,
  aliases: aliases.length,
  bytes: input.length,
  compressed: output.length + 4,
})
if (output.length + 4 > 5000000) throw new Error('GeoNames file exceeds size limit')
writeFileSync(target, Buffer.concat([checksum, output]))
console.table(stats)
