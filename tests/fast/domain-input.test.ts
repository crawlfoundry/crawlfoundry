import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bareDomain, normalizeDomainInput, readDomainInput } from '../../apps/web/src/domain-input.ts'

await test('normalizeDomainInput accepts bare domains, www hosts and full URLs with paths', () => {
  assert.equal(
    normalizeDomainInput('https://www.x-werk1.example/WERKSTATT_LEISTUNGEN/CMS_LDA_UMBAU_BEISPIEL'),
    'www.x-werk1.example',
  )
  assert.equal(normalizeDomainInput('https://www.x-werk1.example/'), 'www.x-werk1.example')
  assert.equal(normalizeDomainInput('http://x-werk1.example/unterseite?a=1#top'), 'x-werk1.example')
  assert.equal(normalizeDomainInput('www.x-werk1.example/pfad'), 'www.x-werk1.example')
  assert.equal(normalizeDomainInput('x-werk1.example:8443/pfad'), 'x-werk1.example')
  assert.equal(normalizeDomainInput('//www.x-werk1.example/pfad'), 'www.x-werk1.example')
  assert.equal(normalizeDomainInput('  HTTPS://BÜCHER.example/shop  '), 'xn--bcher-kva.example')
  assert.equal(normalizeDomainInput('x-werk1.example.'), 'x-werk1.example')
})

await test('normalizeDomainInput rejects credentials, non-http schemes, IPs and local hosts', () => {
  for (const bad of [
    '',
    '   ',
    'https://',
    'https://me:password@shop.example/',
    'mailto:info@x-werk1.example',
    'ftp://x-werk1.example/file',
    'javascript:alert(1)',
    '127.0.0.1',
    'http://127.0.0.1/test',
    'localhost',
    'http://localhost:3000/',
    'office.internal',
    'site.local',
    'a..test',
    'foo bar.de',
  ]) {
    assert.equal(normalizeDomainInput(bad), undefined, bad)
  }
})

// Every pasted text falls into one of three answers: accept, ask, explain.
await test('readDomainInput accepts every unambiguous spelling of a website', () => {
  const cases: [string, string][] = [
    ['shop.de', 'shop.de'],
    ['SHOP.DE', 'shop.de'],
    ['  shop.de\n', 'shop.de'],
    ['shop.de/', 'shop.de'],
    ['https://shop.de', 'shop.de'],
    ['https://shop.de/', 'shop.de'],
    ['http://shop.de///', 'shop.de'],
    ['HTTPS://Www.Shop.De/', 'www.shop.de'],
    ['www.shop.de', 'www.shop.de'],
    ['//www.shop.de/pfad', 'www.shop.de'],
    ['https://www.x-werk1.example/WERKSTATT_LEISTUNGEN/CMS_LDA_UMBAU_BEISPIEL', 'www.x-werk1.example'],
    ['shop.de/kategorie/schuhe/', 'shop.de'],
    ['shop.de/pfad mit leerzeichen', 'shop.de'],
    ['shop.de?utm_source=news&gclid=a%20b', 'shop.de'],
    ['https://shop.de/a?next=https://anderer.de/', 'shop.de'],
    ['https://shop.de/a,b(c)', 'shop.de'],
    ['shop.de#kontakt', 'shop.de'],
    ['https://shop.de/#/warenkorb', 'shop.de'],
    ['shop.de:8443/pfad', 'shop.de'],
    ['http://shop.de:80', 'shop.de'],
    ['shop.de.', 'shop.de'],
    ['shop.de,', 'shop.de'],
    ['„shop.de“', 'shop.de'],
    ['"https://shop.de/"', 'shop.de'],
    ['(https://shop.de)', 'shop.de'],
    ['<https://shop.de/pfad>', 'shop.de'],
    ['- shop.de', 'shop.de'],
    ['shop.de&', 'shop.de'],
    ['\u200bshop\u00ad.de\ufeff', 'shop.de'],
    ['bücher.de', 'xn--bcher-kva.de'],
    ['https://BÜCHER.example/shop', 'xn--bcher-kva.example'],
    ['xn--bcher-kva.de', 'xn--bcher-kva.de'],
    ['blog.shop.de', 'blog.shop.de'],
    ['shop.co.uk', 'shop.co.uk'],
    ['studio.photography', 'studio.photography'],
    ['htps://shop.de', 'shop.de'],
    ['htttps://shop.de', 'shop.de'],
    ['ttps://shop.de', 'shop.de'],
    ['hhtps://shop.de', 'shop.de'],
    ['http//shop.de', 'shop.de'],
    ['https:/shop.de', 'shop.de'],
    ['https:shop.de', 'shop.de'],
    ['https;//shop.de', 'shop.de'],
    ['https:\\\\shop.de\\pfad', 'shop.de'],
    ['https:// shop.de', 'shop.de'],
    ['https://https://shop.de', 'shop.de'],
    ['https.de', 'https.de'],
    ['google.com', 'google.com'],
  ]
  for (const [raw, domain] of cases) {
    assert.deepEqual(readDomainInput(raw), { kind: 'domain', domain }, raw)
    assert.equal(normalizeDomainInput(raw), domain, raw)
  }
})

await test('readDomainInput asks when the text said something other than an address', () => {
  const cases: [string, string][] = [
    ['info@shop.de', 'shop.de'],
    ['mailto:info@shop.de', 'shop.de'],
    ['https://me:password@shop.example/', 'shop.example'],
    ['shop,de', 'shop.de'],
    ['www.shop,de/pfad', 'www.shop.de'],
    ['blog.shop,de', 'blog.shop.de'],
    ['www,shop,de', 'www.shop.de'],
    ['shop .de', 'shop.de'],
    ['www.shop. de', 'www.shop.de'],
    ['shop..de', 'shop.de'],
    ['foo bar.de', 'bar.de'],
    ['Unsere Seite ist https://shop.de/start, danke!', 'shop.de'],
    ['Schau mal: www.shop.de/angebot. Bzw.die alte', 'www.shop.de'],
    ['Website: shop.de', 'shop.de'],
    ['shop.de und www.shop.de', 'www.shop.de'],
    ['info@shop.de oder shop.de/kontakt', 'shop.de'],
    ['shop.de, info@shop.de', 'shop.de'],
    ['shop.de, max@gmail.com', 'shop.de'],
    ['[Zum Shop](https://shop.de/start)', 'shop.de'],
    ['ftp://shop.de/datei', 'shop.de'],
    ['view-source:https://shop.de/', 'shop.de'],
    ['sc-domain:shop.de', 'shop.de'],
    ['https://www.google.com/url?sa=t&url=https%3A%2F%2Fshop.de%2Fpfad&usg=x', 'shop.de'],
    ['https://www.google.de/search?q=site%3Ashop.de', 'shop.de'],
    ['https://www.google.de/search?q=shop.de&hl=de', 'shop.de'],
  ]
  for (const [raw, domain] of cases) {
    assert.deepEqual(readDomainInput(raw), { kind: 'ask', domain }, raw)
    assert.equal(normalizeDomainInput(raw), undefined, raw)
  }
})

await test('readDomainInput explains why a text is no website', () => {
  const cases: [string, string][] = [
    ['', 'empty'],
    ['   ', 'empty'],
    ['https://', 'unreadable'],
    ['shop', 'incomplete'],
    ['www.shop', 'incomplete'],
    ['mein shop', 'incomplete'],
    ['shop.', 'incomplete'],
    ['shop.d', 'incomplete'],
    ['shop-.de', 'incomplete'],
    ['1234', 'incomplete'],
    ['/kontakt', 'incomplete'],
    ['localhost', 'private'],
    ['http://localhost:3000/', 'private'],
    ['127.0.0.1', 'private'],
    ['http://192.168.178.1/test', 'private'],
    ['http://[::1]:3000/', 'private'],
    ['169.254.169.254', 'private'],
    ['8.8.8.8', 'private'],
    ['office.internal', 'private'],
    ['site.local', 'private'],
    ['nas.lan', 'private'],
    ['max@gmail.com', 'mailbox'],
    ['mailto:max@web.de', 'mailbox'],
    ['https://www.google.com/search?q=schuhe+kaufen&sca_esv=1', 'search'],
    ['https://www.bing.com/search?q=schuhe', 'search'],
    ['shop.de, blog.de', 'several'],
    ['shop.de\nblog.de', 'several'],
    ['shop.de,blog.de', 'several'],
    ['javascript:alert(1)', 'unreadable'],
    ['file:///C:/website/index.html', 'unreadable'],
    ['C:\\website\\index.html', 'unreadable'],
    ['???', 'empty'],
  ]
  for (const [raw, reason] of cases)
    assert.deepEqual(readDomainInput(raw), { kind: 'help', reason }, raw)
})

await test('readDomainInput stays fast on hostile pastes and bareDomain drops only www', () => {
  const start = performance.now()
  for (const part of ['a.', 'https', 'htp:', ' .', 'a,', 'x:', '(', '@', 'www.'])
    readDomainInput(part.repeat(Math.ceil(2048 / part.length)))
  assert.ok(performance.now() - start < 500)
  assert.equal(bareDomain('www.shop.de'), 'shop.de')
  assert.equal(bareDomain('www2.shop.de'), 'www2.shop.de')
})
