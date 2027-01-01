import './repository.css'
import { useRef, useState, type ReactNode } from 'react'
import { agentLimits } from '@crawlfoundry/contracts/agents'
import type { ContentGate } from '@crawlfoundry/contracts/agent/content'
import { Button, Icon, Notice, Segments } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { pagePath } from './export-values.ts'
import type { Label, Translate } from './messages.ts'
import { overflows, Paged, Shared, steps, tight, useFit } from './paged.tsx'

// The comparison with the confirmed knowledge in front of every approval, with GitHub
// (repository-change.tsx) and without (task-dialogs.tsx).

// Stands once at the end of a view and shows itself only while a text above is cut. Each
// click shows the next lines, after the last ones it starts again.
function ReadOn() {
  const { t } = usePage()
  const ref = useRef<HTMLParagraphElement>(null)
  function next() {
    const texts = [...(ref.current?.parentElement?.querySelectorAll('.gh-text') ?? [])]
    const open = texts.filter((node) => node.scrollTop + node.clientHeight < node.scrollHeight - 1)
    for (const node of open.length ? open : texts)
      node.scrollTop = open.length ? node.scrollTop + node.clientHeight : 0
  }
  return (
    <p ref={ref} className="sub gh-more">
      {t('acCheckShort')}{' '}
      <Button variant="link" onClick={next}>
        {t('acCheckReadOn')}
      </Button>
    </p>
  )
}

export type Pair = {
  place: string
  before?: string | undefined
  after?: string | undefined
  source?: ReactNode
}
// Two versions of the same place, side by side.
function Compare({
  rows,
  code = false,
  labels: [left, right] = ['ghBefore', 'ghAfter'],
}: {
  rows: readonly Pair[]
  code?: boolean
  labels?: [Label, Label]
}) {
  const { t } = usePage()
  const kind = code ? 'gh-text code' : 'gh-text'
  // Empty is known, left out is not.
  const words = (text: string | undefined, empty: Label) =>
    text === undefined ? t('acNotStated') : text || t(empty)
  return (
    <ul className="gh-both">
      {rows.map(({ place, before, after, source }, i) => (
        <li key={i}>
          <bdi className="url-path">{place}</bdi>
          <span className="old">
            <small>{t(left)}</small>
            <span className={kind}>{words(before, 'ghNothingBefore')}</span>
          </span>
          <Icon name="right" />
          <span className="new">
            <small>{t(right)}</small>
            <span className={kind}>{words(after, 'ghRemoved')}</span>
            {source}
          </span>
        </li>
      ))}
    </ul>
  )
}

// The changed places and the steps of a result, in one list with one pair of arrows.
export function Entries({
  rows = [],
  code = [],
  steps = [],
}: {
  rows?: readonly Pair[]
  // Places in files instead of pages.
  code?: readonly Pair[]
  steps?: readonly string[]
}) {
  const items = [
    ...code.map((pair) => ({ pair, code: true, step: '', at: 0 })),
    ...rows.map((pair) => ({ pair, code: false, step: '', at: 0 })),
    ...steps.map((step, i) => ({ pair: undefined, code: false, step, at: i + 1 })),
  ]
  if (!items.length) return null
  return (
    <Paged items={items} most={6}>
      {(shown) => {
        const pairs = (code: boolean) =>
          shown.flatMap((item) => (item.pair && item.code === code ? [item.pair] : []))
        const lines = shown.filter(({ at }) => at > 0)
        return (
          <div className="stack compact">
            {pairs(true).length > 0 && <Compare code rows={pairs(true)} />}
            {pairs(false).length > 0 && <Compare rows={pairs(false)} />}
            {lines.length > 0 && (
              <ol className="ac-plan-steps" start={lines[0]!.at}>
                {lines.map(({ at, step }) => (
                  <li key={at}>
                    <span className="gh-text">{step}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )
      }}
    </Paged>
  )
}

const unchecked = {
  no_facts: 'acCheckNoFacts',
  disabled: 'acCheckOff',
  no_right: 'acCheckNoRight',
  no_text: 'acCheckNoText',
  partial: 'acCheckPartial',
} as const satisfies Partial<Record<NonNullable<ContentGate['reason']>, Label>>

// What the comparison came to when it found no conflict. Not checked is never told as
// nothing found. Conflicts and numbers without a source have a view of their own (Reviewed).
export function Outcome({ content }: { content: ContentGate | undefined }) {
  const { t } = usePage()
  if (!content)
    return (
      <p className="gh-only" role="status">
        <Icon name="loading" />
        <span>{t('acCheckAsking')}</span>
      </p>
    )
  const { state, reason } = content
  if (state === 'review') return null
  const gap = reason && reason in unchecked ? unchecked[reason as keyof typeof unchecked] : undefined
  return (
    <p className="gh-only" data-open={!!gap}>
      <Icon name={gap ? 'info' : 'check'} />
      <span>{t(gap ?? 'acCheckClear')}</span>
    </p>
  )
}

function Conflicts({ rows }: { rows: ContentGate['conflicts'] }) {
  const { site, href } = usePage()
  const open = site.modules?.includes('knowledge') === true
  return (
    <Paged items={rows}>
      {(shown) => (
        <Compare
          labels={['acCheckInText', 'acCheckInKnowledge']}
          rows={shown.map(({ page, quote, fact }) => ({
            place: pagePath(page, site.domain) ?? page,
            before: quote,
            after: fact.quote,
            source: open ? (
              <a
                className="gh-source ac-out"
                href={href('/wissen', { site: site.workspaceId, entry: fact.documentId })}
                target="_blank"
                rel="noreferrer"
              >
                {fact.title}
              </a>
            ) : (
              <span className="gh-source">{fact.title}</span>
            ),
          }))}
        />
      )}
    </Paged>
  )
}

// Numbers without a source, for whoever wants to look. They hold nobody up. Their entries are
// short, so more of them fit than of the conflicts.
const notes = 6
function Numbers({ rows }: { rows: ContentGate['unproven'] }) {
  const { site } = usePage()
  return (
    <Paged items={rows} most={notes}>
      {(shown, first) => (
        <ul className="gh-both">
          {shown.map(({ page, quote }, i) => (
            <li key={first + i}>
              <bdi className="url-path">{pagePath(page, site.domain)}</bdi>
              <span className="gh-text wide">{quote}</span>
            </li>
          ))}
        </ul>
      )}
    </Paged>
  )
}

type View = 'conflicts' | 'result' | 'numbers'
type Views = {
  content: ContentGate | undefined
  // Told beside the conflicts too, while the result is out of view.
  warning?: Label | undefined
  children: ReactNode
}
// Conflicts, result and notes below each other as long as the window holds them. Only then
// they share one place with a switch above, where the window keeps its height.
export function Reviewed(props: Views) {
  return <Review key={props.content?.checksum} {...props} />
}
function Review({ content, warning, children }: Views) {
  const { t, locale } = usePage()
  const ref = useRef<HTMLDivElement>(null)
  // An object, so that starting again always looks again, also at the same step.
  const [{ step }, set] = useState({ step: 0 })
  const [picked, show] = useState<View>()
  const conflicts = content?.state === 'review' ? content.conflicts : []
  // A paragraph that contradicts the knowledge is not told a second time as a note.
  const numbers = (content?.unproven ?? []).filter(
    ({ page, paragraph }) => !conflicts.some((hit) => hit.page === page && hit.paragraph === paragraph),
  )
  const all: [View, Label, number][] = [
    ['conflicts', 'acCheckConflicts', conflicts.length],
    ['result', 'acResult', 0],
    ['numbers', 'acCheckHints', numbers.length],
  ]
  const views = all.filter(([value, , count]) => value === 'result' || count > 0)
  const view = views.find(([value]) => value === picked)?.[0] ?? views[0]![0]
  // Notes alone never cut the result down to a few lines.
  const last = steps(conflicts.length ? 3 : 6)
  const below = views.length > 1 && step < last && conflicts.length <= 3 && numbers.length <= notes
  const hidden = (value: View) => !below && view !== value
  useFit(
    ref,
    () => {
      if (below && overflows(ref.current?.closest('dialog'))) set({ step: step + 1 })
    },
    () => set({ step: 0 }),
  )
  return (
    <>
      {views.length > 1 && !below && (
        <Segments
          label={t('acCheckView')}
          value={view}
          change={show}
          options={views.map(([value, name, count]) => ({
            value,
            label: t(name),
            ...(count > 0 && { count: count.toLocaleString(locale) }),
          }))}
        />
      )}
      <div
        ref={ref}
        className="gh-stage"
        data-below={below || undefined}
        data-tight={step >= tight || undefined}
      >
        {conflicts.length > 0 && (
          <section className="stack" data-lead="" inert={hidden('conflicts')}>
            <Notice
              icon="warning"
              tone="amber"
              title={t('acCheckConflict', { count: conflicts.length })}
              description={t('acCheckConflictHint')}
            />
            <Conflicts rows={conflicts} />
            <ReadOn />
            {warning && !below && (
              <Notice
                icon="warning"
                tone="amber"
                title={t(warning)}
                action={
                  <Button variant="link" onClick={() => show('result')}>
                    {t('acCheckLook')}
                  </Button>
                }
              />
            )}
          </section>
        )}
        <section className="stack" inert={hidden('result')}>
          <Shared value={below ? step : undefined}>{children}</Shared>
          <ReadOn />
        </section>
        {numbers.length > 0 && (
          <section className="stack" inert={hidden('numbers')}>
            <p>{t('acCheckNumbers', { count: numbers.length })}</p>
            <Numbers rows={numbers} />
            <ReadOn />
          </section>
        )}
      </div>
    </>
  )
}

// The two ways on from a conflict. Handing it back is the main one.
export function ConflictActions({
  busy,
  label,
  approve,
  giveBack,
}: {
  busy: boolean
  // Names what the approval sets off.
  label: Label
  approve: () => void
  giveBack: (() => void) | undefined
}) {
  const { t } = usePage()
  return (
    <>
      <Button disabled={busy} onClick={approve}>
        {t(label)}
      </Button>
      {giveBack && (
        <Button variant="primary" icon="bot" disabled={busy} onClick={giveBack}>
          {t('acGiveBack')}
        </Button>
      )}
    </>
  )
}

// The conflicts as an instruction for the agent. The person may change every word.
export function correction(t: Translate, { conflicts }: ContentGate, domain: string) {
  const bare = (quote: string) => quote.replace(/\s+/gu, ' ').replace(/[\s.!?]+$/u, '')
  const lines = [t('acFixIntro')]
  // Keeps space for the line about the rest.
  let left = agentLimits.instruction - lines[0]!.length - 100
  for (const [i, { page, quote, fact }] of conflicts.entries()) {
    const line = t('acFix', {
      page: pagePath(page, domain) ?? page,
      text: bare(quote),
      title: fact.title,
      fact: bare(fact.quote),
    })
    left -= line.length + 1
    if (left < 0) {
      lines.push(t('acFixMore', { count: conflicts.length - i }))
      break
    }
    lines.push(line)
  }
  return lines.join('\n')
}

// The text, the knowledge or the task moved on after the person saw the comparison.
export const isOutdated = (error: unknown) =>
  error instanceof RequestError && (error.code === 'conflict' || error.code === 'content_conflict')

export function Outdated({ expired }: { expired: boolean }) {
  const { t } = usePage()
  return (
    <Notice
      alert
      icon="clock"
      tone="amber"
      title={t(expired ? 'acCheckExpired' : 'acCheckChanged')}
      description={t('acCheckAgainHint')}
    />
  )
}
