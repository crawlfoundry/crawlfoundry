import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { checkGap, ruleText } from '@crawlfoundry/contracts/audit-export'
import type { Rule } from '@crawlfoundry/contracts/evidence'
import { collect } from '@crawlfoundry/core/worker'
import { analyze } from '../../packages/core/src/rules.ts'

const origin = 'https://garten.example'

async function sitemapRun(limit: number, linked: string, targetHtml: string) {
  const result = await collect(
    origin,
    randomUUID(),
    limit,
    ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html: path === '/' ? `<a href="${linked}">Hilfe</a>` : targetHtml,
      }),
    AbortSignal.timeout(5000),
    { sitemap: () => Promise.resolve({ paths: new Set(['/ziel']), limited: false }) },
  )
  assert.ok(result.ok)
  return result
}

async function sitemapGaps(limit: number) {
  const run = await sitemapRun(limit, '/hilfe', '<h1>Garten</h1>')
  const home = run.details.pages[0]
  assert.ok(home?.facts && home.path === '/')
  assert.equal(run.crawl.sitemapUnchecked, limit === 2 ? 1 : 0)
  const page = { ...home, issues: home.issues.map((issue) => issue.rule) }
  assert.equal(checkGap('sitemap_unreadable', page), undefined, 'Die Liste selbst ist lesbar')
  return [checkGap('sitemap_error', page), checkGap('sitemap_blocked', page)]
}

await test('Seitenlimit lässt das einzige Sitemap-Ziel ungeprüft', async () => {
  assert.ok(
    (await sitemapGaps(2)).every((gap) => gap !== undefined),
    'Ohne Besuch von /ziel sind Fehler und Sperre offen',
  )
})

await test('Geprüftes Sitemap-Ziel schließt beide Prüfungen ab', async () => {
  assert.deepEqual(
    await sitemapGaps(3),
    [undefined, undefined],
    'Nach erfolgreichem Abruf von /ziel sind beide Prüfungen bestanden',
  )
})

function canonicalGap(first: string, second: string) {
  const html = [first, second].map((href) => `<link rel="canonical" href="${href}">`).join('')
  const { facts, issues } = analyze(html, origin, '/')
  assert.ok(!issues.some((i) => i.rule === 'canonical_multiple'), 'Kein belegter Zielkonflikt')
  return checkGap('canonical_multiple', { status: 200, facts, issues: issues.map((i) => i.rule) })
}

await test('Zwei unlesbare Hauptadressen', () => {
  assert.notEqual(
    canonicalGap('http://[', 'https://['),
    undefined,
    'Zwei ungültige Adressen belegen kein eindeutiges Ziel',
  )
})

await test('Zwei Schreibweisen derselben Hauptadresse sind eindeutig', () => {
  assert.equal(canonicalGap('/', origin + '/'), undefined, 'Zwei gleiche Ziele zählen als eines')
})

function reported(html: string, rule: Rule) {
  return analyze(html, origin, '/').issues.some((issue) => issue.rule === rule)
}

await test('Unsichtbares Zeichen als einzige H1', () => {
  assert.ok(reported('<h1>\u200b</h1>', 'heading_missing'), 'U+200B ist keine lesbare Überschrift')
})

await test('Lesbare H1 zählt', () => {
  assert.ok(!reported('<h1>Rosen</h1>', 'heading_missing'), 'Eine lesbare H1 zählt')
})

function emptyLabels(text: string) {
  const html =
    `<title>${text}</title><meta name="description" content="${text}">` + `<a href="/b">${text}</a>`
  const { issues } = analyze(html, origin, '/')
  return ['title_missing', 'description_missing', 'anchor_empty'].filter((rule) =>
    issues.some((i) => i.rule === rule),
  )
}

await test('Unsichtbare Titel, Beschreibungen und Linktexte', () => {
  assert.deepEqual(
    emptyLabels('\u200b'),
    ['title_missing', 'description_missing', 'anchor_empty'],
    'U+200B allein füllt weder die Kopfangaben noch den Linktext',
  )
})

await test('Lesbare Titel, Beschreibungen und Linktexte zählen', () => {
  assert.deepEqual(emptyLabels('Rosenpflege'), [], 'Lesbare Angaben und Linktexte zählen')
})

function insecure(form: string, button = '') {
  return reported(
    `<dialog open><form ${form}><button ${button}>Weiter</button></form></dialog>`,
    'form_insecure',
  )
}

const target = 'http://garten.example/weiter'

await test('Ein Dialog schließt ohne Versand', () => {
  assert.equal(insecure(`method="dialog" action="${target}"`), false, 'Kein Versand beim Schließen')
})

await test('Versand über HTTP fällt auf', () => {
  assert.ok(insecure(`method="post" action="${target}"`), 'POST über HTTP muss auffallen')
})

await test('Die Schaltfläche schließt nur den Dialog', () => {
  assert.equal(
    insecure('method="post" action="/"', `formmethod="dialog" formaction="${target}"`),
    false,
    'Die Schaltfläche verwendet ihre HTTP-Adresse bei formmethod="dialog" nicht',
  )
})

await test('Eine Schaltfläche kann den Versand im Dialog aktivieren', () => {
  assert.ok(
    insecure('method="dialog"', `formmethod="post" formaction="${target}"`),
    'Ein ausdrücklich sendender Knopf im Dialog bleibt prüfbar',
  )
})

await test('Eine sendende Schaltfläche erbt die Adresse ihres Dialogformulars', () => {
  assert.ok(insecure(`method="dialog" action="${target}"`, 'formmethod="post"'))
  assert.ok(
    reported(
      `<button form="f" formmethod="get">Weiter</button><form id="f" method="dialog" action="${target}">`,
      'form_insecure',
    ),
  )
})

function missingBodyLink(exclude: string) {
  const html = `<main><p>${'Wort '.repeat(100)}<a href="/hilfe">Hilfe</a></p></main>`
  const page = analyze(html, origin, '/', { scope: { exclude: [exclude] } })
  assert.ok((page.facts.content?.words ?? 0) >= 100)
  if (exclude === '/hilfe') {
    assert.equal(page.links.length, 0, 'Das Ziel bleibt ausgeschlossen')
    assert.equal(page.facts.links?.body, undefined)
  }
  return page.issues.some((i) => i.rule === 'link_body_missing')
}

await test('Interner Textlink zu einem ausgeschlossenen Ziel', () => {
  assert.equal(missingBodyLink('/hilfe'), false, 'Trotz Ausschluss steht der Link im Text')
})

await test('Ein Textlink im Prüfbereich zählt', () => {
  assert.equal(missingBodyLink('/shop'), false, 'Ein interner Textlink im Prüfbereich zählt')
})

function ratingHint(ratingValue: string | number, single = false) {
  const rating = single
    ? {
        review: {
          '@type': 'Review',
          author: { '@type': 'Person', name: 'Anna' },
          reviewRating: { '@type': 'Rating', ratingValue },
        },
      }
    : { aggregateRating: { '@type': 'AggregateRating', ratingValue, ratingCount: 12 } }
  const data = {
    '@context': 'https://schema.org',
    '@graph': [{ '@type': 'Product', name: 'Stuhl', ...rating }],
  }
  const html = `<script type="application/ld+json">${JSON.stringify(data)}</script>
    <main>Stuhl, ${single ? 'Anna' : '12 Bewertungen'}, ${ratingValue}</main>`
  const { facts, issues } = analyze(html, origin, '/')
  assert.equal(facts.structured?.profiles?.checked, 1, 'Das Produkt wurde geprüft')
  return issues.some((i) => i.rule === 'structured_fields')
}

await test('Gesamtbewertung mit eigener Skala', () => {
  assert.deepEqual(
    [ratingHint('80%'), ratingHint('4/5')],
    [false, false],
    'Weder Prozent noch Bruch erfordern zusätzlich ein Angebot',
  )
})

await test('Gesamtbewertung als Zahl genügt', () => {
  assert.equal(ratingHint(4), false, 'Vier von fünf Sternen mit zwölf Bewertungen genügen')
})

await test('Einzelbewertung mit eigener Skala', () => {
  assert.equal(ratingHint('4/5', true), false, 'Die Rezension mit Autorin und Bruchwert genügt')
})

await test('Einzelbewertung als Zahl mit Autorin genügt', () => {
  assert.equal(ratingHint(4, true), false, 'Die Rezension mit Autorin und vier Sternen genügt')
})

await test('Ungültige Bewertungsskalen bleiben auffällig', () => {
  for (const value of ['101%', '-1%', '4/0', '6/5', '4/5/5']) {
    assert.ok(ratingHint(value))
    assert.ok(ratingHint(value, true))
  }
})

async function noindexTexts(linked: string) {
  const run = await sitemapRun(3, linked, '<meta name="robots" content="noindex">')
  const page = run.details.pages.find((p) => p.path === '/ziel')
  const finding = page?.issues.find((i) => i.rule === 'sitemap_noindex')
  assert.ok(finding, 'Die gelistete Seite mit noindex wird erkannt')
  return [ruleText(finding.rule, 'de').what, ruleText(finding.rule, 'en').what]
}

await test('Verlinkte Sitemap-Seite mit noindex', async () => {
  assert.doesNotMatch(
    (await noindexTexts('/ziel')).join('\n'),
    /verlinkt.*nicht erkannt|linked.*not detected/i,
    'Die Erklärung darf die erkannte verlinkte Seite in keiner Sprache ausschließen',
  )
})

await test('Auch eine unverlinkte Seite nennt Sitemap und noindex', async () => {
  for (const text of await noindexTexts('/hilfe')) {
    assert.match(text, /sitemap/i, 'Die Erklärung nennt die Sitemap')
    assert.match(text, /noindex/i, 'Die Erklärung nennt noindex')
  }
})
