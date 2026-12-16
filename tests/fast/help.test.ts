import assert from 'node:assert/strict'
import { test } from 'node:test'
import { routes } from '../../apps/web/src/context.ts'
import { translator } from '../../apps/web/src/messages.ts'
import { hints, sharedHints } from '../../apps/web/src/help-steps.ts'
import { placement } from '../../apps/web/src/help-layout.ts'
import { reportKinds, reportPreview } from '../../apps/web/src/help-preview.ts'

await test('local diagnostics allow only a localized section, a selected type and a numeric release', () => {
  const t = translator('de')
  assert.equal(
    reportPreview('/dashboard', 'hpBug', '0.0.2', t),
    'Crawl Foundry 0.0.2\nBereich · Dashboard\nArt der Meldung · Fehler',
  )
  for (const release of [
    '',
    '1.2.3?token=abc',
    'Branch /website/ID',
    '1.2.3+somehash',
    '1.2.3\nprivate',
    '<input>',
    '8a61da40-b474-4ed8-b321-3a4b8018c07a',
  ]) {
    assert.equal(
      reportPreview('/dashboard', 'hpBug', release, t),
      'Crawl Foundry\nBereich · Dashboard\nArt der Meldung · Fehler',
    )
  }
  for (const locale of ['de', 'en'] as const)
    for (const path of routes)
      for (const kind of reportKinds) {
        const text = reportPreview(path, kind, '1.2.3', translator(locale))
        assert.doesNotMatch(text, /[?&#/]|https?:|@|\b[\da-f]{8}-/i)
        assert.equal(text.split('\n').length, 3)
      }
})

await test('guide topics and descriptions exist in both languages and never reuse a page-specific first step', () => {
  const all = [
    ...sharedHints,
    ...routes.flatMap((route) => hints(route)),
    ...hints('/uebersicht', 'besucher'),
    ...hints('/uebersicht', 'google'),
  ]
  for (const locale of ['de', 'en'] as const) {
    const t = translator(locale)
    for (const [selector, topic] of all) {
      assert.ok(selector)
      assert.ok(t(topic))
      assert.ok(t(`${topic}Text`).length > 20)
    }
  }
  const first = [
    '/dashboard',
    '/uebersicht',
    '/einstellungen',
    '/action',
    '/audit',
    '/keywords',
    '/berichte',
    '/wissen',
  ] as const
  const topics = [
    ...first.map((route) => hints(route)[0]?.[1]),
    hints('/uebersicht', 'besucher')[0]?.[1],
    hints('/uebersicht', 'google')[0]?.[1],
  ]
  assert.ok(topics.every(Boolean))
  assert.equal(new Set(topics).size, topics.length)
})

await test('tour card stays beside its actual target and preserves room on a short, narrow screen', () => {
  const desktop = { width: 1400, height: 900 }
  const card = { width: 368, height: 210 }
  const top = placement({ left: 279, right: 1360, top: 85, bottom: 154 }, card, desktop, 68, 894)
  assert.ok(top.y > top.top + top.height)
  assert.equal(top.x, 279)
  const bottom = placement({ left: 1240, right: 1390, top: 785, bottom: 851 }, card, desktop, 68, 894)
  assert.ok(bottom.x + card.width < desktop.width)
  assert.ok(bottom.y + card.height < bottom.top)
  for (const width of [320, 375, 410]) {
    const mobile = { width: width - 16, height: 215 }
    const view = { width, height: 640 }
    for (const y of [65, 110, 400, 518]) {
      const box = placement(
        { left: 12, right: width - 12, top: y, bottom: y + 35 },
        mobile,
        view,
        60,
        576,
      )
      assert.ok(box.top <= y && box.top + box.height >= y + 35)
      assert.ok(box.x >= 8 && box.x + mobile.width <= width - 8)
      assert.ok(box.y > box.top + box.height || box.y + mobile.height < box.top)
      assert.ok(box.y >= 8 && box.y + mobile.height <= view.height - 8)
    }
  }
})
