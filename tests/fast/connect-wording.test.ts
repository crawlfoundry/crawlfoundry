// An installation that pays from its balance at Crawl Foundry reads other words
// than one with an own supplier account. Both share the same screens.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failureCause } from '@crawlfoundry/contracts/order-attention'
import { balanceWording, payerText } from '../../apps/web/src/balance-wording.ts'
import { failureLabel, freeLabel } from '../../apps/web/src/failure-reasons.ts'
import { messages, translator, type Label } from '../../apps/web/src/messages.ts'

const names = (text: string) => [...text.matchAll(/\{(\w+)[,}]/g)].map((match) => match[1]!)

await test('the words for a paid balance need nothing the screens do not provide', () => {
  for (const [own, paid] of Object.entries(balanceWording) as [Label, Label][])
    for (const language of [0, 1] as const) {
      const given = new Set(names(messages[own][language]))
      for (const name of names(messages[paid][language]))
        assert.ok(given.has(name), `${paid} needs {${name}}, ${own} does not provide it`)
    }
})

await test('a linked installation reads balance wording without a supplier name', () => {
  for (const locale of ['de', 'en'] as const) {
    const own = translator(locale),
      linked = translator(locale, true)
    assert.notEqual(linked('koOwn'), own('koOwn'))
    assert.equal(linked('overview'), own('overview'))
    for (const paid of Object.values(balanceWording))
      assert.doesNotMatch(messages[paid].join(' '), /DataForSEO|OpenRouter/i, paid)
  }
})

await test('market terms use the quoted payer even after changing accounts', () => {
  for (const locale of ['de', 'en'] as const) {
    const own = translator(locale)
    const cloud = translator(locale, 'cloud')
    assert.equal(cloud('mlDirectBilling'), own('mlCloudBilling'))
    assert.equal(cloud('dvBuyTerms'), own('cnEach'))
    assert.equal(cloud('dvNoPlatformCharge'), own('cnBilled'))
    for (const t of [own, cloud, translator(locale, true)]) {
      for (const key of ['mlDirectBilling', 'mlUsdBilling'] as const) {
        assert.equal(t(key, undefined, 'wallet'), own('mlCloudBilling'))
        assert.equal(t(key, undefined, 'connect'), own('cnPaidBalance'))
        assert.equal(t(key, undefined, 'supplier'), own(key))
      }
      const host = { host: 'shop.example' }
      assert.equal(t('mlConsent', host, 'wallet'), own('cnTransfer'))
      assert.equal(t('mlConsent', host, 'supplier'), own('mlConsent', host))
      assert.equal(t('mlConsent', host, 'connect'), own('cnTransfer'))
      for (const key of ['koOwn', 'koOwnBilling', 'odBudgetNote', 'rkOperatorCost'] as const)
        assert.equal(t(key, undefined, 'supplier'), own(key))
    }
  }
})

await test('purchase previews name the balance, the own account or the simulation', () => {
  for (const locale of ['de', 'en'] as const) {
    for (const linked of [true, false, 'cloud'] as const) {
      const t = translator(locale, linked)
      const name = 'Team'
      for (const channel of ['wallet', 'cloud'] as const)
        assert.equal(payerText(t, channel, name), t('ppBalanceOf', { name }))
      for (const channel of ['supplier', 'operator', 'selfhost'] as const)
        assert.equal(payerText(t, channel, name), t('ppOwnAccess'))
      assert.equal(payerText(t, 'connect', name), t('cnBalanceAt'))
      for (const channel of ['wallet', 'connect', 'supplier'] as const)
        assert.equal(payerText(t, channel, name, true), t('ppTestBalance', { name }))
    }
  }
})

await test('a declined purchase never sends anybody to a Connect page that does not exist', () => {
  const link = messages[failureLabel('declined', false, true)]
  assert.match(link.join(' '), /unter Connect.*under Connect/)
  for (const operator of [true, false]) {
    const [de, en] = messages[failureLabel('declined', true, operator)]
    assert.doesNotMatch(de + en, /(unter|under) Connect/)
    assert.match(de, /Es wurde nichts berechnet/)
    assert.match(en, /Nothing was charged/)
    // Only the operator can run the command.
    assert.equal(de.includes('release-connect') && en.includes('release-connect'), operator)
  }
  // The order list names the same person, not a supplier that was out of reach.
  assert.equal(failureCause.declined, 'operator')
  for (const former of [true, false]) assert.equal(failureLabel('busy', former, true), 'dvReasonBusy')
})

await test('only an own supplier account may get an invoice of its own', () => {
  const separate = /separat/
  const note = (reason: 'rejected' | 'declined', former: boolean, linked: boolean) => {
    const label = freeLabel(reason, former)
    return label && translator('de', linked)(label)
  }
  assert.match(note('rejected', false, false) ?? '', separate)
  assert.doesNotMatch(note('rejected', false, true) ?? '', separate)
  assert.doesNotMatch(note('rejected', true, false) ?? '', separate)
  // Its reason already says that nothing was charged.
  for (const former of [true, false]) assert.equal(note('declined', former, false), undefined)
})
