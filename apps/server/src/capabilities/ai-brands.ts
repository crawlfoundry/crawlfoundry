import {
  Adopted,
  AdoptCompetitors,
  ChangeBrand,
  ChangeCompetitor,
  CompetitorOnly,
  CompetitorRow,
  OwnBrand,
  sample,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import { RivalNames, SaveOwnBrand } from '@crawlfoundry/contracts/visibility-export'
import { AdoptRivals } from '@crawlfoundry/contracts/visibility-summary'
import {
  adoptRivals,
  Fault,
  listRivals,
  nameRival,
  readOwnBrand,
  saveOwnBrand,
} from '@crawlfoundry/core'
import { programInput } from '../transport.ts'
import { brandOf } from './ai-figures.ts'
import { link } from './ai-query.ts'
import { fromTrash, toTrash } from './items.ts'
import { capability, type Call } from './registry.ts'

// The names that count in AI answers: those of the own brand and of its competitors.

const brand = capability({
  id: 'ai_visibility.brand_save',
  right: 'write',
  idempotent: true,
  title: { de: 'Eigene Marke ändern', en: 'Change the own brand' },
  text: {
    de: 'Ersetzt die Schreibweisen, die als Nennung zählen, oder die Ausschlüsse. Alte Antworten werden danach kostenlos neu gezählt.',
    en: 'Replaces the spellings that count as a mention or the exclusions. Stored answers are counted again afterwards, free of charge.',
  },
  input: ChangeBrand,
  output: OwnBrand,
  rest: { method: 'PATCH', path: '/ai/brand' },
  untrusted: ['questionBrands.brand', 'names', 'excludes'],
  example: { version: null, names: [sample.brand, 'Gärtnerei Beispiel Berlin'] },
  async run(call, change) {
    const { db, actor, site } = call
    const { names, excludes } = await readOwnBrand(db, actor, site.id)
    await saveOwnBrand(db, actor, site.id, programInput(SaveOwnBrand, { names, excludes, ...change }))
    return brandOf(call)
  },
})
const rivals = async ({ db, actor, site }: Call) => (await listRivals(db, actor, site.id)).items
const adopt = capability({
  id: 'ai_visibility.competitor_adopt',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Wettbewerber mitzählen', en: 'Count competitors' },
  text: {
    de: 'Zählt bestätigte Wettbewerber auch in den KI-Antworten. Andere Domains müssen erst als Wettbewerber bestätigt sein.',
    en: 'Counts confirmed competitors in AI answers too. Other domains have to be confirmed as competitors first.',
  },
  input: AdoptCompetitors,
  output: Adopted,
  rest: { method: 'POST', path: '/ai/competitors' },
  untrusted: ['competitors.names'],
  example: { domains: ['blumen.example'] },
  async run(call, wanted) {
    const { db, actor, site } = call
    const { added } = await adoptRivals(db, actor, site.id, programInput(AdoptRivals, wanted))
    return { data: { added, competitors: await rivals(call) }, source: 'entered', link }
  },
})
const competitor = capability({
  id: 'ai_visibility.competitor_save',
  right: 'write',
  idempotent: true,
  title: { de: 'Wettbewerber benennen', en: 'Name a competitor' },
  text: {
    de: 'Ersetzt Name und Schreibweisen eines Wettbewerbers. Ohne Namen werden nur seine Links gefunden.',
    en: 'Replaces the name and spellings of a competitor. Without a name only its links are found.',
  },
  input: ChangeCompetitor,
  output: CompetitorRow,
  rest: { method: 'PATCH', path: '/ai/competitors/{competitorId}' },
  untrusted: ['names'],
  example: { competitorId: sample.competitor, version: 0, names: ['Beet & Blatt', 'Beet und Blatt'] },
  async run(call, { competitorId: id, version, names }) {
    const wanted = programInput(RivalNames, { id, version, names })
    await nameRival(call.db, call.actor, call.site.id, wanted)
    const row = (await rivals(call)).find((rival) => rival.id === id)
    if (!row) throw new Fault('not_found')
    return { data: row, source: 'entered', link }
  },
})
const remove = capability({
  id: 'ai_visibility.competitor_delete',
  right: 'delete',
  title: { de: 'Wettbewerber nicht mehr zählen', en: 'Stop counting a competitor' },
  text: {
    de: 'Legt einen Wettbewerber der KI-Sichtbarkeit für 30 Tage in den Papierkorb.',
    en: 'Puts a competitor of AI visibility into the trash for 30 days.',
  },
  input: CompetitorOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/ai/competitors/{competitorId}' },
  untrusted: ['label'],
  example: { competitorId: sample.spareCompetitor },
  run: async (call, { competitorId }) => ({
    data: await toTrash(call, 'ai_visibility.competitor', competitorId),
  }),
})
const restore = capability({
  id: 'ai_visibility.competitor_restore',
  right: 'write',
  title: { de: 'Wettbewerber zurückholen', en: 'Restore a competitor' },
  text: {
    de: 'Holt einen gelöschten Wettbewerber aus dem Papierkorb zurück.',
    en: 'Brings a deleted competitor back from the trash.',
  },
  input: CompetitorOnly,
  output: Restored,
  rest: { method: 'POST', path: '/ai/competitors/{competitorId}/restore' },
  untrusted: ['label'],
  example: { competitorId: sample.deletedCompetitor },
  run: async (call, { competitorId }) => ({
    data: await fromTrash(call, 'ai_visibility.competitor', competitorId),
  }),
})

export const brandActions = { brand, competitor_adopt: adopt, competitor_change: competitor }
export const brandRest = [remove, restore]
