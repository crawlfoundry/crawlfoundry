import type { Compact } from '../display/compact.ts'
import { h, type Child } from '../display/dom.ts'
import {
  button,
  card,
  notice,
  pathOf,
  plainCard,
  prose,
  refused,
  section,
  toned,
  type Tone,
} from '../display/parts.ts'
import { display, typed, type Answer, type Paint, type View } from '../display/spec.ts'
import { walk, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'

const words = {
  number: ['Aufgabe {number}', 'Task {number}'],
  free: ['Offen', 'Open'],
  working: ['In Arbeit', 'In progress'],
  question: ['Frage wartet auf dich', 'A question waits for you'],
  approval: ['Ergebnis wartet auf Freigabe', 'Result waits for approval'],
  waiting: ['Freigegeben, Nachprüfung steht aus', 'Approved, check still to come'],
  done: ['Erledigt', 'Done'],
  unchanged: ['Nachgeprüft, nichts verändert', 'Checked, nothing changed'],
  worse: ['Nachgeprüft, schlechter als vorher', 'Checked, worse than before'],
  unclear: ['Nachgeprüft, nicht vergleichbar', 'Checked, not comparable'],
  expired: ['Beleg abgelaufen', 'Evidence expired'],
  deferred: ['Für 30 Tage ausgeblendet', 'Hidden for 30 days'],
  removed: ['Entfernt', 'Removed'],
  result: ['Ergebnis', 'Result'],
  instruction: ['Anleitung', 'Instructions'],
  research: ['Recherche', 'Research'],
  artifact: ['Fertiges Dokument', 'Finished document'],
  pull_request: ['Pull Request', 'Pull request'],
  implemented: ['Schon umgesetzt', 'Already live'],
  ready: ['Wartet auf Freigabe', 'Waits for approval'],
  approved: ['Freigegeben', 'Approved'],
  returned: ['Zurückgegeben', 'Returned'],
  superseded: ['Durch eine Anweisung überholt', 'Outdated by an instruction'],
  withdrawn: ['Zurückgezogen', 'Withdrawn'],
  from: ['vom {date}', 'of {date}'],
  approve: ['In Crawl Foundry freigeben', 'Approve in Crawl Foundry'],
  sendBack: ['Zurück mit Anweisung', 'Send back with an instruction'],
  whatElse: ['Was soll anders werden?', 'What should be different?'],
  send: ['Anweisung senden', 'Send the instruction'],
  close: ['Abbrechen', 'Cancel'],
  sent: [
    'Die Anweisung steht im Auftrag. Das Ergebnis gilt als überholt.',
    'The instruction is in the brief. The result is now outdated.',
  ],
  told: [
    'Die Person gab zu Aufgabe {number} eine Anweisung: {text}',
    'The person gave an instruction for task {number}: {text}',
  ],
  before: ['Vorher', 'Before'],
  after: ['Nachher', 'After'],
  changes: ['Was sich ändert', 'What changes'],
  empty: ['Leer', 'Empty'],
  more: [
    '{count, plural, one {# weitere Stelle steht} other {# weitere Stellen stehen}} in Crawl Foundry.',
    '{count, plural, one {# more place is} other {# more places are}} in Crawl Foundry.',
  ],
  acceptance: ['Woran man erkennt, dass es fertig ist', 'How to see that it is done'],
  constraints: ['Was zu beachten ist', 'What to respect'],
  why: ['Warum', 'Why'],
  instructions: ['Anweisungen', 'Instructions'],
  questions: ['Offene Fragen', 'Open questions'],
  answerThere: ['Antworten geht in Crawl Foundry.', 'Answer in Crawl Foundry.'],
  steps: ['Schritte', 'Steps'],
  noResult: ['Es gibt noch kein Ergebnis.', 'There is no result yet.'],
  results: ['Ergebnisse', 'Results'],
  change: ['Weg auf die Website', 'Way to the website'],
  pull: ['Pull Request', 'Pull request'],
  mergedAt: ['Zusammengeführt', 'Merged'],
  liveAt: ['Auf der Website gefunden', 'Found on the website'],
  yourTurn: ['Hier geht es erst mit dir weiter.', 'This only moves on with you.'],
  checksWait: ['GitHub prüft noch.', 'GitHub is still checking.'],
  checksFailed: ['Eine Prüfung bei GitHub ist fehlgeschlagen.', 'A check on GitHub failed.'],
  cacheOld: ['Ein Zwischenspeicher zeigt noch die alte Seite.', 'A cache still shows the old page.'],
  toReport: [
    '{count, plural, one {# geänderte Seite ist} other {# geänderte Seiten sind}} online, aber noch nicht an Suchmaschinen wie Bing gemeldet. Sag im Gespräch, ob das geschehen soll.',
    '{count, plural, one {# changed page is} other {# changed pages are}} live, but not reported to search engines such as Bing yet. Say in the chat whether to do it.',
  ],
  toProve: [
    'Dafür muss die Website zuerst ihre Schlüsseldatei zeigen.',
    'For this the website has to show its key file first.',
  ],
  course: ['Verlauf', 'History'],
  you: ['Diese Verbindung', 'This connection'],
  person: ['Mensch', 'Person'],
  connection: ['Verbundenes Programm', 'Connected program'],
  agent: ['Agent', 'Agent'],
  source: ['Crawl Foundry', 'Crawl Foundry'],
  system: ['Crawl Foundry', 'Crawl Foundry'],
} as const satisfies Words
const catalog = [
  ...(['ghReadyOther', 'ghInProgress', 'ghOnGithub', 'ghMerged'] as const),
  ...(['ghNotLive', 'ghLive', 'ghStopped'] as const),
] as const
type V = View<keyof typeof words | (typeof catalog)[number]>

// The parts of the answers this display reads (contracts agent/actions).
type Status =
  | ('free' | 'working' | 'question' | 'approval' | 'waiting' | 'done' | 'unchanged' | 'worse')
  | ('unclear' | 'expired' | 'deferred' | 'removed' | 'open')
type Result = {
  id: string
  kind: 'instruction' | 'research' | 'artifact' | 'pull_request' | 'implemented'
  state: 'ready' | 'approved' | 'returned' | 'superseded' | 'withdrawn'
  summary: string
  createdAt: string
  approvedAt: string | null
}
type Next = { step: 'report_pages' | 'place_key_file'; addresses: string[] } | null
type Place = { target: string; before: string | null; after: string | null }
type Brief = {
  task: { id: string; number: number; title: string | null; status: Status }
  goal: string | null
  rationale: string | null
  evidence: { label: string; value: string | number | null }[]
  affected: { group: string; items: Place[]; total: number }[]
  acceptance: string[]
  constraints: string[]
  instructions: { text: string; at: string }[]
  questions: { step: number; text: string }[]
  result: Result | null
  next: Next
}
type Change = {
  summary: string
  stage: 'ready' | 'in_progress' | 'on_github' | 'merged' | 'not_live' | 'live' | 'stopped'
  reason: string | null
  waitsForPerson: boolean
  pullRequest: string | null
  mergedAt: string | null
  liveAt: string | null
  next: Next
}
type Step = {
  step: number
  at: string
  by: 'you' | 'person' | 'connection' | 'agent' | 'source' | 'system'
  text: string
}

const statusTone: Partial<Record<Status, Tone>> = {
  question: 'warn',
  approval: 'warn',
  done: 'good',
  unchanged: 'warn',
  worse: 'bad',
}
const list = (texts: string[]) =>
  h(
    'ul',
    { class: 'points' },
    texts.map((text) => h('li', null, text)),
  )
// Text before and after, beside each other where there is room.
function places(view: V, { group, items, total }: Brief['affected'][number]): Child {
  const { t } = view
  const side = (label: 'before' | 'after', text: string | null) =>
    h(
      'div',
      { class: `side ${label}` },
      h('h4', null, t(label)),
      text ? h('p', null, text) : h('p', { class: 'faint' }, t('empty')),
    )
  const written = items.filter(({ before, after }) => before !== null || after !== null)
  const named = items.filter(({ before, after }) => before === null && after === null)
  return h(
    'section',
    { class: 'task-group' },
    h('h3', null, group),
    written.map(({ target, before, after }) =>
      h(
        'div',
        { class: 'task-change' },
        h('p', { class: 'strong' }, pathOf(target)),
        side('before', before),
        side('after', after),
      ),
    ),
    named.length > 0 && list(named.map(({ target }) => pathOf(target))),
    total > items.length && h('p', { class: 'sub' }, t('more', { count: total - items.length })),
  )
}
// The header already says that a result waits, so the state is left out there.
const about = ({ t, f }: V, { kind, state, createdAt, approvedAt }: Result, named = true) =>
  h(
    'p',
    { class: 'sub' },
    [t(kind), t('from', { date: f.day(createdAt) })].join(' '),
    named && [
      ' · ',
      toned(state === 'approved' ? 'good' : state === 'ready' ? 'warn' : 'plain', t(state)),
      approvedAt && ` ${f.day(approvedAt)}`,
    ],
  )

function brief(view: V, answer: Answer<Brief>, go: Go): Paint {
  const { t, f, can, call, open, tell, draw } = view
  const { task, goal, result, ...rest } = answer.data
  const { link, ...unlinked } = answer
  let writing = false
  let text = ''
  let busy = false
  let outcome: Child
  const waits = () => result?.state === 'ready' && !outcome
  async function send() {
    const instruction = text.trim()
    if (!instruction || busy) return
    busy = true
    draw()
    const reply = await call('actions_save', {
      ...{ action: 'instruct', taskId: String(task.number), text: instruction },
    })
    busy = false
    if (reply.refusal) outcome = refused(view, reply.refusal)
    else {
      outcome = notice(t('sent'), 'good')
      writing = false
      tell(t('told', { number: task.number, text: instruction }))
    }
    draw()
  }
  const answerField = () =>
    h(
      'div',
      { class: 'panel' },
      h('label', { for: 'instruction' }, t('whatElse')),
      h(
        'textarea',
        {
          class: 'instruction',
          ...{ id: 'instruction', 'data-key': 'instruction', rows: 3, maxlength: 2000, disabled: busy },
          on: {
            input: ({ target }) => {
              if (target instanceof HTMLTextAreaElement) text = target.value
            },
          },
        },
        text,
      ),
      h(
        'div',
        { class: 'actions' },
        button(t('send'), send, { kind: 'primary', disabled: busy }),
        button(t('close'), () => {
          writing = false
          draw()
        }),
      ),
    )
  return () => {
    const asks = rest.questions.length > 0
    const approves = waits() && !!open && !!link
    return card(
      view,
      {
        title: goal ?? task.title ?? t('number', { number: task.number }),
        about: [
          answer.site?.domain,
          t('number', { number: task.number }),
          !outcome &&
            toned(statusTone[task.status] ?? 'plain', t(task.status === 'open' ? 'free' : task.status)),
        ],
        // The button below opens the same page.
        answer: approves ? unlinked : answer,
        actions: writing
          ? []
          : [
              approves &&
                button(
                  t('approve'),
                  () => {
                    open(link)
                  },
                  { kind: 'primary' },
                ),
              waits() &&
                can('actions_save') &&
                button(t('sendBack'), () => {
                  writing = true
                  draw()
                }),
              result?.state === 'approved' &&
                result.kind === 'pull_request' &&
                can('actions_get') &&
                button(t('change'), () =>
                  go('actions_get', { view: 'change', taskId: String(task.number) }),
                ),
            ],
      },
      afterLive(view, rest.next),
      asks &&
        section(
          t('questions'),
          rest.questions.map(({ text: question }) => h('p', { class: 'strong' }, question)),
          h('p', { class: 'sub' }, t('answerThere')),
        ),
      result
        ? section(
            t('result'),
            about(view, result, result.state !== 'ready'),
            h('p', { class: 'said' }, prose(result.summary)),
          )
        : !asks && notice(t('noResult')),
      rest.affected.length > 0 &&
        section(
          t('changes'),
          rest.affected.map((group) => places(view, group)),
        ),
      rest.acceptance.length > 0 && section(t('acceptance'), list(rest.acceptance)),
      rest.constraints.length > 0 && section(t('constraints'), list(rest.constraints)),
      (rest.rationale !== null || rest.evidence.length > 0) &&
        section(
          t('why'),
          rest.rationale && h('p', null, rest.rationale),
          rest.evidence.length > 0 &&
            h(
              'dl',
              { class: 'named' },
              rest.evidence.map(({ label, value }) => [
                h('dt', null, label),
                h('dd', null, typeof value === 'number' ? f.number(value) : (value ?? '–')),
              ]),
            ),
        ),
      rest.instructions.length > 0 &&
        section(t('instructions'), list(rest.instructions.map((entry) => entry.text))),
      writing && answerField(),
      outcome,
    )
  }
}

// A live change helps sooner when search engines hear of it. Nobody does that unasked.
const afterLive = ({ t }: V, next: Next) =>
  next &&
  notice([
    t('toReport', { count: next.addresses.length }),
    next.step === 'place_key_file' && ' ' + t('toProve'),
  ])
const stages = {
  ready: ['ghReadyOther', 'warn'],
  in_progress: ['ghInProgress', 'plain'],
  on_github: ['ghOnGithub', 'warn'],
  merged: ['ghMerged', 'plain'],
  not_live: ['ghNotLive', 'warn'],
  live: ['ghLive', 'good'],
  stopped: ['ghStopped', 'bad'],
} as const satisfies Record<Change['stage'], readonly [string, Tone]>
const reasons = {
  waiting: 'checksWait',
  checks: 'checksFailed',
  cache: 'cacheOld',
} as const
function change(view: V, answer: Answer<Change>): Paint {
  const { t, f } = view
  const { stage, reason, waitsForPerson, summary, ...found } = answer.data
  const [word, tone] = stages[stage]
  const known = reason !== null && Object.hasOwn(reasons, reason)
  const facts: [string, string | null][] = [
    [t('pull'), found.pullRequest],
    [t('mergedAt'), found.mergedAt && f.moment(found.mergedAt)],
    [t('liveAt'), found.liveAt && f.moment(found.liveAt)],
  ]
  return () =>
    card(
      view,
      { title: t('change'), about: [answer.site?.domain, toned(tone, t(word))], answer },
      waitsForPerson && notice(t('yourTurn'), 'warn'),
      known && h('p', null, t(reasons[reason as keyof typeof reasons])),
      afterLive(view, found.next),
      h('p', { class: 'said' }, prose(summary)),
      h(
        'dl',
        { class: 'named' },
        facts.map(([label, value]) => value && [h('dt', null, label), h('dd', null, value)]),
      ),
    )
}
const results = (view: V, answer: Answer<{ items: Result[] }>): Paint => {
  const { items } = answer.data
  return () =>
    card(
      view,
      { title: view.t('results'), about: answer.site?.domain, answer },
      items.length
        ? h(
            'ul',
            { class: 'entries ruled' },
            items.map((result) =>
              h('li', null, about(view, result), h('p', { class: 'said plain' }, prose(result.summary))),
            ),
          )
        : notice(view.t('noResult')),
    )
}
const events = (view: V, answer: Answer<{ items: Step[] }>): Paint => {
  const { t, f } = view
  return () =>
    card(
      view,
      { title: t('course'), about: answer.site?.domain, answer },
      h(
        'ol',
        { class: 'entries ruled' },
        answer.data.items.map(({ at, by, text }) =>
          h(
            'li',
            null,
            h('p', { class: 'sub' }, `${t(by)} · ${f.moment(at)}`),
            h('p', { class: 'said plain' }, prose(text)),
          ),
        ),
      ),
    )
}

// One task: its result, what changes on which page and what a person can do about it.
export default /* @__PURE__ */ display({
  shows: ['actions_get'],
  calls: ['actions_get', 'actions_save'],
  words,
  catalog,
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      const { data } = answer
      if ('affected' in data) return brief(view, typed(answer), go)
      if ('stage' in data) return change(view, typed(answer))
      if (view.input.view === 'results') return results(view, typed(answer))
      if ('lastStep' in data) return events(view, typed(answer))
      return () => plainCard(view, answer)
    }),
})

export const compact: Compact = (answer, { t }) => {
  const data = typed<Brief | { items: Step[] }>(answer).data
  if ('affected' in data)
    return {
      title: data.task.title ?? t('task'),
      label: t('group'),
      metric: t('count'),
      rows: [
        [t('changes'), data.affected.reduce((sum, group) => sum + group.total, 0)],
        [t('questions'), data.questions.length],
        [t('instructions'), data.instructions.length],
        [t('evidence'), data.evidence.length],
      ],
    }
  return {
    title: t('task'),
    label: t('changes'),
    metric: t('step'),
    rows: (data.items ?? []).map((row) => [row.text, row.step]),
  }
}
