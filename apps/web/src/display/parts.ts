import type { MissingReason } from '@crawlfoundry/contracts/agent/common'
import type { Figure } from '@crawlfoundry/contracts/agent/sites'
import { h, run, type Child, type Press } from './dom.ts'
import type { Answer, Refusal, View } from './spec.ts'
import type { CommonWord, whyWords } from './words.ts'

// The building blocks of all displays. They follow the app: one frame, small labels in
// words, ratings through the color of a figure and the date of the data once at the end.
export type Tone = 'good' | 'warn' | 'bad' | 'plain'
type Any = View

export const skeleton = (label: string) =>
  h(
    'div',
    { class: 'card', role: 'status', 'aria-label': label },
    h('div', { class: 'bone wide' }),
    h('div', { class: 'bone' }),
    h('div', { class: 'bone tall' }),
  )
export const notice = (text: Child, tone: Tone = 'plain') =>
  h('p', { class: `notice ${tone}`, role: tone === 'bad' ? 'alert' : 'status' }, text)

const refusals: Record<string, CommonWord> = {
  forbidden: 'failedForbidden',
  unauthorized: 'failedForbidden',
  not_found: 'failedMissing',
  // Only a person approves, so no display ever meets it.
  content_conflict: 'failedConflict',
  conflict: 'failedConflict',
  duplicate: 'failedConflict',
  detail_expired: 'failedConflict',
  limit_reached: 'failedLimit',
  spending_limit: 'failedLimit',
  rate_limited: 'failedLater',
  quotes_open: 'failedLater',
  unavailable: 'failedLater',
  service_stopped: 'failedLater',
}
// A refused call inside the frame it belongs to, with the reason and a reference.
export const refused = ({ t }: Any, { code, reference }: Refusal, more?: Child) =>
  notice(
    [
      t(refusals[code] ?? 'failed'),
      more && [' ', more],
      reference && [' ', h('span', { class: 'faint' }, t('reference', { id: reference }))],
    ],
    'bad',
  )

type ButtonOptions = {
  kind?: 'primary' | 'plain' | 'link'
  // Keeps the keyboard on the same button after the display was drawn again.
  key?: string
  disabled?: boolean
  label?: string
  pressed?: boolean
  // Holds the button back until its price was in sight, see review.ts.
  review?: (node: HTMLButtonElement) => void
}
export const button = (text: Child, onPress: Press, options: ButtonOptions = {}) => {
  const { kind = 'plain', key, disabled, label, pressed, review } = options
  const node: HTMLButtonElement = h(
    'button',
    {
      type: 'button',
      class: `btn ${kind}`,
      'data-key': key ?? (typeof text === 'string' ? text : undefined),
      disabled,
      'aria-label': label,
      'aria-pressed': pressed === undefined ? undefined : String(pressed),
      on: {
        click: () => {
          run(onPress)
        },
      },
    },
    text,
  )
  if (!disabled) review?.(node)
  return node
}
// Several ways to look at the same thing, one of them chosen.
export const choice = <T extends string>(
  label: string,
  options: { value: T; text: string }[],
  chosen: T | undefined,
  onChoose: (value: T) => unknown,
) =>
  h(
    'div',
    { class: 'choice', role: 'group', 'aria-label': label },
    options.map(({ value, text }) =>
      button(text, () => onChoose(value), { pressed: value === chosen, key: 'choice-' + value }),
    ),
  )

// Both the footer and individual sections explain the same gaps.
const gap = (reason: MissingReason) => (reason === 'not_configured' ? 'not_connected' : reason)
export const reasonText = ({ t }: View<keyof typeof whyWords>, reason: MissingReason) =>
  t(`why_${gap(reason)}`)
// Short facts beside each other with a dot between them, also when they need a second line.
const dotted = (facts: Child[], kind = 'sub') =>
  h(
    'p',
    { class: `${kind} dotted` },
    facts.map((fact) => (fact ? h('span', null, fact) : null)),
  )
// Date, source and gaps of the data. Once for the whole display.
function foot({ t, f }: Any, { asOf, source, coverage, missing }: Answer) {
  const facts = [
    asOf && t('asOf', { date: f.day(asOf) }),
    source && t(`source_${source}`),
    coverage &&
      coverage.known < coverage.total &&
      t('covered', { known: coverage.known, total: coverage.total }),
  ].filter((fact) => typeof fact === 'string')
  const gaps = [...new Set(missing?.map(({ reason }) => reason))].map((reason) =>
    t(`missing_${gap(reason)}`),
  )
  if (!facts.length && !gaps.length) return null
  return h('footer', null, dotted(facts, 'stand'), gaps.length > 0 && h('p', null, gaps.join(' ')))
}
export const spanOf = ({ f }: Any, { site, period }: Answer) => [site?.domain, period && f.span(period)]

export type CardOptions = {
  title: Child
  // One line below the title, such as the website and the period. Several facts as a list.
  about?: Child
  answer?: Answer
  // The buttons of the whole display. At most two, the more important one first.
  actions?: Child[]
}
export function actionRow(actions: Child[] = []) {
  const buttons = actions.filter(Boolean)
  return buttons.length > 0 && h('div', { class: 'actions' }, buttons)
}
export function card(view: Any, { title, about, answer, actions }: CardOptions, ...body: Child[]) {
  const { open } = view
  const link = answer?.link
  return h(
    'article',
    { class: 'card' },
    h(
      'header',
      null,
      h(
        'div',
        null,
        h('h1', null, title),
        about ? dotted(Array.isArray(about) ? about : [about]) : null,
      ),
      open &&
        link &&
        button(
          view.t('openInApp'),
          () => {
            open(link)
          },
          { kind: 'link', key: 'open' },
        ),
    ),
    body,
    actionRow(actions),
    answer && foot(view, answer),
  )
}
// For answers that are read better as text than drawn.
export const plainCard = (view: Any, answer: Answer) =>
  card(view, { title: answer.site?.domain ?? 'Crawl Foundry', about: view.t('textOnly'), answer })
type Fold = {
  key: string
  title: string
  // What the closed part already tells.
  note: Child
  open: boolean
  // Without it there is nothing to open and the note says why.
  press?: Press
}
// A part that opens below its own title. Several of them stand in a frame of class folds.
export const fold = ({ key, title, note, open, press }: Fold, body?: () => Child) => {
  const line = [h('b', null, title), h('span', { class: 'note' }, note)]
  return h(
    'section',
    { class: 'fold' },
    h(
      'h2',
      null,
      press
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn link',
              'data-key': 'fold-' + key,
              'aria-expanded': String(open),
              on: {
                click: () => {
                  run(press)
                },
              },
            },
            line,
          )
        : h('span', { class: 'btn link still' }, line),
    ),
    open && h('div', { class: 'inside' }, body?.()),
  )
}
export const section = (title: Child, ...body: Child[]) => h('section', null, h('h2', null, title), body)

// An address without its domain, which the display names once.
export const pathOf = (url: string) => {
  try {
    const { pathname, search } = new URL(url)
    return pathname + search
  } catch {
    return url
  }
}
// Written by a machine or a person elsewhere. Marks for bold text become bold, the rest of
// the marks stay readable as they are.
export const prose = (text: string): Child[] =>
  text
    .replace(/^#{1,6} +(.+)$/gm, '**$1**')
    .split(/\*\*([^*\n]+)\*\*/)
    .map((part, index) => (index % 2 ? h('b', null, part) : part))
// Unknown is never 0. A dash for the eye and a word for a screen reader.
export const none = ({ t }: Any) =>
  h(
    'span',
    { class: 'none' },
    h('span', { 'aria-hidden': 'true' }, '–'),
    h('span', { class: 'sr' }, t('unknown')),
  )
export const known = (view: Any, value: number | null | undefined, format: (value: number) => Child) =>
  value === null || value === undefined ? none(view) : format(value)
export const toned = (tone: Tone, ...children: Child[]) => h('span', { class: `tone ${tone}` }, children)

// The change against the period before. better says which direction is good. A better rank is
// a smaller number and still a way up.
export type Better = 'more' | 'less' | 'rank'
export function change(view: Any, value: number, previous: number, better?: Better) {
  return movement(view, value - previous, better)
}
export function movement(view: Any, difference: number | null | undefined, better?: Better) {
  if (!difference) return null
  const good = better === 'more' ? difference > 0 : difference < 0
  const up = better === 'rank' ? good : difference > 0
  const tone = better ? (good ? 'good' : 'bad') : 'plain'
  return toned(tone, up ? '▲ ' : '▼ ', view.f.number(Math.abs(difference)))
}
export function figureText({ f }: Any, { value, unit }: Pick<Figure, 'value' | 'unit'>) {
  if (value === null) return null
  if (unit === 'percent') return f.percent(value)
  if (unit === 'cents') return f.cents(value)
  if (unit === 'seconds') return f.number(value) + ' s'
  return f.compact(value)
}
export const figures = (list: { label: string; value: Child; more?: Child }[]) =>
  h(
    'dl',
    // As many in a row as there are, or two even rows.
    {
      class: 'figures',
      style: { '--n': String(list.length > 6 ? Math.ceil(list.length / 2) : list.length) },
    },
    list.map(({ label, value, more }) =>
      h(
        'div',
        null,
        h('dt', null, label),
        h('dd', null, value, more ? [' ', h('small', null, more)] : null),
      ),
    ),
  )

// How much of something is there, from 0 to 1.
export const meter = (label: Child, value: Child, part: number, more?: Child) =>
  h(
    'div',
    { class: 'gauge' },
    h('div', null, h('span', null, label), h('span', null, value)),
    h('div', { class: 'track' }, h('div', { style: { width: `${Math.min(1, part) * 100}%` } })),
    more && h('small', null, more),
  )

export type Column<T> = {
  key: string
  title: Child
  // Numbers stand on the right.
  number?: true
  // Signs stand in the middle.
  middle?: true
  // Leaves the table when the display gets narrower: wide below 640 px, medium below 480 px.
  from?: 'medium' | 'wide'
  cell: (row: T) => Child
  sort?: { order: 'ascending' | 'descending' | 'none'; press: Press }
}
// Wide tables scroll inside their own frame. newest: they open at their right end.
export function across(label: string, content: Child, newest = false) {
  const frame = h(
    'div',
    { class: 'across', tabindex: '0', role: 'region', 'aria-label': label },
    content,
  )
  if (newest)
    requestAnimationFrame(() => {
      frame.scrollLeft = frame.scrollWidth
    })
  return frame
}
type TableOptions<T> = {
  label: string
  // Several tables below each other share the width of their columns.
  even?: true
  pick?: { head: Child; cell: (row: T) => Child; selected: (row: T) => boolean }
}
export function table<T>(columns: Column<T>[], rows: T[], options: TableOptions<T>) {
  const { label, even, pick } = options
  const kind = ({ number, middle, from }: Column<T>, index: number) =>
    [index === 0 && 'lead', number && 'number', middle && 'middle', from].filter(Boolean).join(' ')
  return h(
    'table',
    { 'aria-label': label, class: even && 'even' },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        pick?.head,
        columns.map((column, index) =>
          h(
            'th',
            { scope: 'col', class: kind(column, index), 'aria-sort': column.sort?.order },
            column.sort
              ? button(
                  [
                    column.title,
                    column.sort.order !== 'none' &&
                      h(
                        'span',
                        { 'aria-hidden': 'true' },
                        column.sort.order === 'descending' ? '↓' : '↑',
                      ),
                  ],
                  column.sort.press,
                  { kind: 'link', key: 'sort-' + column.key },
                )
              : column.title,
          ),
        ),
      ),
    ),
    h(
      'tbody',
      null,
      rows.map((row) =>
        h(
          'tr',
          { class: pick?.selected(row) ? 'chosen' : undefined },
          pick?.cell(row),
          columns.map((column, index) => h('td', { class: kind(column, index) }, column.cell(row))),
        ),
      ),
    ),
  )
}
