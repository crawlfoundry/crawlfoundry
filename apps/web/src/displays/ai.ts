import type { Compact } from '../display/compact.ts'
import { bars, lines } from '../display/charts.ts'
import { h, type Child } from '../display/dom.ts'
import { measurer, measureWords } from '../display/measure.ts'
import {
  across,
  button,
  card,
  choice,
  figures,
  known,
  movement,
  notice,
  pathOf,
  plainCard,
  prose,
  section,
  spanOf,
  table,
  toned,
  type Column,
} from '../display/parts.ts'
import { display, typed, type Answer, type Input, type Paint, type View } from '../display/spec.ts'
import { taskMaker, taskTool, taskWords } from '../display/task.ts'
import { listing, periodChoice, walk, without, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { providerName } from '../provider-names.ts'

const words = {
  ...taskWords,
  ...measureWords,
  title: ['KI-Sichtbarkeit', 'AI visibility'],
  named: ['Genannt', 'Named'],
  linked: ['Verlinkt', 'Linked'],
  leading: ['Anteil an Nennungen', 'Share of voice'],
  answers: ['Antworten', 'Answers'],
  ofAnswers: ['in {hits} von {count} Antworten', 'in {hits} of {count} answers'],
  origin: ['Wo die Antworten stehen', 'Where people read the answers'],
  app: ['Apps', 'Apps'],
  search: ['Google', 'Google'],
  api: ['Modelle', 'Models'],
  unknownOrigin: ['Unbekannt', 'Unknown'],
  course: ['Verlauf', 'Course'],
  assistants: ['Assistenten', 'Assistants'],
  sources: ['Woher die Antworten kommen', 'Where the answers come from'],
  showQuestions: ['Fragen und Antworten', 'Questions and answers'],
  showVoice: ['Mit Wettbewerbern vergleichen', 'Compare with competitors'],
  matrix: ['Fragen und Assistenten', 'Questions and assistants'],
  which: ['Welche Fragen', 'Which questions'],
  every: ['Alle Fragen', 'All questions'],
  everyTopic: ['Alle Themen', 'All topics'],
  gaps: ['Nur Lücken', 'Only gaps'],
  question: ['Frage', 'Question'],
  topic: ['Thema', 'Topic'],
  noTopic: ['Ohne Thema', 'No topic'],
  questions: ['Fragen', 'Questions'],
  askedOn: ['Antworten vom {date}', 'Answers of {date}'],
  cellPlace: ['Genannt an Stelle {place}', 'Named in place {place}'],
  cellLinked: ['Genannt und verlinkt', 'Named and linked'],
  cellOnlyLinked: ['Nur verlinkt', 'Only linked'],
  cellMissing: ['Nicht genannt', 'Not named'],
  cellNone: ['Nicht gefragt', 'Not asked'],
  legend: ['Zahl: Stelle unter den genannten Namen', 'Number: place among the names'],
  openAnswer: ['Antwort von {assistant} lesen: {state}', 'Read {assistant}’s answer: {state}'],
  gapGoal: [
    'Bei der Frage „{question}“ von KI-Assistenten genannt werden',
    'Be named by AI assistants for the question “{question}”',
  ],
  gapReason: [
    'Am {date} nannte keiner der {count} befragten Assistenten die Marke.',
    'On {date} none of the {count} assistants asked named the brand.',
  ],
  nothing: ['Noch keine Antworten gespeichert.', 'No saved answers yet.'],
  voice: ['Anteil an allen Nennungen', 'Share of all mentions'],
  voiceNone: [
    'Zum Vergleich fehlen Antworten mit Markennamen.',
    'Comparison needs answers naming brands.',
  ],
  moved: ['Gewonnen und verloren', 'Won and lost'],
  between: ['{before} gegen {now}', '{before} against {now}'],
  change: ['Änderung', 'Change'],
  andLinked: ['{said}, verlinkt', '{said}, linked'],
  wonNaming: ['Neu genannt', 'Newly named'],
  lostNaming: ['Nicht mehr genannt', 'No longer named'],
  wonLink: ['Neu verlinkt', 'Newly linked'],
  lostLink: ['Nicht mehr verlinkt', 'No longer linked'],
  rankMoved: ['Stelle {before} auf {now}', 'place {before} to {now}'],
  noMoves: ['Keine Änderung zwischen beiden Tagen.', 'No change between the two days.'],
  topics: ['Themen', 'Topics'],
  answersOf: ['Antworten von {assistant}', 'Answers of {assistant}'],
  answerOf: ['Antwort von {assistant}', 'Answer of {assistant}'],
  answersTitle: ['Antworten von KI-Assistenten', 'Answers of AI assistants'],
  others: ['Auch genannt', 'Also named'],
  pages: ['Verlinkte Seiten', 'Linked pages'],
  followUps: ['Anschlussfragen', 'Follow-up questions'],
  whole: ['Ganze Antwort zeigen', 'Show full answer'],
  less: ['Weniger zeigen', 'Show less'],
  cut: ['Gekürzt. Den Rest findest du in Crawl Foundry.', 'Shortened. See the rest in Crawl Foundry.'],
  brandAt: ['{brand} je Modell', '{brand} by model'],
} as const satisfies Words
// What the preview holds back beside the answers.
const reserve = 'vaItem_longer_answers'
type V = View<keyof typeof words | typeof reserve>

// The parts of the answers this display reads (contracts agent/ai-visibility).
type Tally = {
  answers: number
  mentioned: number
  cited: number
  mentionedPercent: number | null
  citedPercent: number | null
}
type Assistant = { provider: VisibilityProvider | null; model: string }
type Voice = {
  reason: 'module' | 'none' | null
  brands: { domain: string; brand: string | null; own: boolean; sharePercent: number | null }[]
  changePoints: number | null
}
type Origin = 'app' | 'search' | 'api' | 'unknown'
type Summary = {
  questions: number
  origin: Origin | null
  origins: { origin: Origin; answers: number }[]
  total: Tally | null
  change: { mentioned: number; cited: number } | null
  assistants: (Assistant & Tally)[]
  points: (Tally & { day: string })[]
  sources: { domain: string; answers: number; own: boolean }[]
  shareOfVoice: Voice
}
type Cell = { answerId: string; mentioned: boolean; cited: boolean; rank: number | null }
type Question = {
  promptId: string
  question: string
  topic: string | null
  measuredAt: string
  answers: number
  mentioned: number
  assistants: (Assistant & Cell)[]
}
type Results = { day: string | null; items: Question[] }
type Shares = Voice & {
  points: { from: string; brands: { domain: string; sharePercent: number | null }[] }[]
}
type Turn = 'won' | 'lost' | null
type Turns = { won: number; lost: number }
type Changes = {
  day: string | null
  base: string | null
  mentioned: Turns
  cited: Turns
  items: (Assistant & {
    promptId: string
    question: string
    mentioned: Turn
    cited: Turn
    rank: { before: number; now: number } | null
    answerId: string
  })[]
}
type Topics = {
  items: (Tally & { topic: string | null; questions: number; shareOfVoicePercent: number | null })[]
}
type Report = {
  brand: string
  models: (Tally & { model: string; examples: ({ question: string } & Cell)[] })[]
}
type Row = Assistant & {
  id: string
  question: string
  measuredAt: string
  mentioned: boolean | null
  cited: boolean | null
  rank: number | null
  excerpt: string
}
type Detail = Assistant & {
  promptId: string
  question: string
  measuredAt: string
  mentioned: boolean
  cited: boolean
  rank: number | null
  brands: { domain: string; named: boolean }[] | null
  text: string
  textNext: number | null
  citations: string[]
  followUps: string[]
}

const nameOf = ({ provider, model }: Assistant) => (provider ? providerName(provider) : model)
const keyOf = ({ provider, model }: Assistant) => `${provider ?? ''} ${model}`
const tallies = (view: V, tally: Tally, change?: Summary['change']) => {
  const { t, f } = view
  return [
    {
      label: t('named'),
      value: known(view, tally.mentionedPercent, f.percent),
      more: movement(view, change?.mentioned, 'more'),
    },
    {
      label: t('linked'),
      value: known(view, tally.citedPercent, f.percent),
      more: movement(view, change?.cited, 'more'),
    },
    { label: t('answers'), value: f.number(tally.answers) },
  ]
}
const shares = (view: V, label: string, brands: Voice['brands']) =>
  bars(
    label,
    [...brands]
      .sort((a, b) => (b.sharePercent ?? 0) - (a.sharePercent ?? 0))
      .slice(0, 8)
      .map(({ domain, brand, own, sharePercent }) => ({
        name: own ? h('b', null, brand ?? domain) : (brand ?? domain),
        value: sharePercent ?? 0,
        text: known(view, sharePercent, view.f.percent),
        color: own ? 'var(--viz-self)' : 'var(--viz-neutral)',
      })),
  )
// Asks the assistants of the answer again. Those that were only entered by hand cannot be asked.
const measuring = (view: V, asked: Assistant[], questions: () => Input, show: () => unknown) => {
  const providers = [...new Set(asked.flatMap(({ provider }) => provider ?? []))]
  return measurer(view, {
    ...{ show, offered: providers.length > 0 && view.can('ai_preview') },
    // Such as answers_openai, in the words of the app (tests/fast/displays.test.ts).
    named: (item) =>
      item === 'longer_answers'
        ? view.t(reserve)
        : view.t('answersOf', {
            assistant: providerName(item.replace('answers_', '') as VisibilityProvider),
          }),
    price: () =>
      view.call<PurchasePreview>('ai_preview', { action: 'questions', ...questions(), providers }),
  })
}
const originNames = { app: 'app', search: 'search', api: 'api', unknown: 'unknownOrigin' } as const

function summary(view: V, answer: Answer<Summary>, go: Go): Paint {
  const { t, f, can, tool, input } = view
  const { data } = answer
  const { total, points, shareOfVoice } = data
  const question = without(input, 'view')
  const own = shareOfVoice.brands.find((brand) => brand.own)
  const frame = measuring(
    view,
    data.assistants,
    () => ({}),
    () => go(tool, input, 'swap'),
  )
  return () =>
    frame(
      {
        title: t('title'),
        about: spanOf(view, answer),
        answer,
        actions: total
          ? [
              can(tool) &&
                button(t('showQuestions'), () => go(tool, { ...question, view: 'results' }), {
                  kind: 'primary',
                }),
              can(tool) &&
                shareOfVoice.brands.length > 1 &&
                button(t('showVoice'), () => go(tool, { ...question, view: 'share_of_voice' })),
            ]
          : [],
      },
      periodChoice(view, go),
      data.origins.length > 1 &&
        can(tool) &&
        choice(
          t('origin'),
          data.origins
            .filter(({ origin }) => origin !== 'unknown')
            .map(({ origin }) => ({ value: origin, text: t(originNames[origin]) })),
          data.origin ?? undefined,
          (origin) => go(tool, { ...input, origin }, 'swap'),
        ),
      total
        ? [
            figures([
              ...tallies(view, total, data.change),
              ...(own
                ? [
                    {
                      label: t('leading'),
                      value: known(view, own.sharePercent, f.percent),
                      more: movement(view, shareOfVoice.changePoints, 'more'),
                    },
                  ]
                : []),
            ]),
            points.length > 1 &&
              section(
                t('course'),
                lines(view, {
                  label: t('course'),
                  points: points.map(({ day }) => f.date(day)),
                  series: [
                    {
                      name: t('named'),
                      color: 'var(--viz-self)',
                      values: points.map(({ mentionedPercent }) => mentionedPercent),
                    },
                    {
                      name: t('linked'),
                      color: 'var(--viz-domain-2)',
                      values: points.map(({ citedPercent }) => citedPercent),
                    },
                  ],
                  format: f.percent,
                  from: 0,
                }),
              ),
            h(
              'div',
              { class: 'split halves' },
              section(
                t('assistants'),
                bars(
                  t('named'),
                  data.assistants.slice(0, 8).map((row) => ({
                    name: nameOf(row),
                    value: row.mentionedPercent ?? 0,
                    text: known(view, row.mentionedPercent, f.percent),
                    more: t('ofAnswers', { hits: row.mentioned, count: row.answers }),
                  })),
                  100,
                ),
              ),
              data.sources.length > 0 &&
                section(
                  t('sources'),
                  bars(
                    t('sources'),
                    data.sources.slice(0, 6).map(({ domain, answers, own }) => ({
                      name: domain,
                      value: answers,
                      text: f.number(answers),
                      color: own ? 'var(--viz-self)' : 'var(--viz-neutral)',
                    })),
                  ),
                ),
            ),
          ]
        : notice(t('nothing')),
    )
}

// ------------------------------------------------------------ questions against assistants

type State = 'cellLinked' | 'named' | 'cellOnlyLinked' | 'cellMissing' | 'cellNone'
const stateOf = (cell: Pick<Cell, 'mentioned' | 'cited'> | undefined): State =>
  !cell
    ? 'cellNone'
    : cell.mentioned
      ? cell.cited
        ? 'cellLinked'
        : 'named'
      : cell.cited
        ? 'cellOnlyLinked'
        : 'cellMissing'
const looks: Record<State, { class: string; sign: string }> = {
  cellLinked: { class: 'said-1', sign: '✓' },
  named: { class: 'said-2', sign: '✓' },
  cellOnlyLinked: { class: 'said-3', sign: '↗' },
  cellMissing: { class: 'said-4', sign: '×' },
  cellNone: { class: 'said-0', sign: '' },
}
function matrix(view: V, first: Answer<Results>, go: Go): Paint {
  const { t, f, can, tool, input } = view
  const list = listing<Question>(view, first)
  const tasks = taskMaker(view)
  let open: string | undefined
  const { gap: onlyGaps, topic, state, provider } = input
  const frame = measuring(
    view,
    first.data.items.flatMap(({ assistants }) => assistants),
    // A choice by the answers is the rows themselves. Otherwise every watched question.
    () =>
      onlyGaps || state || provider
        ? { promptIds: list.rows.map(({ promptId }) => promptId) }
        : typeof topic === 'string'
          ? { topic }
          : {},
    () => go(tool, without(input, 'cursor', 'day'), 'swap'),
  )
  return () => {
    const { answer, rows, failure, more } = list
    const { day } = typed<Results>(answer).data
    const asked = new Map(
      rows.flatMap(({ assistants }) => assistants.map((entry) => [keyOf(entry), entry] as const)),
    )
    const cellOf = (row: Question, key: string) => row.assistants.find((entry) => keyOf(entry) === key)
    // The model only where one assistant answers with several.
    const several = (name: string) =>
      [...asked.values()].filter((entry) => nameOf(entry) === name).length > 1
    const topics = [...new Set(first.data.items.map(({ topic }) => topic).filter(Boolean))] as string[]
    const cell = (row: Question, key: string, name: string) => {
      const found = cellOf(row, key)
      const state = stateOf(found)
      const look = looks[state]
      const said = found?.rank ? t('cellPlace', { place: found.rank }) : t(state)
      const sign = found?.mentioned && found.rank ? f.number(found.rank) : look.sign
      if (!found || !can('ai_answers'))
        return h(
          'span',
          { class: `cell middle ${look.class}` },
          h('span', { 'aria-hidden': 'true' }, sign),
          h('span', { class: 'sr' }, said),
        )
      const mark = button(sign, () => go('ai_answers', { view: 'answer', answerId: found.answerId }), {
        key: `answer-${found.answerId}`,
        label: t('openAnswer', { assistant: name, state: said }),
      })
      mark.className = `cell middle ${look.class}`
      return mark
    }
    const gap = rows.find(({ promptId }) => promptId === open)
    return frame(
      {
        title: t('matrix'),
        about: [answer.site?.domain, day && t('askedOn', { date: f.date(day) })],
        answer,
        actions: [more()],
      },
      can(tool) &&
        choice(
          t('which'),
          [
            { value: 'every', text: t('every') },
            { value: 'gaps', text: t('gaps') },
          ],
          input.gap ? 'gaps' : 'every',
          (value) =>
            go(
              tool,
              {
                ...without(input, 'gap', 'cursor'),
                view: 'results',
                ...(value === 'gaps' && { gap: true }),
              },
              'swap',
            ),
        ),
      can(tool) &&
        (topics.length > 1 || input.topic !== undefined) &&
        choice(
          t('topic'),
          [
            { value: '', text: t('everyTopic') },
            ...topics.slice(0, 6).map((topic) => ({ value: topic, text: topic })),
          ],
          typeof input.topic === 'string' ? input.topic : '',
          (topic) =>
            go(
              tool,
              { ...without(input, 'topic', 'cursor'), view: 'results', ...(topic && { topic }) },
              'swap',
            ),
        ),
      failure,
      rows.length
        ? [
            h(
              'ul',
              { class: 'key' },
              (['cellLinked', 'named', 'cellOnlyLinked', 'cellMissing', 'cellNone'] as const)
                .filter((state) =>
                  rows.some((row) =>
                    [...asked.keys()].some((key) => stateOf(cellOf(row, key)) === state),
                  ),
                )
                .map((state) =>
                  h(
                    'li',
                    null,
                    h(
                      'i',
                      { class: `cell middle ${looks[state].class}`, 'aria-hidden': 'true' },
                      looks[state].sign,
                    ),
                    t(state),
                  ),
                ),
              h('li', { class: 'faint' }, t('legend')),
            ),
            across(
              t('matrix'),
              table<Question>(
                [
                  {
                    key: 'question',
                    title: t('question'),
                    cell: (row) => [
                      h('div', null, row.question),
                      row.answers > 0 &&
                        row.mentioned === 0 &&
                        can(taskTool) &&
                        button(
                          t('taskCreate'),
                          () => {
                            open = open === row.promptId ? undefined : row.promptId
                            view.draw()
                          },
                          { kind: 'link', key: 'gap-' + row.promptId, pressed: open === row.promptId },
                        ),
                    ],
                  },
                  ...[...asked].map(([key, entry]): Column<Question> => {
                    const name = nameOf(entry)
                    return {
                      key,
                      title: several(name) && name !== entry.model ? `${name} ${entry.model}` : name,
                      middle: true,
                      cell: (row) => cell(row, key, name),
                    }
                  }),
                ],
                rows,
                { label: t('matrix') },
              ),
            ),
            gap &&
              h(
                'div',
                { class: 'panel' },
                h('p', null, h('b', null, t('gapGoal', { question: gap.question }))),
                h(
                  'p',
                  { class: 'sub' },
                  t('gapReason', { date: f.day(gap.measuredAt), count: gap.answers }),
                ),
                tasks.offer(
                  gap.promptId,
                  {
                    goal: t('gapGoal', { question: gap.question }).slice(0, 500),
                    rationale: t('gapReason', { date: f.day(gap.measuredAt), count: gap.answers }),
                    subject: `prompt:${gap.promptId}`,
                  },
                  'primary',
                ),
              ),
          ]
        : notice(t('nothing')),
    )
  }
}

// ------------------------------------------------------------ the other views

const others = [
  'var(--viz-domain-1)',
  'var(--viz-domain-2)',
  'var(--viz-domain-3)',
  'var(--viz-domain-4)',
]
function voice(view: V, answer: Answer<Shares>, go: Go): Paint {
  const { t, f } = view
  const { brands, points } = answer.data
  const own = brands.find((brand) => brand.own)
  const drawn = [...(own ? [own] : []), ...brands.filter((brand) => !brand.own).slice(0, 4)]
  let color = 0
  return () => {
    color = 0
    return card(
      view,
      { title: t('voice'), about: spanOf(view, answer), answer },
      periodChoice(view, go),
      brands.length
        ? [
            shares(view, t('voice'), brands),
            points.length > 1 &&
              section(
                t('course'),
                lines(view, {
                  label: t('voice'),
                  points: points.map(({ from }) => f.date(from)),
                  series: drawn.map(({ domain, brand, own: mine }) => ({
                    name: brand ?? domain,
                    color: mine ? 'var(--viz-self)' : (others[color++] ?? ''),
                    dashed: !mine,
                    values: points.map(
                      ({ brands: list }) =>
                        list.find((entry) => entry.domain === domain)?.sharePercent ?? null,
                    ),
                  })),
                  format: f.percent,
                  from: 0,
                }),
              ),
          ]
        : notice(t('voiceNone')),
    )
  }
}
const turnWords = {
  mentioned: { won: 'wonNaming', lost: 'lostNaming' },
  cited: { won: 'wonLink', lost: 'lostLink' },
} as const
// A question that opens what an assistant said about it.
const opener = ({ t, can }: V, go: Go, answerId: string, question: string, assistant: string) =>
  can('ai_answers')
    ? button(h('b', null, question), () => go('ai_answers', { view: 'answer', answerId }), {
        kind: 'link',
        key: 'answer-' + answerId,
        label: t('openAnswer', { assistant, state: question }),
      })
    : h('b', null, question)
function changes(view: V, first: Answer<Changes>, go: Go): Paint {
  const { t, f } = view
  const { day, base, mentioned, cited } = first.data
  const list = listing<Changes['items'][number]>(view, first)
  const count = (field: 'mentioned' | 'cited', { won, lost }: Turns) => [
    { label: t(turnWords[field].won), value: toned(won ? 'good' : 'plain', f.number(won)) },
    { label: t(turnWords[field].lost), value: toned(lost ? 'bad' : 'plain', f.number(lost)) },
  ]
  return () => {
    const { answer, rows, failure, more } = list
    return card(
      view,
      {
        title: t('moved'),
        about: [
          answer.site?.domain,
          day && base && t('between', { now: f.date(day), before: f.date(base) }),
        ],
        answer,
        actions: [more()],
      },
      figures([...count('mentioned', mentioned), ...count('cited', cited)]),
      failure,
      rows.length
        ? table(
            [
              {
                key: 'question',
                title: t('question'),
                cell: (row) => [
                  opener(view, go, row.answerId, row.question, nameOf(row)),
                  h('span', { class: 'sub' }, nameOf(row)),
                ],
              },
              {
                key: 'turn',
                title: t('change'),
                cell: (row) => [
                  (['mentioned', 'cited'] as const).map((field) => {
                    const turn = row[field]
                    return (
                      turn &&
                      h('div', null, toned(turn === 'won' ? 'good' : 'bad', t(turnWords[field][turn])))
                    )
                  }),
                  row.rank && h('div', { class: 'sub' }, t('rankMoved', row.rank)),
                ],
              },
            ],
            rows,
            { label: t('moved') },
          )
        : notice(t('noMoves')),
    )
  }
}
function topics(view: V, answer: Answer<Topics>, go: Go): Paint {
  const { t, f, can, tool, input } = view
  const { items } = answer.data
  type Topic = Topics['items'][number]
  const share = (key: string, title: string, value: (row: Topic) => number | null): Column<Topic> => ({
    key,
    title,
    number: true,
    cell: (row) => known(view, value(row), f.percent),
  })
  return () =>
    card(
      view,
      { title: t('topics'), about: spanOf(view, answer), answer },
      periodChoice(view, go),
      items.length
        ? table<Topic>(
            [
              {
                key: 'topic',
                title: t('topic'),
                cell: ({ topic }) =>
                  topic !== null && can(tool)
                    ? button(
                        h('b', null, topic),
                        () => go(tool, { ...without(input, 'cursor', 'limit'), view: 'results', topic }),
                        { kind: 'link', key: 'topic-' + topic },
                      )
                    : h('b', null, topic ?? t('noTopic')),
              },
              {
                key: 'questions',
                title: t('questions'),
                number: true,
                from: 'medium',
                cell: ({ questions }) => f.number(questions),
              },
              share('named', t('named'), ({ mentionedPercent }) => mentionedPercent),
              share('linked', t('linked'), ({ citedPercent }) => citedPercent),
              {
                ...share('voice', t('leading'), ({ shareOfVoicePercent }) => shareOfVoicePercent),
                from: 'medium',
              },
            ],
            items,
            { label: t('topics') },
          )
        : notice(t('nothing')),
    )
}
function report(view: V, answer: Answer<Report>, go: Go): Paint {
  const { t, f } = view
  const { brand, models } = answer.data
  return () =>
    card(
      view,
      { title: t('brandAt', { brand }), about: [answer.site?.domain], answer },
      models.length
        ? table<Report['models'][number]>(
            [
              {
                key: 'model',
                title: t('assistants'),
                cell: ({ model, examples }) => [
                  h('b', null, model),
                  examples
                    .slice(0, 2)
                    .map(({ answerId, question }) =>
                      h('div', null, opener(view, go, answerId, question, model)),
                    ),
                ],
              },
              {
                key: 'named',
                title: t('named'),
                number: true,
                cell: ({ mentionedPercent }) => known(view, mentionedPercent, f.percent),
              },
              {
                key: 'linked',
                title: t('linked'),
                number: true,
                cell: ({ citedPercent }) => known(view, citedPercent, f.percent),
              },
            ],
            models,
            { label: t('brandAt', { brand }) },
          )
        : notice(t('nothing')),
    )
}
// What an assistant did with the brand, in one line of words.
function said({ t }: V, answer: Pick<Row, 'mentioned' | 'cited' | 'rank'>): Child {
  if (answer.mentioned === null) return null
  const state = stateOf({ mentioned: answer.mentioned, cited: answer.cited === true })
  const place = answer.rank && t('cellPlace', { place: answer.rank })
  return toned(
    answer.mentioned ? 'good' : answer.cited ? 'warn' : 'bad',
    place ? (answer.cited ? t('andLinked', { said: place }) : place) : t(state),
  )
}
function answers(view: V, first: Answer<{ items: Row[] }>, go: Go): Paint {
  const { t, f } = view
  const list = listing(view, first)
  return () => {
    const { answer, rows, failure, more } = list
    return card(
      view,
      { title: t('answersTitle'), about: spanOf(view, answer), answer, actions: [more()] },
      failure,
      rows.length
        ? h(
            'ul',
            { class: 'entries ruled' },
            rows.map((row) =>
              h(
                'li',
                null,
                opener(view, go, row.id, row.question, nameOf(row)),
                h(
                  'p',
                  { class: 'sub' },
                  [nameOf(row), f.day(row.measuredAt)].join(' · '),
                  ' · ',
                  said(view, row),
                ),
                h('p', null, prose(row.excerpt)),
              ),
            ),
          )
        : notice(t('nothing')),
    )
  }
}
const shortText = 900
function detail(view: V, answer: Answer<Detail>, go: Go): Paint {
  const { t, f, draw } = view
  const { data } = answer
  const long = data.text.length > shortText * 1.3
  let whole = !long
  const named = data.brands?.filter((brand) => brand.named).map(({ domain }) => domain) ?? []
  const pages = [...new Set(data.citations)].slice(0, 12)
  const { promptId, provider } = data
  const frame = measuring(
    view,
    [data],
    () => ({ promptIds: [promptId] }),
    () => go('ai_answers', { view: 'list', promptId, provider }, 'swap'),
  )
  return () =>
    frame(
      {
        title: data.question,
        about: [t('answerOf', { assistant: nameOf(data) }), f.day(data.measuredAt), said(view, data)],
        answer,
      },
      null,
      h(
        'blockquote',
        null,
        prose(whole ? data.text : data.text.slice(0, data.text.lastIndexOf(' ', shortText)) + ' …'),
      ),
      whole && data.textNext !== null && h('p', { class: 'sub' }, t('cut')),
      long &&
        button(
          t(whole ? 'less' : 'whole'),
          () => {
            whole = !whole
            draw()
          },
          { key: 'whole' },
        ),
      named.length > 0 && section(t('others'), h('p', null, named.join(', '))),
      pages.length > 0 &&
        section(
          t('pages'),
          h(
            'ul',
            { class: 'entries' },
            pages.map((url) => {
              const path = pathOf(url)
              const host = path === url ? url : url.slice(0, url.length - path.length)
              return h(
                'li',
                null,
                h('b', null, host.replace(/^https?:\/\/(www\.)?/, '')),
                path === '/' ? null : path,
              )
            }),
          ),
        ),
      data.followUps.length > 0 &&
        section(
          t('followUps'),
          h(
            'ul',
            { class: 'entries' },
            data.followUps.slice(0, 6).map((text) => h('li', null, text)),
          ),
        ),
    )
}

// What AI assistants say about the brand, from the overview down to one answer.
export default /* @__PURE__ */ display({
  shows: ['ai_visibility_get', 'ai_answers'],
  calls: ['ai_visibility_get', 'ai_answers', 'ai_preview', 'purchases_confirm', taskTool],
  words,
  catalog: [reserve],
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      const { data } = answer
      if (view.tool === 'ai_answers') {
        if ('textFrom' in data) return detail(view, typed(answer), go)
        return (view.input.view ?? 'list') === 'list'
          ? answers(view, typed(answer), go)
          : () => plainCard(view, answer)
      }
      if ('origins' in data) return summary(view, typed(answer), go)
      if ('brandQuestions' in data) return voice(view, typed(answer), go)
      if ('compared' in data) return changes(view, typed(answer), go)
      if ('days' in data) return matrix(view, typed(answer), go)
      if ('models' in data) return report(view, typed(answer), go)
      return view.input.view === 'topics'
        ? topics(view, typed(answer), go)
        : () => plainCard(view, answer)
    }),
})

export const compact: Compact = (answer, { t, f }) => {
  const data = typed<Summary | Report | Results | Topics | Detail | { items: Row[] }>(answer).data
  const title = t('ai')
  const metric = t('mentions')
  if ('assistants' in data || 'models' in data) {
    const models = 'models' in data ? data.models : data.assistants
    return {
      title,
      label: t('model'),
      metric,
      percent: true,
      rows: models.map((row) => [row.model, row.mentionedPercent]),
      ...('points' in data && {
        trend: data.points.map((point) => [f.dayMonth(point.day), point.mentionedPercent] as const),
      }),
    }
  }
  if ('question' in data)
    return {
      title,
      label: t('question'),
      metric,
      rows: [[data.question, Number(data.mentioned)]],
    }
  return {
    title,
    label: t('question'),
    metric,
    rows: (data.items ?? []).map((row) => [
      'question' in row ? row.question : (row.topic ?? t('unknown')),
      typeof row.mentioned === 'boolean' ? Number(row.mentioned) : row.mentioned,
    ]),
  }
}
