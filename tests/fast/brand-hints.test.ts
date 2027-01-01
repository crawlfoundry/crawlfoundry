// Colors, type and logo from the start page of a website (packages/core/src/brand-hints.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contrastOnWhite } from '@crawlfoundry/contracts/documents'
import { brandHints, readBrand } from '@crawlfoundry/core/company-brief'

const url = 'https://www.garten.de/'
const page = (head: string, body = '') => `<!doctype html><head>${head}</head><body>${body}</body>`
const png = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(40)])

await test('the same logo in two sizes keeps its first place', () => {
  const html = '<img src="/logo.png" width="100"><img src="/logo.png" width="200">'
  assert.deepEqual(brandHints(html, url).logos, [{ path: '/logo.png', dark: false }])
})

await test('declared brand colors win over the most used ones', () => {
  const hints = brandHints(
    page(
      `<style>:root{--brand-primary:#0a5c36;--color-accent: rgb(224, 138, 60);--wp--preset--color--vivid-red:#cf2e2e}
       a{color:#1122cc} p{color:#1122cc} h1{color:#111;font-family:"Playfair Display", serif}</style>`,
    ),
    url,
  )
  assert.deepEqual(hints, { primary: '#0a5c36', accent: '#e08a3c', font: 'classic', logos: [] })
})
await test('a light color gets dark enough for text, grays and unknown values stay out', () => {
  const light = brandHints(page('<meta name="theme-color" content="#ffd400">'), url)
  assert.ok(light.primary && contrastOnWhite(light.primary) >= 4.5)
  const gray = brandHints(
    page('<meta name="theme-color" content="#ffffff"><style>a{color:red}</style>'),
    url,
  )
  assert.deepEqual([gray.primary, gray.accent, gray.font], [null, null, null])
  // The notation of common component libraries.
  const hsl = brandHints(page('<style>:root{--primary: 221 83% 40%}</style>'), url)
  assert.equal(hsl.primary, '#1147bb')
})
await test('a logo comes from the own address only and proves its type', async () => {
  const html = page(
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono&family=Material+Icons">',
    `<header><a class="site-logo"><img src="https://cdn.example.org/logo.png"><img src="/img/marke.png"></a></header>
     <img src="/img/logo.svg"><img src="/img/logo-white.png"><img src="/img/logo-fake.png"><img src="/team.png">`,
  )
  const read: string[] = []
  const brand = await readBrand(html, url, (path) => {
    read.push(path)
    const data = (path.includes('fake') ? Buffer.from('<svg onload=alert(1)>') : png).toString('base64')
    return Promise.resolve({ type: 'image/png' as const, data })
  })
  assert.deepEqual(read, ['/img/marke.png', '/img/logo-white.png'])
  assert.equal(brand.logoLight, 'data:image/png;base64,' + png.toString('base64'))
  assert.equal(brand.logoDark, brand.logoLight)
  assert.equal(brand.font, 'technical')
  const fake = await readBrand(page('', '<img src="/logo-fake.png">'), url, () =>
    Promise.resolve({ type: 'image/png', data: Buffer.from('<svg/>').toString('base64') }),
  )
  assert.equal(fake.logoLight, null)
  const large = await readBrand(page('', '<img src="/logo.png">'), url, () =>
    Promise.resolve({
      type: 'image/png',
      data: Buffer.concat([png, Buffer.alloc(300_000)]).toString('base64'),
    }),
  )
  assert.equal(large.logoLight, null)
})
