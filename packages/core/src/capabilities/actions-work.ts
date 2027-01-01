import { randomUUID } from 'node:crypto'
import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  BulkDone,
  BulkInput,
  BulkRemoveInput,
  Changed,
  ChangeInput,
  Claimed,
  ClaimInput,
  Created,
  CreateInput,
  Instructed,
  InstructInput,
  Linked,
  LinkInput,
  MeasureInput,
  NoteInput,
  QuestionInput,
  Released,
  ReleaseInput,
  RemoveInput,
  Reported,
  sample,
  Submitted,
  SubmitInput,
  TaskOnly,
  UnlinkInput,
  WithdrawInput,
  Withdrawn,
} from '@crawlfoundry/contracts/agent/actions'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted } from '@crawlfoundry/contracts/agent/items'
import { ProposalId } from '@crawlfoundry/contracts/agents'
import {
  claimLimits,
  type BulkTasks,
  type CreateTask,
  type WorkNoted,
} from '@crawlfoundry/contracts/task-work'
import { addresses } from '../index.ts'
import { changeTaskImpact } from '../agent-impact.ts'
import { addInstruction, removeTask } from '../tasks.ts'
import {
  askQuestion,
  bulkTasks,
  checkTask,
  claimNext,
  claimWork,
  createTask,
  linkTask,
  readTask,
  releaseWork,
  reportWork,
  restoreTask,
  submitResult,
  unlinkTask,
  updateTask,
  withdrawResult,
} from '../task-work.ts'
import { decide } from './actions-review.ts'
import { wrong } from './execute.ts'
import { toTrash } from './items.ts'
import { capability, tool, type Call } from './registry.ts'
import { briefFor, findingIn, historyOf, idsOf, owner, statusOf, taskLink, taskOf } from './task-rows.ts'

// Working on tasks: claim, report, ask, hand in. Approving a result stays with a
// person in the app, there is no capability for it.

const link = addresses.sitePaths.actions
const own = { taskId: sample.claimed }
const claimMinutes = claimLimits.usualMinutes

const claim = capability({
  id: 'actions.claim',
  right: 'write',
  title: { de: 'Aufgabe annehmen', en: 'Claim a task' },
  text: {
    de: 'Nimmt eine bestimmte Aufgabe an, ohne taskId die nächste freie nach Priorität. Antwortet mit dem ganzen Auftrag.',
    en: 'Claims the named task, or without taskId the next free one by priority. Answers with the whole brief.',
  },
  input: ClaimInput,
  output: Claimed,
  rest: { method: 'POST', path: '/tasks/claims' },
  additive: true,
  untrusted: [
    'brief.task.title',
    'brief.task.subject',
    'brief.task.pages',
    'brief.rationale',
    'brief.finding',
    'brief.recheck',
    'brief.evidence',
    'brief.affected',
    'brief.knowledge',
    'brief.instructions.program',
    'brief.next.addresses',
    'brief.writtenBy.program',
    'brief.proposed',
    'brief.company',
    'brief.links',
    'brief.questions',
    'brief.result',
    'brief.removed',
  ],
  example: { taskId: sample.task, model: 'claude-opus' },
  async run(call, { taskId, key = randomUUID(), minutes = claimMinutes, ...choice }) {
    const { db, actor, site } = call
    const { source, priority, page } = choice
    if (taskId && (source ?? priority ?? page)) throw wrong('taskId', 'invalid_value')
    const terms = { ...(choice.model && { model: choice.model }), minutes, key }
    const taken = taskId
      ? await claimWork(db, actor, site.id, (await taskOf(call, taskId)).packageId, terms)
      : await claimNext(db, actor, site.id, {
          ...terms,
          ...(source && { source }),
          ...(priority && { priority }),
          ...(page && { page }),
        })
    if (!taken) return { data: { claimed: false, claim: null, brief: null }, link }
    const { brief, answer } = await briefFor(call, taken.packageId)
    const held = { run: taken.runId, until: instant(taken.leaseUntil) }
    return { data: { claimed: true, claim: held, brief }, ...answer }
  },
})
const release = capability({
  id: 'actions.release',
  right: 'write',
  title: { de: 'Aufgabe zurückgeben', en: 'Release a task' },
  text: {
    de: 'Gibt eine angenommene Aufgabe ohne Ergebnis zurück. Danach ist sie wieder frei.',
    en: 'Gives a claimed task back without a result. It is free again afterwards.',
  },
  input: ReleaseInput,
  output: Released,
  rest: { method: 'DELETE', path: '/tasks/claims/{taskId}' },
  example: { taskId: sample.task, note: 'Die Vorlage liegt nicht in diesem Projekt.' },
  async run(call, { taskId, note }) {
    const { packageId, number } = await taskOf(call, taskId)
    const { status } = await releaseWork(call.db, call.actor, call.site.id, packageId, {
      ...(note && { note }),
    })
    return { data: { task: packageId, number, status }, link: taskLink(number) }
  },
})

// Every report also tells what others wrote since the last step of this connection.
async function reported(call: Call, packageId: PackageId, { leaseUntil, seq }: WorkNoted) {
  const { detail, item, lastStep } = await readTask(call.db, call.actor, call.site.id, packageId)
  const steps = historyOf(detail, owner(call))
  const before = steps.findLast(({ step, by }) => by === 'you' && step !== seq)?.step ?? 0
  return {
    data: {
      task: packageId,
      number: item.number,
      until: instant(leaseUntil),
      briefVersion: detail.briefVersion,
      news: steps.filter(({ step, by }) => step > before && by !== 'you'),
      lastStep,
    },
    link: taskLink(item.number),
  }
}
const note = capability({
  id: 'actions.note',
  right: 'write',
  title: { de: 'Zwischenstand melden', en: 'Report progress' },
  text: {
    de: 'Meldet einen Zwischenstand und verlängert die Annahme.',
    en: 'Reports progress and extends the claim.',
  },
  input: NoteInput,
  output: Reported,
  rest: { method: 'PATCH', path: '/tasks/claims/{taskId}' },
  additive: true,
  untrusted: ['news.program', 'news.text', 'news.result', 'news.options'],
  example: { ...own, note: 'Titel von drei Seiten angepasst, zwei fehlen noch.' },
  async run(call, { taskId, key = randomUUID(), minutes = claimMinutes, note: text }) {
    const { packageId } = await taskOf(call, taskId)
    const { db, actor, site } = call
    const done = await reportWork(db, actor, site.id, packageId, { note: text, minutes, key })
    return reported(call, packageId, done)
  },
})
const question = capability({
  id: 'actions.question',
  right: 'write',
  title: { de: 'Rückfrage stellen', en: 'Ask a question' },
  text: {
    de: 'Stellt einem Menschen eine Frage zur Aufgabe. Die Antwort steht später in actions_get, view events.',
    en: 'Asks a person about the task. The answer appears later in actions_get, view events.',
  },
  input: QuestionInput,
  output: Reported,
  rest: { method: 'POST', path: '/tasks/{taskId}/questions' },
  additive: true,
  untrusted: ['news.program', 'news.text', 'news.result', 'news.options'],
  example: {
    ...own,
    question: 'Soll die Preisangabe im Titel bleiben?',
    options: ['Ja', 'Nein'],
  },
  async run(call, { taskId, key = randomUUID(), minutes = claimMinutes, ...asked }) {
    const { packageId } = await taskOf(call, taskId)
    const { db, actor, site } = call
    const done = await askQuestion(db, actor, site.id, packageId, { ...asked, minutes, key })
    return reported(call, packageId, done)
  },
})
const attach = capability({
  id: 'actions.link',
  right: 'write',
  title: { de: 'Arbeitsergebnis anhängen', en: 'Attach something' },
  text: {
    de: 'Verknüpft eine Keyword-Liste, einen Bericht, ein Dokument oder einen Auftrag mit der Aufgabe.',
    en: 'Links a keyword list, report, document or order with the task.',
  },
  input: LinkInput,
  output: Linked,
  rest: { method: 'POST', path: '/tasks/{taskId}/links' },
  additive: true,
  idempotent: true,
  example: { ...own, kind: 'document', target: sample.document },
  async run(call, { taskId, kind, target }) {
    const { packageId, number } = await taskOf(call, taskId)
    const added = await linkTask(call.db, call.actor, call.site.id, packageId, { kind, target })
    return { data: { task: packageId, ...added }, link: taskLink(number) }
  },
})
const detach = capability({
  id: 'actions.unlink',
  right: 'write',
  title: { de: 'Verknüpfung lösen', en: 'Remove a link' },
  text: {
    de: 'Löst eine Verknüpfung. Das Verknüpfte selbst bleibt.',
    en: 'Removes a link. What it pointed to stays.',
  },
  input: UnlinkInput,
  output: Linked,
  rest: { method: 'DELETE', path: '/tasks/{taskId}/links/{linkId}' },
  example: { ...own, linkId: sample.link },
  async run(call, { taskId, linkId }) {
    const { packageId, number } = await taskOf(call, taskId)
    await unlinkTask(call.db, call.actor, call.site.id, packageId, linkId)
    return { data: { task: packageId, linkId, status: 'removed' as const }, link: taskLink(number) }
  },
})

const submit = capability({
  id: 'actions.submit',
  own: ['content_maker', 'technical_maker'],
  right: 'write',
  title: { de: 'Ergebnis abgeben', en: 'Submit a result' },
  text: {
    de: 'Gibt das Ergebnis einer angenommenen Aufgabe zur Prüfung ab und beendet die Annahme.',
    en: 'Hands in the result of a claimed task for a person to check and ends the claim.',
  },
  input: SubmitInput,
  output: Submitted,
  untrusted: ['content.conflicts', 'content.unproven'],
  rest: { method: 'POST', path: '/tasks/{taskId}/results' },
  additive: true,
  example: {
    ...own,
    kind: 'instruction',
    summary: 'Neue Titel für zwei Seiten.',
    briefVersion: 1,
    steps: ['Titel in der Vorlage ersetzen.'],
    pages: [{ url: 'https://garten.example/schuhe', before: 'Schuhe', after: 'Laufschuhe kaufen' }],
  },
  async run(call, { taskId, key = randomUUID(), steps = [], pages = [], url, commit, files, ...rest }) {
    const { kind } = rest
    if ((kind === 'instruction' || kind === 'research') && !steps.length)
      throw wrong('steps', 'required')
    if (kind === 'pull_request' && !url) throw wrong('url', 'required')
    if (kind !== 'instruction' && files) throw wrong('files', 'invalid_value')
    const { packageId, number } = await taskOf(call, taskId)
    const { status, proposalId, content } = await submitResult(
      call.db,
      call.actor,
      call.site.id,
      packageId,
      {
        ...rest,
        body: { steps, pages, ...(url && { url }), ...(commit && { commit }) },
        ...(files && { change: files }),
        key,
      },
    )
    return {
      data: { task: packageId, number, resultId: proposalId, status, content },
      link: taskLink(number),
    }
  },
})
const withdraw = capability({
  id: 'actions.withdraw',
  right: 'write',
  title: { de: 'Ergebnis zurückziehen', en: 'Withdraw a result' },
  text: {
    de: 'Zieht ein eigenes Ergebnis zurück, das noch niemand freigegeben hat.',
    en: 'Takes back an own result that nobody approved yet.',
  },
  input: WithdrawInput,
  output: Withdrawn,
  rest: { method: 'DELETE', path: '/tasks/{taskId}/results/{resultId}' },
  example: { taskId: sample.held, resultId: sample.result },
  async run(call, { taskId, resultId }) {
    const { packageId, number } = await taskOf(call, taskId)
    const proposal = ProposalId.parse(resultId)
    const { status } = await withdrawResult(call.db, call.actor, call.site.id, packageId, proposal)
    return { data: { task: packageId, resultId, status }, link: taskLink(number) }
  },
})

// Opening and changing ------------------------------------------------------------------

async function changed(call: Call, packageId: PackageId) {
  const { item } = await readTask(call.db, call.actor, call.site.id, packageId)
  const { number } = item
  return { data: { task: packageId, number, status: statusOf(item) }, link: taskLink(number) }
}
const create = capability({
  id: 'actions.create',
  own: ['strategist'],
  right: 'write',
  title: { de: 'Aufgabe anlegen', en: 'Create a task' },
  text: {
    de: 'Legt eine Aufgabe an: frei mit goal und rationale, aus einem Vorschlag oder aus einem Fund der Website-Analyse. subject besteht aus 2–20 Kleinbuchstaben a–z, einem Doppelpunkt und 1–200 Zeichen ohne Leerraum, etwa astra:grills-404.',
    en: 'Opens a task: your own with goal and rationale, one from suggestion, or a finding of a website audit. Use a key such as astra:grills-404 for subject.',
  },
  input: CreateInput,
  output: Created,
  rest: { method: 'POST', path: '/tasks' },
  additive: true,
  idempotent: true,
  example: {
    goal: 'Seite „Laufschuhe“ um eine Größentabelle ergänzen',
    rationale: 'Viele Suchanfragen fragen nach der passenden Größe.',
    pages: ['https://garten.example/schuhe'],
    acceptance: ['Die Tabelle steht auf der Seite.'],
  },
  async run(call, { goal, rationale, suggestion, finding, priority = 'normal', measuredAt, ...rest }) {
    const given = Object.entries({ goal, suggestion, finding }).filter(([, value]) => value)
    if (given.length !== 1) throw wrong(given[1]?.[0] ?? 'goal', given[1] ? 'invalid_value' : 'required')
    if (goal && !rationale) throw wrong('rationale', 'required')
    for (const [name, value] of Object.entries({ rationale, measuredAt, ...rest }))
      if (!goal && value !== undefined) throw wrong(name, 'invalid_value')
    const suggested = findingIn(suggestion)
    const wanted: CreateTask =
      goal && rationale
        ? {
            from: 'free',
            task: {
              goal,
              rationale,
              ...rest,
              ...(measuredAt && { measuredAt: Date.parse(measuredAt) }),
            },
            priority,
          }
        : finding
          ? { from: 'finding', finding, priority }
          : suggested
            ? { from: 'finding', finding: suggested, priority }
            : { from: 'suggestion', ref: suggestion ?? '', priority }
    const readers = {
      audit: call.as('audit', 'read'),
      search: call.as('search_console', 'read'),
      rankings: call.as('rankings', 'read'),
    }
    const { status, packageId, previousId } = await createTask(
      ...([call.db, call.actor, call.site.id, wanted, readers] as const),
    )
    const { number } = await taskOf(call, packageId)
    const previous = previousId
      ? { task: previousId, number: (await taskOf(call, previousId)).number }
      : null
    return { data: { task: packageId, number, status, previous }, link: taskLink(number) }
  },
})
const update = capability({
  id: 'actions.update',
  right: 'write',
  title: { de: 'Aufgabe ändern', en: 'Change a task' },
  text: {
    de: 'Ändert Priorität oder Zuständigkeit, blendet die Aufgabe aus oder meldet einen falschen Befund mit Grund.',
    en: 'Changes priority or assignment, defers a task or reports an incorrect finding with a reason.',
  },
  input: ChangeInput,
  output: Changed,
  rest: { method: 'PATCH', path: '/tasks/{taskId}' },
  idempotent: true,
  example: { taskId: sample.task, priority: 'high' },
  async run(call, { taskId, priority, assignee, deferred, wrongFinding }) {
    const { db, actor, site } = call
    if (wrongFinding !== undefined) {
      if (
        !wrongFinding.trim() ||
        priority !== undefined ||
        assignee !== undefined ||
        deferred !== undefined
      )
        throw wrong('wrongFinding', 'invalid_value')
      const { packageId } = await taskOf(call, taskId)
      await removeTask(db, actor, site.id, packageId, {
        code: 'wrong_finding',
        note: wrongFinding,
        key: randomUUID(),
      })
      return changed(call, packageId)
    }
    if (priority === undefined && assignee === undefined && deferred === undefined)
      throw wrong('priority', 'required')
    const { packageId } = await taskOf(call, taskId)
    if (priority !== undefined || assignee !== undefined)
      await updateTask(db, actor, site.id, packageId, {
        ...(priority && { priority }),
        ...(assignee !== undefined && { assignee }),
      })
    if (deferred) await removeTask(db, actor, site.id, packageId, { code: 'not_now', key: randomUUID() })
    if (deferred === false) await restoreTask(db, actor, site.id, packageId)
    return changed(call, packageId)
  },
})
const instruct = capability({
  id: 'actions.instruct',
  right: 'write',
  title: { de: 'Anweisung ergänzen', en: 'Add an instruction' },
  text: {
    de: 'Ergänzt den Auftrag um eine Anweisung für alle, die daran arbeiten. Ein wartendes Ergebnis wird damit überholt.',
    en: 'Adds an instruction to the brief for everybody who works on it. A waiting result becomes outdated.',
  },
  input: InstructInput,
  output: Instructed,
  rest: { method: 'POST', path: '/tasks/{taskId}/instructions' },
  additive: true,
  example: { taskId: sample.task, text: 'Bitte die Anrede „Sie“ verwenden.' },
  async run(call, { taskId, text, key = randomUUID() }) {
    const { packageId, number } = await taskOf(call, taskId)
    const { briefVersion } = await addInstruction(call.db, call.actor, call.site.id, packageId, {
      text,
      key,
    })
    return { data: { task: packageId, number, briefVersion, text }, link: taskLink(number) }
  },
})
const restore = capability({
  id: 'actions.restore',
  right: 'write',
  title: { de: 'Aufgabe zurückholen', en: 'Restore a task' },
  text: {
    de: 'Holt eine entfernte oder ausgeblendete Aufgabe zurück.',
    en: 'Brings a removed or hidden task back.',
  },
  input: TaskOnly,
  output: Changed,
  rest: { method: 'POST', path: '/tasks/{taskId}/restore' },
  idempotent: true,
  example: { taskId: sample.removed },
  async run(call, { taskId }) {
    const { packageId } = await taskOf(call, taskId)
    await restoreTask(call.db, call.actor, call.site.id, packageId)
    return changed(call, packageId)
  },
})
async function forAll(call: Call, names: string[], change: BulkTasks['change']) {
  const { db, actor, site } = call
  const packageIds = await idsOf(call, names)
  const result = await bulkTasks(db, actor, site.id, { packageIds, change })
  return {
    data: {
      changed: result.changed,
      skipped: result.skipped.map(({ packageId, reason }) => ({ task: packageId, reason })),
    },
    link,
  }
}
const bulk = capability({
  id: 'actions.bulk',
  right: 'write',
  title: { de: 'Mehrere Aufgaben ändern', en: 'Change several tasks' },
  text: {
    de: 'Eine Änderung für bis zu 100 Aufgaben: Priorität, zuständige Person oder zurückholen.',
    en: 'One change for up to 100 tasks: priority, responsible person or restore.',
  },
  input: BulkInput,
  output: BulkDone,
  rest: { method: 'POST', path: '/tasks/bulk' },
  idempotent: true,
  example: { taskIds: [sample.task, sample.claimed], priority: 'normal' },
  async run(call, { taskIds, priority, assignee, restore: back }) {
    const changes: BulkTasks['change'][] = [
      ...(priority ? [{ action: 'priority' as const, priority }] : []),
      ...(assignee !== undefined ? [{ action: 'assign' as const, assignee }] : []),
      ...(back ? [{ action: 'restore' as const }] : []),
    ]
    const [change] = changes
    if (!change || changes.length > 1) throw wrong('priority', change ? 'invalid_value' : 'required')
    return forAll(call, taskIds, change)
  },
})
const check = capability({
  id: 'actions.check',
  // Reads no page and buys nothing, it only compares what is stored.
  right: 'write',
  title: { de: 'Aufgabe nachprüfen', en: 'Check a task again' },
  text: {
    de: 'Vergleicht die Aufgabe mit den neuesten gespeicherten Daten. Kostenlos, startet keinen Crawl.',
    en: 'Compares the task with the newest stored data. Free of charge, starts no crawl.',
  },
  input: TaskOnly,
  output: Changed,
  rest: { method: 'POST', path: '/tasks/{taskId}/checks' },
  idempotent: true,
  example: { taskId: sample.task },
  async run(call, { taskId }) {
    const { packageId } = await taskOf(call, taskId)
    await checkTask(call.db, call.actor, call.site.id, packageId)
    return changed(call, packageId)
  },
})
const measure = capability({
  id: 'actions.measure',
  right: 'write',
  title: { de: 'Messung ändern', en: 'Change a measurement' },
  text: {
    de: 'Startet die Wirkungsmessung einer umgesetzten Aufgabe, ändert ihre Seiten oder beendet sie.',
    en: 'Starts measuring the impact of a finished task, changes its pages or ends it.',
  },
  input: MeasureInput,
  output: Changed,
  rest: { method: 'PATCH', path: '/tasks/{taskId}/impact' },
  example: { taskId: sample.live, change: 'pages', pages: ['https://garten.example/schuhe'] },
  async run(call, { taskId, change, pages }) {
    if (change !== 'end' && !pages) throw wrong('pages', 'required')
    const { packageId } = await taskOf(call, taskId)
    await changeTaskImpact(
      call.db,
      call.actor,
      call.site.id,
      packageId,
      change === 'end' ? { action: 'end' } : { action: change, pages: pages ?? [] },
    )
    return changed(call, packageId)
  },
})
// The tool for one is items_delete.
const remove = capability({
  id: 'actions.delete',
  right: 'delete',
  title: { de: 'Aufgabe entfernen', en: 'Remove a task' },
  text: {
    de: 'Entfernt eine Aufgabe mit Grund. Sie bleibt 30 Tage im Papierkorb und wird nicht neu vorgeschlagen.',
    en: 'Removes a task with a reason. It stays in the trash for 30 days and is not suggested again.',
  },
  input: RemoveInput,
  output: Deleted,
  rest: { method: 'DELETE', path: '/tasks/{taskId}' },
  untrusted: ['label'],
  example: { taskId: sample.removable, reason: 'not_relevant' },
  async run(call, { taskId, reason, note: text }) {
    const { packageId } = await taskOf(call, taskId)
    await removeTask(call.db, call.actor, call.site.id, packageId, {
      code: reason,
      ...(text && { note: text }),
      key: randomUUID(),
    })
    return { data: await toTrash(call, 'actions.task', packageId), link }
  },
})
const removeMany = capability({
  id: 'actions.bulk_delete',
  right: 'delete',
  title: { de: 'Mehrere Aufgaben entfernen', en: 'Remove several tasks' },
  text: {
    de: 'Entfernt bis zu 100 Aufgaben mit demselben Grund. Sie bleiben 30 Tage im Papierkorb.',
    en: 'Removes up to 100 tasks with the same reason. They stay in the trash for 30 days.',
  },
  input: BulkRemoveInput,
  output: BulkDone,
  rest: { method: 'POST', path: '/tasks/bulk/delete' },
  idempotent: true,
  example: { taskIds: [sample.spare], reason: 'already_done' },
  run: (call, { taskIds, reason, note: text }) =>
    forAll(call, taskIds, {
      action: 'remove',
      code: reason,
      ...(text && { note: text }),
      key: randomUUID(),
    }),
})

export const working = tool(
  {
    name: 'actions_work',
    title: { de: 'An einer Aufgabe arbeiten', en: 'Work on a task' },
    text: {
      de: 'Der Weg einer Aufgabe von der Annahme bis zur Abgabe. claim nimmt sie an, damit niemand doppelt arbeitet, höchstens 10 zugleich, release gibt sie zurück. Danach arbeiten: note meldet den Stand, question fragt einen Menschen, link und unlink hängen etwas an oder lösen es. news nennt Antworten und neue Anweisungen seit der letzten Meldung. submit gibt das Ergebnis ab, withdraw zieht es zurück. Ein Mensch gibt es in der App frei oder schickt es mit einer Anweisung zurück, dann ist die Aufgabe wieder frei.',
      en: 'The way of a task from claim to result. claim takes it so nobody works on it twice, at most 10 at a time, release gives it back. Then work: note reports, question asks a person, link and unlink attach something or remove it. news holds answers and new instructions since your last report. submit hands in the result, withdraw takes it back. A person approves it in the app or sends it back with an instruction, then the task is free again.',
    },
  },
  { action: { claim, release, note, question, link: attach, unlink: detach, submit, withdraw } },
)
export const changing = {
  tools: [
    tool(
      {
        name: 'actions_save',
        title: { de: 'Aufgaben anlegen und ändern', en: 'Create and change tasks' },
        text: {
          de: 'Legt Aufgaben an, ändert Priorität und Zuständigkeit, ergänzt Anweisungen, holt Entferntes zurück, prüft mit gespeicherten Daten nach und steuert die Wirkungsmessung. Kostenlos. Entfernen: items_delete mit kind actions.task.',
          en: 'Creates tasks, changes priority and assignment, adds instructions, restores removed ones, checks against stored data and controls the impact measurement. Free of charge. To remove one use items_delete with kind actions.task.',
        },
      },
      { action: { create, update, instruct, restore, bulk, check, measure, decide } },
    ),
  ],
  rest: [remove, removeMany],
}
