import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  IndexNowAddresses,
  IndexNowAddressesInput,
  IndexNowInput,
  IndexNowState,
  IndexNowSubmitInput,
  IndexNowSubmitted,
} from '@crawlfoundry/contracts/agent/index-now'
import { keyFile, type IndexPing } from '@crawlfoundry/contracts/index-ping'
import { addresses, webmastersOf } from '@crawlfoundry/core'
import { wrong } from './execute.ts'
import { capability, tool, type Call } from './registry.ts'

// Tells search engines which pages of the own website changed. Nothing here is read by Google.
const link = addresses.sitePaths.index
function stateOf({ site }: Call<'site'>, found: IndexPing) {
  const { key, host, reason, checkedAt, used, limit, last } = found
  return {
    data: {
      state: host ? ('ready' as const) : ('proof_missing' as const),
      ...{ issue: reason, host, today: { used, limit }, google: 'not_included' as const },
      checkedAt: checkedAt === null ? null : instant(checkedAt),
      file: key === null ? null : { address: keyFile(host ?? site.domain, key), content: key },
      last: last && {
        submittedAt: instant(last.sentAt),
        ...{ state: last.state, issue: last.reason, addresses: last.addresses },
      },
    },
    asOf: checkedAt,
    source: 'entered' as const,
    missing: found.mayRun ? [] : [{ fields: ['file'], reason: 'no_right' as const }],
    link,
  }
}

const state = capability({
  id: 'audit.index_now',
  right: 'read',
  title: { de: 'IndexNow: Stand lesen', en: 'IndexNow: read the state' },
  text: {
    de: 'Ob die Website ihre Schlüsseldatei trägt, wie viele Adressen heute gemeldet wurden und was aus der letzten Meldung wurde.',
    en: 'Whether the website carries its key file, how many addresses were reported today and what became of the last report.',
  },
  input: IndexNowInput,
  output: IndexNowState,
  rest: { method: 'GET', path: '/index-now' },
  example: {},
  // The file is shown with the right to report only.
  async run(call) {
    const actor = call.as('audit', 'run') ?? call.actor
    return stateOf(call, await webmastersOf(call.db).ping.read(actor, call.site.id))
  },
})

const position = (after: string | null) => {
  if (after === null) return null
  const [, at, path] = /^(\d{1,15}) (\/.*)$/s.exec(after) ?? []
  if (!at || !path) throw wrong('cursor', 'invalid_value')
  return { at: Number(at), path }
}
const reported = capability({
  id: 'audit.index_now_addresses',
  right: 'read',
  paged: true,
  title: { de: 'IndexNow: gemeldete Adressen', en: 'IndexNow: reported addresses' },
  text: {
    de: 'Jede gemeldete Adresse mit ihrer letzten Meldung, die neueste zuerst. accepted heißt angenommen, nicht besucht und nicht im Index.',
    en: 'Every reported address with its latest report, the newest first. accepted means taken, neither visited nor indexed.',
  },
  input: IndexNowAddressesInput,
  output: IndexNowAddresses,
  untrusted: ['items.url'],
  rest: { method: 'GET', path: '/index-now/addresses' },
  example: {},
  async run({ db, actor, site, page }, { search }) {
    const found = await webmastersOf(db).ping.reported(actor, site.id, {
      ...{ search, after: position(page.after), size: page.limit + 1 },
    })
    const rows = found.items.slice(0, page.limit)
    const end = found.items.length > page.limit ? rows.at(-1) : undefined
    return {
      data: {
        items: rows.map(({ host, path, sentAt, state, reason }) => ({
          ...{ url: `https://${host}${path}`, submittedAt: instant(sentAt), state, issue: reason },
        })),
      },
      total: found.total,
      next: end ? `${end.sentAt} ${end.path}` : null,
      asOf: rows[0]?.sentAt,
      source: 'entered',
      link,
    }
  },
})

const check = capability({
  id: 'audit.index_now_check',
  right: 'run',
  title: { de: 'IndexNow: Schlüsseldatei prüfen', en: 'IndexNow: check the key file' },
  text: {
    de: 'Legt beim ersten Mal den Schlüssel der Website an und nennt Name und Inhalt der Datei. Danach wird sie auf der eigenen Website gelesen. Ablegen muss sie ein Mensch oder das System der Website.',
    en: 'Creates the key of the website on the first call and names the file and its content. It is then read on the own website. A person or the system of the website has to put it there.',
  },
  input: IndexNowInput,
  output: IndexNowState,
  rest: { method: 'POST', path: '/index-now/check' },
  idempotent: true,
  additive: true,
  example: {},
  run: async (call) => stateOf(call, await webmastersOf(call.db).ping.check(call.actor, call.site.id)),
})

const submit = capability({
  id: 'audit.index_now_submit',
  right: 'run',
  title: { de: 'IndexNow: Änderungen melden', en: 'IndexNow: report changes' },
  text: {
    de: 'Sendet Adressen der eigenen Website nach außen an die Suchmaschinen hinter IndexNow, darunter Bing, Yandex, Seznam, Naver und Yep. Google nimmt nicht teil. Nur neue, geänderte, umgezogene oder entfernte Seiten melden, nie die ganze Website auf Verdacht. Eine Meldung lässt sich nicht zurückholen und verspricht keinen Platz im Index.',
    en: 'Sends addresses of the own website out to the search engines behind IndexNow, among them Bing, Yandex, Seznam, Naver and Yep. Google does not take part. Report only new, changed, moved or removed pages, never the whole website on suspicion. A report cannot be taken back and promises no place in the index.',
  },
  input: IndexNowSubmitInput,
  output: IndexNowSubmitted,
  rest: { method: 'POST', path: '/index-now/submit' },
  idempotent: true,
  example: { addresses: ['/ratgeber'] },
  async run({ db, actor, site }, { addresses }) {
    const report = await webmastersOf(db).ping.submit(actor, site.id, addresses)
    return {
      data: {
        state: report.state === 'unproven' ? ('proof_missing' as const) : report.state,
        ...{ issue: report.reason, submitted: report.addresses, skipped: report.skipped },
      },
      source: 'entered',
      link,
    }
  },
})

export const indexNowTools = [
  tool(
    {
      name: 'index_now',
      title: { de: 'IndexNow lesen', en: 'Read IndexNow' },
      text: {
        de: 'Meldungen an Bing und andere Suchmaschinen, nicht an Google. state zeigt Schlüsseldatei und Tagesmenge, addresses die gemeldeten Adressen.',
        en: 'Reports to Bing and other search engines, not to Google. state shows the key file and the amount of the day, addresses the reported addresses.',
      },
    },
    { view: { state, addresses: reported } },
  ),
  tool(
    {
      name: 'index_now_submit',
      title: { de: 'Änderungen an Suchmaschinen melden', en: 'Report changes to search engines' },
      text: {
        de: 'Wirkt nach außen. check legt den Schlüssel an und liest seine Datei auf der Website, submit meldet geänderte Seiten der eigenen Website an Bing, Yandex, Seznam, Naver und Yep. Google nimmt nicht teil.',
        en: 'Acts outside. check creates the key and reads its file on the website, submit reports changed pages of the own website to Bing, Yandex, Seznam, Naver and Yep. Google does not take part.',
      },
    },
    { action: { check, submit } },
  ),
]
