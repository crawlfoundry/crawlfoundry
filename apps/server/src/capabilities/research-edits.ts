import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  AddResearchTopic,
  EditedFound,
  EditFound,
  NamedTopic,
  RenameResearchTopic,
  type ResearchFilter,
  ResearchTopicOnly,
  sample,
} from '@crawlfoundry/contracts/agent/research'
import { addresses, researchEdits } from '@crawlfoundry/core'
import { wrong } from './execute.ts'
import { fromTrash, toTrash } from './items.ts'
import { capability } from './registry.ts'
import { candidates, keysOf } from './research-runs.ts'

// What people and programs change about the keywords of a research: which stay visible and
// topics of its own beside the computed ones.
const page = addresses.sitePaths.researchRun
const stored = { source: 'entered' as const }

type Chosen = { phrases?: string[] | undefined; filter?: ResearchFilter | undefined }
const chosen = ({ phrases, filter }: Chosen) => ({
  ...(phrases && { keys: keysOf(phrases) }),
  ...(filter && { filter: candidates(filter) }),
})

const keywords = capability({
  id: 'research.keywords_change',
  right: 'write',
  idempotent: true,
  title: { de: 'Gefundene Keywords ordnen', en: 'Sort found keywords' },
  text: {
    de: 'Blendet gefundene Keywords aus oder wieder ein und gibt ihnen ein eigenes Thema. Ausgeblendete fehlen in Listen, Zahlen, Dateien und Käufen dieser Recherche.',
    en: 'Hides found keywords or shows them again and gives them a topic of their own. Hidden ones are left out of lists, counts, files and purchases of this research.',
  },
  input: EditFound,
  output: EditedFound,
  rest: { method: 'PATCH', path: '/research-runs/{run}/keywords' },
  untrusted: ['topic.name'],
  example: { run: sample.run, phrases: [sample.phrase], topic: 'Kaufberatung' },
  async run({ db, actor, site }, { run, phrases, filter, hidden, topic }) {
    if (!phrases === !filter) throw wrong(filter ? 'filter' : 'phrases', 'custom')
    const data = await researchEdits(db).edit(actor, site.id, run, {
      ...chosen({ phrases, filter }),
      ...(hidden !== undefined && { hidden }),
      ...(topic !== undefined && { topic }),
    })
    return { ...stored, data, link: page(run) }
  },
})
const topicAdd = capability({
  id: 'research.topic_add',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Eigenes Thema anlegen', en: 'Add a topic' },
  text: {
    de: 'Legt ein eigenes Thema in einer Recherche an und ordnet ihm Keywords zu. Es bleibt, wenn die Recherche weiter wächst.',
    en: 'Adds a topic of its own to a research and gives it keywords. It stays when the research grows.',
  },
  input: AddResearchTopic,
  output: EditedFound,
  rest: { method: 'POST', path: '/research-runs/{run}/topics' },
  untrusted: ['topic.name'],
  example: { run: sample.run, topicName: 'Holzhäuser', filter: { include: ['holz'] } },
  async run({ db, actor, site }, { run, topicName, phrases, filter }) {
    if (phrases && filter) throw wrong('filter', 'custom')
    const data = await researchEdits(db).addTopic(actor, site.id, run, {
      name: topicName,
      ...chosen({ phrases, filter }),
    })
    return { ...stored, data, link: page(run) }
  },
})
const topicRename = capability({
  id: 'research.topic_rename',
  right: 'write',
  idempotent: true,
  title: { de: 'Eigenes Thema umbenennen', en: 'Rename a topic' },
  text: {
    de: 'Benennt ein eigenes Thema einer Recherche um.',
    en: 'Renames a topic of its own in a research.',
  },
  input: RenameResearchTopic,
  output: NamedTopic,
  rest: { method: 'PATCH', path: '/research-runs/{run}/topics/{topicId}' },
  untrusted: ['name'],
  example: { run: sample.run, topicId: sample.topic, topicName: 'Ratgeber' },
  run: async ({ db, actor, site }, { run, topicId, topicName }) => ({
    ...stored,
    data: await researchEdits(db).renameTopic(actor, site.id, run, topicId, topicName),
    link: page(run),
  }),
})
const topicDelete = capability({
  id: 'research.topic_delete',
  right: 'delete',
  title: { de: 'Eigenes Thema löschen', en: 'Delete a topic' },
  text: {
    de: 'Legt ein eigenes Thema einer Recherche in den Papierkorb. Seine Keywords haben dann wieder ihr berechnetes Thema.',
    en: 'Moves a topic of its own in a research to the trash. Its keywords then have their computed topic again.',
  },
  input: ResearchTopicOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/research-runs/{run}/topics/{topicId}' },
  untrusted: ['label'],
  example: { run: sample.run, topicId: sample.spareTopic },
  async run(call, { run, topicId }) {
    const { id } = await researchEdits(call.db).topicOf(call.actor, call.site.id, run, topicId)
    return { data: await toTrash(call, 'research.topic', id), link: page(run) }
  },
})
const topicRestore = capability({
  id: 'research.topic_restore',
  right: 'write',
  title: { de: 'Eigenes Thema zurückholen', en: 'Restore a topic' },
  text: {
    de: 'Holt ein eigenes Thema einer Recherche mit seinen Keywords aus dem Papierkorb.',
    en: 'Brings a topic of its own in a research back from the trash with its keywords.',
  },
  input: ResearchTopicOnly,
  output: Restored,
  rest: { method: 'POST', path: '/research-runs/{run}/topics/{topicId}/restore' },
  untrusted: ['label'],
  example: { run: sample.run, topicId: sample.deletedTopic },
  async run(call, { run, topicId }) {
    const id = await researchEdits(call.db).deletedTopicOf(call.actor, call.site.id, run, topicId)
    return { data: await fromTrash(call, 'research.topic', id), link: page(run) }
  },
})
export const edits = { keywords, topicAdd, topicRename }
export const topicTrash = [topicRestore, topicDelete]
