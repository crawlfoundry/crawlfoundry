import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { signedRelease } from '../deploy/attestation.ts'
import { readStableNotes } from '../deploy/check-update.ts'
import { StableIndex } from '../deploy/update-index.ts'

const locales = ['de', 'en'] as const
const version = StableIndex.shape.version
const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0
function publishable(line: string) {
  return (
    /[\p{L}\p{N}]/u.test(line) &&
    !/^(?:\W*(?:TODO|TBD|FIXME|YYYY-MM-DD)\b|\W*(?:PLACEHOLDER|PLATZHALTER|N\/A)\W*$)/i.test(line) &&
    !/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(line)
  )
}
const remedy = z.string().trim().min(1).max(500).refine(publishable)
const notices = z.array(
  z.strictObject({
    id: z.string().regex(/^[A-Z][A-Z0-9-]{0,63}$/),
    published: z.iso.date(),
    affectedFrom: version,
    fixedIn: version,
    urgency: z.enum(['low', 'moderate', 'high', 'critical']),
    de: remedy,
    en: remedy,
  }),
)

// Only the publisher requires complete copy. Existing packages keep their original offline reader.
export function verifiedPublication(
  ...[directory, key, bundle, manifest]: Parameters<typeof signedRelease>
) {
  const record = signedRelease(directory, key, bundle, manifest)
  return { record, publication: publicationFor(bundle, record.version) }
}

export function publicationFor(bundle: string, releaseVersion: string) {
  const notes = readStableNotes(bundle)
  if (notes.version !== releaseVersion || Date.parse(notes.published) > Date.now())
    throw new Error('Review the release notes version and publication date')
  for (const locale of locales) {
    const lines = Object.values(notes[locale]).flat()
    if (!lines.length || !lines.every(publishable))
      throw new Error('Complete the release notes in each language and remove placeholders')
  }
  const file = join(bundle, 'templates/security-notices.json')
  const advisories = notices.parse(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [])
  const ids = new Set<string>()
  for (const item of advisories) {
    if (
      ids.has(item.id) ||
      item.published > notes.published ||
      !newer(item.fixedIn, item.affectedFrom) ||
      newer(item.fixedIn, notes.version)
    )
      throw new Error('Review security notice identifiers, dates and affected release ranges')
    ids.add(item.id)
  }
  return { notes, advisories }
}

type Publication = ReturnType<typeof verifiedPublication>['publication']
type Locale = (typeof locales)[number]
const sections = {
  de: {
    features: 'Neu',
    fixes: 'Korrekturen',
    security: 'Sicherheit',
    breaking: 'Inkompatible Änderungen',
    steps: 'Erforderliche Schritte',
  },
  en: {
    features: 'Features',
    fixes: 'Fixes',
    security: 'Security',
    breaking: 'Breaking changes',
    steps: 'Required steps',
  },
}
const urgency = { low: 'niedrig', moderate: 'mittel', high: 'hoch', critical: 'kritisch' }
function notice(item: Publication['advisories'][number], lang: Locale) {
  const { id, affectedFrom, fixedIn } = item
  return [
    id + ' · ' + (lang === 'de' ? urgency[item.urgency] : item.urgency),
    lang === 'de'
      ? 'Betroffen ab ' + affectedFrom + ' bis ausschließlich ' + fixedIn + '.'
      : 'Affected from ' + affectedFrom + ' up to but excluding ' + fixedIn + '.',
    item[lang],
    lang === 'de'
      ? 'Abhilfe ab ' +
        fixedIn +
        '. Vor dem Update die signierte Vorschau und nötige Zwischenversionen prüfen.'
      : 'Fixed in ' +
        fixedIn +
        '. Check the signed preview and required intermediate versions before updating.',
  ].join('\n')
}

function releaseText({ notes }: Publication, lang: Locale) {
  const text = [
    'Crawl Foundry ' + notes.version + ' · ' + notes.published,
    (lang === 'de' ? 'Geschätzte Ausfallzeit ' : 'Estimated downtime ') + notes.downtimeMinutes + ' min',
  ]
  for (const key of Object.keys(sections[lang]) as (keyof typeof sections.de)[]) {
    const lines = notes[lang][key]
    if (lines.length) text.push('', sections[lang][key], ...lines.map((line) => '- ' + line))
  }
  return text.join('\n')
}

const xml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function entry(id: string, title: string, date: string, de: string, en: string) {
  return [
    '<entry>',
    '<id>urn:crawlfoundry:' + id + '</id>',
    '<title>' + xml(title) + '</title>',
    '<updated>' + date + 'T00:00:00Z</updated>',
    '<content type="text">' + xml(de + '\n\n' + en) + '</content>',
    '</entry>',
  ].join('\n')
}

// Derived text only. Keep the three channel files, trusted key and private proofs separate.
export function writePublication(folder: string, publication: Publication) {
  const { notes, advisories } = publication
  const heading = 'Crawl Foundry ' + notes.version
  const atom = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '<id>urn:crawlfoundry:releases</id>',
    '<title>Crawl Foundry · Releases</title>',
    '<author><name>Crawl Foundry</name></author>',
    '<link rel="self" href="releases.atom" type="application/atom+xml"/>',
    '<updated>' + notes.published + 'T00:00:00Z</updated>',
    entry(
      'release:' + notes.version,
      heading,
      notes.published,
      releaseText(publication, 'de'),
      releaseText(publication, 'en'),
    ),
    ...advisories.map((item) =>
      entry(
        'notice:' + item.id,
        item.id + ' · ' + item.urgency,
        item.published,
        notice(item, 'de'),
        notice(item, 'en'),
      ),
    ),
    '</feed>',
    '',
  ]
  mkdirSync(folder, { mode: 0o700 })
  for (const lang of locales) {
    const body = [releaseText(publication, lang), ...advisories.map((item) => notice(item, lang))]
    writeFileSync(join(folder, 'release.' + lang + '.txt'), body.join('\n\n') + '\n', { flag: 'wx' })
  }
  writeFileSync(join(folder, 'releases.atom'), atom.join('\n'), { flag: 'wx' })
}
