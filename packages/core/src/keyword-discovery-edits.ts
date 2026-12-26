import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AddTopic,
  EditCandidates,
  OwnTopic,
  runLimits,
  type CandidateFilter,
  type EditedCandidates,
} from '@crawlfoundry/contracts/keyword-discovery'
import {
  keywordDiscovery as store,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { candidateFilter } from './keyword-discovery-enrich.ts'
import { currentRun, findRun } from './keyword-discovery-runs.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// What people and programs change about the keywords of a research. Nothing found is lost:
// hidden keywords can be shown again, and the computed topic stays beside the own one.
type Chosen = { keys?: string[] | undefined; filter?: CandidateFilter | undefined }
type Topic = z.infer<typeof OwnTopic>

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
// The topic with this name, made if it is new.
async function topicNamed(tx: Tx, s: Scope, run: string, name: string): Promise<Topic> {
  const known = await store.ownTopics(tx, s.site, run)
  const found = known.find((topic) => same(topic.name, name))
  if (found) return found
  if (known.length >= runLimits.topics) throw new Fault('limit_reached')
  const topic = { id: randomBytes(8).toString('hex'), name }
  await store.addOwnTopic(tx, s, run, topic, Date.now())
  return topic
}

export function researchEdits(db: Database) {
  // Topics of a filter have to be current, as in every list.
  async function change<S extends z.ZodType>(
    actor: Principal,
    site: WorkspaceId,
    number: number,
    { keys, filter }: Chosen,
    write: (tx: Tx, s: Scope, run: string, keys: string[]) => Promise<z.output<S>>,
  ) {
    if (filter) await currentRun(db, actor, site, number, z.null(), () => Promise.resolve(null))
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const wanted = [...new Set(keys)]
      const rows = filter
        ? await store.candidateList(tx, s.site, run, candidateFilter(filter))
        : await store.candidatesByKey(tx, s.site, run, wanted)
      if (!filter && rows.length !== wanted.length) throw new Fault('not_found')
      return write(
        tx,
        s,
        run.id,
        rows.map((row) => row.key),
      )
    })
  }

  function edit(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const { hidden, topic: name, ...chosen } = EditCandidates.parse(raw)
    return change<typeof EditedCandidates>(actor, site, number, chosen, async (tx, s, run, keys) => {
      const topic = name && keys.length ? await topicNamed(tx, s, run, name) : null
      const own = name === undefined ? undefined : (topic?.id ?? null)
      return {
        changed: await store.editCandidates(tx, s.site, run, keys, { hidden, topic: own }),
        topic,
      }
    })
  }
  // Sent twice it stays one topic. Keywords it has already stay.
  function addTopic(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const { name, ...chosen } = AddTopic.parse(raw)
    return change<typeof EditedCandidates>(actor, site, number, chosen, async (tx, s, run, keys) => {
      const topic = await topicNamed(tx, s, run, name)
      return { changed: await store.editCandidates(tx, s.site, run, keys, { topic: topic.id }), topic }
    })
  }
  function renameTopic(
    actor: Principal,
    site: WorkspaceId,
    number: number,
    id: string,
    raw: unknown,
  ): Promise<Topic> {
    const name = OwnTopic.shape.name.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const known = await store.ownTopics(tx, s.site, run.id)
      if (!known.some((topic) => topic.id === id)) throw new Fault('not_found')
      if (known.some((topic) => topic.id !== id && same(topic.name, name))) throw new Fault('duplicate')
      await store.renameOwnTopic(tx, s.site, run.id, id, name)
      return { id, name }
    })
  }
  // Refuses a topic of another research before it goes to the trash or comes back.
  function topicOf(actor: Principal, site: WorkspaceId, number: number, id: string) {
    return moduleQuery('keywords', db, actor, site, OwnTopic, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const topic = (await store.ownTopics(tx, s.site, run.id)).find((x) => x.id === id)
      if (!topic) throw new Fault('not_found')
      return topic
    })
  }
  function deletedTopicOf(actor: Principal, site: WorkspaceId, number: number, id: string) {
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await store.deletedTopic(tx, (await findRun(tx, s, number)).id, id)))
        throw new Fault('not_found')
      return id
    })
  }
  return { edit, addTopic, renameTopic, topicOf, deletedTopicOf }
}
