import type { Compact } from '../display/compact.ts'
import { bars, lines } from '../display/charts.ts'
import { h, type Child } from '../display/dom.ts'
import {
  across,
  button,
  card,
  change,
  choice,
  figures,
  known,
  meter,
  movement,
  none,
  notice,
  plainCard,
  section,
  table,
  toned,
  type Better,
  type Column,
  type Tone,
} from '../display/parts.ts'
import { rechecker, recheckTools, recheckWords } from '../display/recheck.ts'
import { levelTone, ruleCatalog, ruleName, speaks, type Level } from '../display/rules.ts'
import { display, typed, type Answer, type Paint, type View } from '../display/spec.ts'
import { taskMaker, taskTool, taskWords } from '../display/task.ts'
import { listing, walk, without, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'

const words = {
  ...taskWords,
  ...recheckWords,
  title: ['Technischer Zustand', 'Technical state'],
  number: ['Audit {number}', 'Audit {number}'],
  health: ['Health Score', 'Health score'],
  pages: ['Seiten', 'Pages'],
  errors: ['Fehler', 'Errors'],
  warnings: ['Warnungen', 'Warnings'],
  notices: ['Hinweise', 'Notices'],
  partial: ['Nicht vollständig geprüft', 'Not checked completely'],
  first: ['Zuerst beheben', 'Fix first'],
  clean: ['Dieses Audit hat nichts gefunden.', 'This audit found nothing.'],
  byCategory: ['Befunde je Bereich', 'Findings by area'],
  moved: ['Was den Score bewegt hat', 'What moved the score'],
  onPages: [
    '{count, plural, one {# Seite} other {# Seiten}}',
    '{count, plural, one {# page} other {# pages}}',
  ],
  since: ['seit {date}', 'since {date}'],
  all: ['Alle Befunde', 'All findings'],
  course: ['Verlauf', 'Course'],
  against: ['Mit dem Audit davor vergleichen', 'Compare with the audit before'],
  findings: ['Befunde', 'Findings'],
  finding: ['Befund', 'Finding'],
  changed: ['Änderung', 'Change'],
  which: ['Welche Befunde', 'Which findings'],
  every: ['Alle', 'All'],
  noFindings: ['Dazu gibt es keine Befunde.', 'There are no findings for this.'],
  fix: ['So beheben', 'How to fix it'],
  why: ['Warum es zählt', 'Why it matters'],
  affected: ['Betroffene Seiten', 'Affected pages'],
  accepted: ['angenommen', 'accepted'],
  asked: ['Ruft {url} auf', 'Asks for {url}'],
  standsOn: ['Steht auf {path}', 'Stands on {path}'],
  goal: ['„{name}“ auf {count, number} Seiten beheben', 'Fix “{name}” on {count, number} pages'],
  reason: [
    'Das Audit vom {date} meldet diesen Befund auf {count, number} Seiten.',
    'The audit of {date} reports this finding on {count, number} pages.',
  ],
  again: ['Betroffene Seiten nachprüfen', 'Check the affected pages again'],
  oneRun: ['Für einen Verlauf braucht es zwei Audits.', 'A course needs two audits.'],
  counts: ['Befunde je Audit', 'Findings per audit'],
  runs: ['Audits', 'Audits'],
  date: ['Datum', 'Date'],
  noRuns: ['Es gibt noch kein Audit.', 'There is no audit yet.'],
  running: ['Audit läuft', 'Audit is running'],
  finished: ['Audit fertig', 'Audit finished'],
  ended: ['Audit nicht fertig geworden', 'Audit did not finish'],
  checked: ['Seiten geprüft', 'Pages checked'],
  ofLimit: ['{done, number} von höchstens {limit, number}', '{done, number} of at most {limit, number}'],
  waiting: ['Warten noch', 'Still waiting'],
  speed: ['Seiten je Minute', 'Pages per minute'],
  failedPages: ['Nicht erreicht', 'Not reached'],
  refresh: ['Aktualisieren', 'Refresh'],
  compared: ['Zwei Audits im Vergleich', 'Two audits compared'],
  between: ['{before} gegen {after}', '{before} against {after}'],
  value: ['Kennzahl', 'Figure'],
  values: ['Kennzahlen', 'Figures'],
  fixed: ['Behoben', 'Fixed'],
  new: ['Neu', 'New'],
  same: ['Unverändert', 'Unchanged'],
  whatFindings: ['Behobene und neue Befunde', 'Fixed and new findings'],
  whatPages: ['Geänderte Seiten', 'Changed pages'],
  nothingChanged: [
    'Zwischen beiden Audits hat sich nichts geändert.',
    'Nothing changed between the audits.',
  ],
  clicks: ['Klicks', 'Clicks'],
  page: ['Seite', 'Page'],
  meWithErrors: ['Seiten mit Fehlern', 'Pages with errors'],
  meWithFindings: ['Seiten mit Befunden', 'Pages with findings'],
  meIndexable: ['Indexierbare Seiten', 'Indexable pages'],
  meHttpErrors: ['Fehlerhafte Antworten', 'Broken responses'],
  meLinks: ['Interne Links', 'Internal links'],
  meBroken: ['Fehlerhafte Links', 'Broken links'],
  meWeak: ['Schwach verlinkte Seiten', 'Weakly linked pages'],
  meOrphans: ['Verwaiste Seiten', 'Orphaned pages'],
  meDepth: ['Mittlere Klicktiefe', 'Median click depth'],
  meStructure: ['Verlinkung, 0 bis 100', 'Linking, 0 to 100'],
  meMarkup: ['Seiten mit strukturierten Daten', 'Pages with structured data'],
} as const satisfies Words
const catalog = [
  ...ruleCatalog,
  ...(['auCat_reach', 'auCat_index', 'auCat_meta', 'auCat_content'] as const),
  ...(['auCat_links', 'auCat_images', 'auCat_structured', 'auCat_security'] as const),
] as const
type Word = keyof typeof words | (typeof catalog)[number]
type V = View<Word>

// The parts of the answers this display reads (contracts agent/audit-api).
type Category =
  ('reach' | 'index' | 'meta' | 'content') | ('links' | 'images' | 'structured' | 'security')
type Run = { id: string; number: number | null; at: string; pages: number; complete: boolean }
type Finding = {
  rule: string
  title: string
  severity: Level
  category: Category
  pages: number
  change: number | null
  since: string | null
  fix?: string
  excepted?: number | null
}
type Counts = { errors: number; warnings: number; notices: number }
type Summary = {
  run: Run
  before: Run | null
  score: { value: number | null; level: 'good' | 'fair' | 'weak' | null; before: number | null }
  findings: Counts
  categories: { category: Category; rules: number; findings: number }[]
  worse: Finding[]
  better: Finding[]
  fixFirst: Finding[]
}
type Metric = keyof typeof metrics
type Trends = {
  points: { id: string; at: string; values: { [K in Metric]?: number | null } }[]
}
type RunRow = Run & Counts & { score: number | null }
type Progress = {
  runId: string
  state: string
  auditId: string | null
  pageLimit: number | null
  checked: number | null
  queued: number | null
  failed: number | null
  pagesPerMinute: number | null
}
type Affected = {
  id: string
  path: string
  from: string | null
  requested: string | null
  excerpt: string | null
  excepted: boolean
}
type RulePages = {
  run: Run
  rule: { rule: string; title: string; severity: Level; what: string; why: string; fix: string }
  items: Affected[]
}
type Compared = { before: Run; after: Run }
type Metrics = Compared & {
  metrics: { metric: Metric; before: number | null; after: number | null }[]
  common: { pages: number } | null
}
type RuleChange = { rule: string; new: number; fixed: number; unchanged: number }
type ChangedPage = {
  id: string
  path: string
  new: string[]
  fixed: string[]
  clicks: number | null
  clicksBefore: number | null
}

const metrics = {
  health: { word: 'health', better: 'more' },
  pages: { word: 'pages' },
  errors: { word: 'errors', better: 'less' },
  warnings: { word: 'warnings', better: 'less' },
  notices: { word: 'notices', better: 'less' },
  pages_with_errors: { word: 'meWithErrors', better: 'less' },
  pages_with_findings: { word: 'meWithFindings', better: 'less' },
  indexable: { word: 'meIndexable', better: 'more' },
  http_errors: { word: 'meHttpErrors', better: 'less' },
  links: { word: 'meLinks' },
  broken_links: { word: 'meBroken', better: 'less' },
  weak_pages: { word: 'meWeak', better: 'less' },
  orphans: { word: 'meOrphans', better: 'less' },
  depth_median: { word: 'meDepth', better: 'less' },
  structure: { word: 'meStructure', better: 'more' },
  markup_pages: { word: 'meMarkup', better: 'more' },
} as const satisfies Record<string, { word: Word; better?: Better }>

const audit = 'audit_overview'
// The rules are few enough to read them all at once.
const every = { limit: 100 }
const scoreTone = (score: number): Tone => (score >= 90 ? 'good' : score >= 70 ? 'warn' : 'bad')
const runName = ({ t, f }: V, { number, at }: Run) =>
  number === null ? f.day(at) : t('number', { number })
const about = (view: V, { site }: Answer, run: Run) => [
  site?.domain,
  runName(view, run),
  !run.complete && view.t('partial'),
]
// A finding with the button that leads to its pages.
const named = (
  view: V,
  go: Go,
  { rule, title, severity }: Pick<Finding, 'rule' | 'title' | 'severity'>,
  run: Run,
) => {
  const name = toned(levelTone(severity), h('b', null, ruleName(view, rule, title)))
  return view.can('audit_findings')
    ? button(
        name,
        () => go('audit_findings', { view: 'rule', rule, auditId: run.id, language: view.locale }),
        { kind: 'link', key: 'rule-' + rule },
      )
    : name
}
function taskOf(view: V, finding: Finding, run: Run, fix?: string) {
  const { t, f } = view
  const { rule, pages: count } = finding
  const reason = t('reason', { date: f.day(run.at), count })
  return {
    goal: t('goal', { name: ruleName(view, rule, finding.title), count }),
    rationale: [reason, fix].filter(Boolean).join(' '),
    subject: 'audit:' + rule,
  }
}
// Few findings with what somebody can do about each of them.
function findingList(view: V, go: Go, run: Run, list: Finding[]) {
  const { t, f } = view
  const tasks = taskMaker(view)
  return () =>
    h(
      'ul',
      { class: 'entries ruled' },
      list.map((finding) =>
        h(
          'li',
          null,
          named(view, go, finding, run),
          h(
            'p',
            { class: 'sub' },
            t('onPages', { count: finding.pages }),
            ' ',
            movement(view, finding.change, 'less'),
            finding.since && ' · ' + t('since', { date: f.day(finding.since) }),
          ),
          finding.fix && speaks(view) && h('p', { class: 'plain' }, finding.fix),
          tasks.offer(
            finding.rule,
            taskOf(view, finding, run, speaks(view) ? finding.fix : undefined),
            'link',
          ),
        ),
      ),
    )
}

function summary(view: V, answer: Answer<Summary>, go: Go): Paint {
  const { t, f, can } = view
  const { run, before, score, findings, categories, worse, better, fixFirst } = answer.data
  const first = findingList(view, go, run, fixFirst)
  const language = view.locale
  const moved = [...worse, ...better]
  const count = (value: number, tone: Tone) => toned(value ? tone : 'good', f.number(value))
  return () =>
    card(
      view,
      {
        title: t('title'),
        about: about(view, answer, run),
        answer,
        actions: [
          can('audit_findings') &&
            fixFirst.length > 0 &&
            button(t('all'), () => go('audit_findings', { view: 'list', auditId: run.id, language }), {
              kind: 'primary',
            }),
          before &&
            can(audit) &&
            button(t('course'), () =>
              go(audit, { view: 'trends', metrics: ['health', 'errors', 'warnings'] }),
            ),
        ],
      },
      figures([
        {
          label: t('health'),
          value: known(view, score.value, (value) => toned(scoreTone(value), f.number(value))),
          more:
            score.value !== null &&
            score.before !== null &&
            change(view, score.value, score.before, 'more'),
        },
        { label: t('pages'), value: f.number(run.pages) },
        { label: t('errors'), value: count(findings.errors, 'bad') },
        { label: t('warnings'), value: count(findings.warnings, 'warn') },
      ]),
      fixFirst.length ? section(t('first'), first()) : notice(t('clean'), 'good'),
      categories.length + moved.length > 0 &&
        h(
          'div',
          { class: 'split halves' },
          categories.length > 0 &&
            section(
              t('byCategory'),
              bars(
                t('byCategory'),
                [...categories]
                  .sort((a, b) => b.findings - a.findings)
                  .map(({ category, findings: value }) => ({
                    name: t(`auCat_${category}`),
                    value,
                    text: f.number(value),
                  })),
              ),
            ),
          moved.length > 0 &&
            section(
              t('moved'),
              h(
                'ul',
                { class: 'sums' },
                moved.map((finding) =>
                  h(
                    'li',
                    null,
                    named(view, go, finding, run),
                    h(
                      'span',
                      null,
                      t('onPages', { count: finding.pages }),
                      ' ',
                      movement(view, finding.change, 'less'),
                    ),
                  ),
                ),
              ),
              before &&
                can(audit) &&
                button(
                  t('against'),
                  () =>
                    go(audit, {
                      ...{ view: 'compare_findings', before: before.id, after: run.id, ...every },
                    }),
                  { kind: 'link', key: 'against' },
                ),
            ),
        ),
    )
}

function trends(view: V, answer: Answer<Trends>): Paint {
  const { t, f } = view
  const { points } = answer.data
  const chart = (label: Word, chosen: [Metric, string][], to?: number) => {
    const series = chosen
      .map(([metric, color]) => ({
        name: t(metrics[metric].word),
        color,
        values: points.map(({ values }) => values[metric] ?? null),
      }))
      .filter(({ values }) => values.some((value) => value !== null))
    return (
      series.length > 0 &&
      section(
        t(label),
        lines(view, {
          ...{ label: t(label), points: points.map(({ at }) => f.day(at)), series, from: 0 },
          format: f.number,
          ...(to !== undefined && { to }),
        }),
      )
    )
  }
  return () =>
    card(
      view,
      { title: t('course'), about: answer.site?.domain, answer },
      points.length > 1
        ? [
            chart('health', [['health', 'var(--viz-self)']], 100),
            chart('counts', [
              ['errors', 'var(--viz-bad)'],
              ['warnings', 'var(--viz-warn)'],
            ]),
          ]
        : notice(t('oneRun')),
    )
}

function runs(view: V, first: Answer<{ items: RunRow[] }>, go: Go): Paint {
  const { t, f, can, locale } = view
  const list = listing(view, first)
  const count = (key: 'errors' | 'warnings', tone: Tone): Column<RunRow> => ({
    key,
    title: t(key),
    number: true,
    cell: (row) => toned(row[key] ? tone : 'good', f.number(row[key])),
  })
  return () => {
    const { answer, rows, failure, more } = list
    return card(
      view,
      { title: t('runs'), about: answer.site?.domain, answer, actions: [more()] },
      failure,
      rows.length
        ? table<RunRow>(
            [
              {
                key: 'date',
                title: t('date'),
                cell: (row) =>
                  can(audit)
                    ? button(
                        f.day(row.at),
                        () => go(audit, { view: 'summary', auditId: row.id, language: locale }),
                        { kind: 'link', key: 'run-' + row.id },
                      )
                    : f.day(row.at),
              },
              {
                key: 'score',
                title: t('health'),
                number: true,
                cell: ({ score }) =>
                  known(view, score, (value) => toned(scoreTone(value), f.number(value))),
              },
              {
                key: 'pages',
                title: t('pages'),
                number: true,
                from: 'medium',
                cell: ({ pages }) => f.number(pages),
              },
              count('errors', 'bad'),
              count('warnings', 'warn'),
            ],
            rows,
            { label: t('runs') },
          )
        : notice(t('noRuns')),
    )
  }
}

function progress(view: V, answer: Answer<Progress>, go: Go): Paint {
  const { t, f, can, tool, input, locale } = view
  const { state, auditId, checked, pageLimit, queued, failed, pagesPerMinute } = answer.data
  const done = state === 'completed'
  const ended = done || ['cancelled', 'blocked', 'unresolved', 'failed'].includes(state)
  return () =>
    card(
      view,
      {
        title: t(done ? 'finished' : ended ? 'ended' : 'running'),
        about: answer.site?.domain,
        answer,
        actions: [
          can(tool) &&
            (auditId
              ? button(
                  t('recheckShow'),
                  () => go(tool, { view: 'summary', auditId, language: locale }, 'swap'),
                  { kind: 'primary' },
                )
              : !ended && button(t('refresh'), () => go(tool, input, 'swap'))),
        ],
      },
      checked !== null &&
        pageLimit !== null &&
        meter(
          t('checked'),
          f.number(checked),
          done ? 1 : checked / Math.max(1, pageLimit),
          t('ofLimit', { done: checked, limit: pageLimit }),
        ),
      !ended &&
        figures([
          { label: t('waiting'), value: known(view, queued, f.number) },
          { label: t('speed'), value: known(view, pagesPerMinute, f.number) },
          { label: t('failedPages'), value: known(view, failed, f.number) },
        ]),
    )
}

function findings(view: V, first: Answer<{ run: Run; items: Finding[] }>, go: Go): Paint {
  const { t, f, can, tool, input, locale } = view
  const list = listing<Finding>(view, first)
  const { run } = first.data
  const levels = { every: 'every', error: 'errors', warning: 'warnings', notice: 'notices' } as const
  const chosen = Object.hasOwn(levels, String(input.severity))
    ? (input.severity as keyof typeof levels)
    : 'every'
  return () => {
    const { answer, rows, failure, more } = list
    return card(
      view,
      { title: t('findings'), about: about(view, answer, run), answer, actions: [more()] },
      can(tool) &&
        choice(
          t('which'),
          (['every', 'error', 'warning', 'notice'] as const).map((value) => ({
            value,
            text: t(levels[value]),
          })),
          chosen,
          (severity) =>
            go(
              tool,
              {
                ...without(input, 'severity', 'cursor'),
                ...{ view: 'list', language: locale },
                ...(severity !== 'every' && { severity }),
              },
              'swap',
            ),
        ),
      failure,
      rows.length
        ? table<Finding>(
            [
              {
                key: 'finding',
                title: t('finding'),
                cell: (row) => [
                  named(view, go, row, run),
                  h('div', { class: 'sub' }, t(`auCat_${row.category}`)),
                ],
              },
              { key: 'pages', title: t('pages'), number: true, cell: ({ pages }) => f.number(pages) },
              {
                key: 'change',
                title: t('changed'),
                number: true,
                cell: (row) =>
                  row.change === null ? none(view) : (movement(view, row.change, 'less') ?? '0'),
              },
            ],
            rows,
            { label: t('findings') },
          )
        : notice(t('noFindings'), 'good'),
    )
  }
}

function rulePages(view: V, first: Answer<RulePages>, go: Go): Paint {
  const { t, input, locale } = view
  const { run, rule } = first.data
  const list = listing<Affected>(view, first)
  const tasks = taskMaker(view)
  const again = rechecker(view, (auditId) =>
    go(view.tool, { view: 'rule', rule: rule.rule, auditId, language: locale }),
  )
  const count = first.page?.total ?? first.data.items.length
  const urls = first.data.items
    .slice(0, 50)
    .flatMap(({ path }) => (first.site ? [`https://${first.site.domain}${path}`] : []))
  const task = {
    ...taskOf(
      view,
      { ...rule, pages: count, category: 'reach', change: null, since: null },
      run,
      rule.fix,
    ),
    ...(urls.length && { pages: urls }),
  }
  return () => {
    const { answer, rows, failure, more } = list
    return card(
      view,
      {
        title: ruleName(view, rule.rule, rule.title),
        about: [...about(view, answer, run), t('onPages', { count })],
        answer,
        actions: [
          tasks.offer(rule.rule, task, 'primary'),
          again.offer(t('again'), { rule: rule.rule, auditId: run.id }),
        ],
      },
      again.state(),
      (input.language ?? 'en') === locale && [
        h('p', null, rule.what),
        h(
          'dl',
          { class: 'named' },
          h('dt', null, t('fix')),
          h('dd', null, rule.fix),
          h('dt', null, t('why')),
          h('dd', null, rule.why),
        ),
      ],
      failure,
      rows.length
        ? section(
            t('affected'),
            h(
              'ul',
              { class: 'entries' },
              rows.map(({ path, from, requested, excerpt, excepted }) => {
                const facts = [
                  requested && t('asked', { url: requested }),
                  from && from !== path && t('standsOn', { path: from }),
                  excerpt && `„${excerpt}“`,
                  excepted && t('accepted'),
                ].filter(Boolean)
                return h(
                  'li',
                  null,
                  h('span', { class: 'strong' }, path),
                  facts.length > 0 && h('p', { class: 'sub' }, facts.join(' · ')),
                )
              }),
            ),
            more(),
          )
        : notice(t('noFindings'), 'good'),
    )
  }
}

// ------------------------------------------------------------ two audits

function comparison(
  view: V,
  answer: Answer<Compared>,
  go: Go,
  body: () => Child,
  more?: () => Child,
): Paint {
  const { t, f, can, tool, input } = view
  const { before, after } = answer.data
  const views = {
    compare: 'values',
    compare_findings: 'findings',
    compare_pages: 'whatPages',
  } as const
  const chosen = Object.hasOwn(views, String(input.view))
    ? (input.view as keyof typeof views)
    : 'compare'
  return () =>
    card(
      view,
      {
        title: t('compared'),
        about: [answer.site?.domain, t('between', { before: f.day(before.at), after: f.day(after.at) })],
        answer,
        actions: [more?.()],
      },
      can(tool) &&
        choice(
          t('compared'),
          (['compare', 'compare_findings', 'compare_pages'] as const).map((value) => ({
            value,
            text: t(views[value]),
          })),
          chosen,
          (next) =>
            go(
              tool,
              {
                view: next,
                before: before.id,
                after: after.id,
                ...(next === 'compare_findings' && every),
              },
              'swap',
            ),
        ),
      body(),
    )
}
function comparedMetrics(view: V, answer: Answer<Metrics>, go: Go): Paint {
  const { t, f } = view
  type Row = Metrics['metrics'][number]
  const value = (key: 'before' | 'after', run: Run): Column<Row> => ({
    key,
    title: f.dayMonth(run.at),
    number: true,
    cell: (row) => known(view, row[key], f.number),
  })
  const { before, after, metrics: rows } = answer.data
  return comparison(view, answer, go, () =>
    table<Row>(
      [
        { key: 'value', title: t('value'), cell: ({ metric }) => h('b', null, t(metrics[metric].word)) },
        value('before', before),
        value('after', after),
        {
          key: 'change',
          title: t('changed'),
          number: true,
          cell: ({ metric, before: from, after: to }) => {
            if (from === null || to === null) return none(view)
            const entry: { word: Word; better?: Better } = metrics[metric]
            return change(view, to, from, entry.better) ?? '0'
          },
        },
      ],
      rows.filter(({ metric, before: from, after: to }) => metric in metrics && (from ?? to) !== null),
      { label: t('compared') },
    ),
  )
}
function comparedRules(view: V, first: Answer<Compared & { items: RuleChange[] }>, go: Go): Paint {
  const { t, f } = view
  const list = listing<RuleChange>(view, first)
  const sum = (key: 'fixed' | 'new') => list.rows.reduce((total, row) => total + row[key], 0)
  const cell = (key: 'fixed' | 'new', tone: Tone): Column<RuleChange> => ({
    key,
    title: t(key),
    number: true,
    cell: (row) => (row[key] ? toned(tone, f.number(row[key])) : h('span', { class: 'faint' }, '0')),
  })
  const changed = () =>
    list.rows.filter((row) => row.fixed + row.new > 0).sort((a, b) => b.new - a.new || b.fixed - a.fixed)
  const body = () => {
    const rows = changed()
    if (!rows.length) return notice(t('nothingChanged'))
    return [
      list.failure,
      // A sum only of all of them.
      !list.answer.page?.next &&
        figures([
          { label: t('fixed'), value: toned('good', f.number(sum('fixed'))) },
          { label: t('new'), value: toned(sum('new') ? 'bad' : 'plain', f.number(sum('new'))) },
        ]),
      table<RuleChange>(
        [
          {
            key: 'finding',
            title: t('finding'),
            cell: ({ rule }) => h('b', null, ruleName(view, rule)),
          },
          cell('fixed', 'good'),
          cell('new', 'bad'),
          {
            key: 'same',
            title: t('same'),
            number: true,
            from: 'medium',
            cell: ({ unchanged }) => f.number(unchanged),
          },
        ],
        rows,
        { label: t('whatFindings') },
      ),
    ]
  }
  return comparison(view, first, go, body, list.more)
}
function comparedPages(view: V, first: Answer<Compared & { items: ChangedPage[] }>, go: Go): Paint {
  const { t, f } = view
  const list = listing<ChangedPage>(view, first)
  const rules = (tone: Tone, names: string[]) =>
    names.map((rule) => h('div', null, toned(tone, ruleName(view, rule))))
  return comparison(
    view,
    first,
    go,
    () => [
      list.failure,
      list.rows.length
        ? across(
            t('whatPages'),
            table<ChangedPage>(
              [
                { key: 'page', title: t('page'), cell: ({ path }) => h('b', null, path) },
                {
                  key: 'changed',
                  title: t('changed'),
                  cell: (row) => [
                    row.new.length > 0 && [h('div', { class: 'sub' }, t('new')), rules('bad', row.new)],
                    row.fixed.length > 0 && [
                      h('div', { class: 'sub' }, t('fixed')),
                      rules('good', row.fixed),
                    ],
                  ],
                },
                {
                  key: 'clicks',
                  title: t('clicks'),
                  number: true,
                  from: 'medium',
                  cell: ({ clicks, clicksBefore }) => [
                    known(view, clicks, f.number),
                    ' ',
                    clicks !== null &&
                      clicksBefore !== null &&
                      change(view, clicks, clicksBefore, 'more'),
                  ],
                },
              ],
              list.rows,
              { label: t('whatPages') },
            ),
          )
        : notice(t('nothingChanged')),
    ],
    list.more,
  )
}

// The technical state of a website: score, what to fix first, one finding and two audits.
export default /* @__PURE__ */ display({
  shows: [audit, 'audit_findings'],
  calls: ['audit_findings', taskTool, ...recheckTools],
  words,
  catalog,
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      const { data } = answer
      const { tool, input } = view
      if (tool === audit) {
        if ('fixFirst' in data) return summary(view, typed(answer), go)
        if ('points' in data && 'metrics' in data) return trends(view, typed(answer))
        if ('runId' in data) return progress(view, typed(answer), go)
        if (input.view === 'runs') return runs(view, typed(answer), go)
        if (input.view === 'compare') return comparedMetrics(view, typed(answer), go)
        if (input.view === 'compare_findings') return comparedRules(view, typed(answer), go)
        if (input.view === 'compare_pages') return comparedPages(view, typed(answer), go)
      } else if (tool === 'audit_findings') {
        if ('rule' in data) return rulePages(view, typed(answer), go)
        if ('run' in data) return findings(view, typed(answer), go)
      }
      return () => plainCard(view, answer)
    }),
})

export const compact: Compact = (answer, { t, f }) => {
  const data = typed<Summary | Trends | { items: (Finding | RunRow)[] }>(answer).data
  const title = t('audit')
  if ('findings' in data)
    return {
      title,
      label: t('finding'),
      metric: t('count'),
      rows: (['errors', 'warnings', 'notices'] as const).map((key) => [t(key), data.findings[key]]),
    }
  if ('points' in data) {
    const trend = data.points.map((p) => [f.day(p.at), p.values.errors] as const)
    return { title, label: t('day'), metric: t('errors'), trend, rows: trend.slice(-5).reverse() }
  }
  return {
    title,
    label: t('finding'),
    metric: t('pages'),
    rows: (data.items ?? []).map((row) => ['title' in row ? row.title : f.day(row.at), row.pages]),
  }
}
