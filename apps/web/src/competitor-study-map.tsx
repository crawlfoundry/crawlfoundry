import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { StudyPage, StudyResult, Topic } from '@crawlfoundry/contracts/competitor-study'
import { Button, CardEmpty, Panel, Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { drawable, foot, layMap, mapRows } from './competitor-study-layout.ts'
import {
  ownKnown,
  ownSide,
  useStudyWords,
  type OwnSide,
  type StudyWords,
} from './competitor-study-words.ts'
import type { Label } from './messages.ts'

type Look = 'course' | 'own'
type Tone = 'rising' | 'falling' | 'steady' | OwnSide
const legends = {
  course: [
    ['rising', 'cyCourse_rising'],
    ['falling', 'cyCourse_falling'],
    ['steady', 'cyCourse_steady'],
    ['cst-unknown', 'cyCourse_unknown'],
  ],
  own: [
    ['have', 'cyHave'],
    ['lack', 'cyLack'],
    ['cst-far', 'cyFar'],
    ['cst-unknown', 'cyOwnUnread'],
  ],
} as const satisfies Record<Look, readonly (readonly [Tone, Label])[]>
const toneOf = (page: StudyPage, look: Look, known: boolean): Tone =>
  look === 'own' ? ownSide(page, known) : page.course === 'unknown' ? 'cst-unknown' : page.course

// Enter and space do what a click does.
const press = (run: () => void) => ({
  onClick: run,
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    run()
  },
})

function useWidth() {
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const box = frame.current
    if (!box) return
    const observer = new ResizeObserver(() => setWidth(Math.floor(box.clientWidth) - 16))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  return { frame, width }
}

export function StudyMap({
  result,
  pages,
  open,
  openPage,
  openTopic,
}: {
  result: StudyResult
  pages: StudyPage[]
  open: string | undefined
  openPage: (page: StudyPage) => void
  openTopic: (topic: Topic) => void
}) {
  const { t } = usePage()
  const words = useStudyWords()
  const [look, setLook] = useState<Look>('course')
  const { frame, width } = useWidth()
  const rows = useMemo(() => mapRows(result.topics), [result.topics])
  const drawn = useMemo(() => drawable(pages), [pages])
  const known = ownKnown(result)
  const tones = new Set(drawn.map((page) => toneOf(page, look, known)))
  // Unknown stands in the legend only where it is, and alone where nothing else is.
  const legend = legends[look].filter(([tone]) =>
    tone === 'cst-unknown' ? tones.has(tone) : tones.size > 1 || !tones.has('cst-unknown'),
  )
  const plan = useMemo(
    () => (width < 280 || !rows.length ? undefined : layMap(rows, drawn, width)),
    [rows, drawn, width],
  )
  return (
    <Panel
      className="cst-map"
      title={t('cyMap')}
      tools={
        <Segments
          label={t('cyColour')}
          value={look}
          change={setLook}
          options={[
            { value: 'course', label: t('cyByCourse') },
            { value: 'own', label: t('cyByOwn') },
          ]}
        />
      }
    >
      <div className="cst-legend">
        {legend.map(([tone, label]) => (
          <span key={tone}>
            <i className={'cst-key ' + tone} />
            {t(label)}
          </span>
        ))}
        <span className="cst-size" title={t('cySize')}>
          <i />
          <i />
          {t('cyKeywords')}
        </span>
      </div>
      <div className="cst-canvas" ref={frame}>
        {!drawn.length ? (
          <CardEmpty text={t('cyMapEmpty')} />
        ) : (
          plan && (
            <svg
              width={width}
              height={plan.height}
              viewBox={`0 0 ${width} ${plan.height}`}
              role="group"
              aria-label={t('cyMapLabel')}
            >
              {plan.band !== undefined && (
                <rect
                  className="cst-band"
                  x={plan.band}
                  y={0}
                  width={Math.max(0, plan.end + 9 - plan.band)}
                  height={plan.height - foot}
                  rx={6}
                />
              )}
              {plan.ticks.map(({ value, x }) => (
                <g key={value} aria-hidden="true">
                  <line className="cst-grid" x1={x} x2={x} y1={0} y2={plan.height - foot} />
                  <text className="cst-axis" x={x} y={plan.height - 7} textAnchor="middle">
                    {words.count(value)}
                  </text>
                </g>
              ))}
              <text className="cst-axis" x={plan.left - 12} y={plan.height - 7} textAnchor="end">
                {t(width < 560 ? 'cyEstimatedShort' : 'cyEstimated')}
              </text>
              {/* On a phone the last figure of the scale may need this place. */}
              {(plan.ticks.at(-1)?.x ?? 0) < width - 78 && (
                <text className="cst-axis" x={width - 5} y={plan.height - 7} textAnchor="end">
                  {t('cyFound')}
                </text>
              )}
              {rows.map((row) => {
                const { topic, listed, pages: all, top, height } = row
                const name = topic ? words.topic(topic) : t('cyOther')
                const middle = top + height / 2
                const long = plan.left < 150 ? 15 : 23
                const figures = { listed: words.count(listed), pages: words.count(all) }
                const found = 34 * (listed / Math.max(1, all))
                return (
                  <g key={row.id || 'rest'} className="cst-row">
                    <title>
                      {name + '. ' + t('cyRowHint', { ...figures, visits: words.count(row.visits) })}
                    </title>
                    <rect
                      className="cst-area"
                      {...{ y: top + 1, width, height: height - 2, rx: 7 }}
                      {...(topic && {
                        ...{ role: 'button', tabIndex: 0 },
                        ...press(() => openTopic(topic)),
                        'aria-label': t('cyRowLabel', { topic: name, ...figures }),
                      })}
                    />
                    <text className="cst-name" x={8} y={middle + 4}>
                      {name.length > long ? name.slice(0, long - 1) + '…' : name}
                    </text>
                    {!plan.narrow && (
                      <>
                        <rect
                          className="cst-track"
                          x={width - plan.right}
                          y={middle - 3}
                          width={34}
                          height={6}
                          rx={3}
                        />
                        {listed > 0 && (
                          <rect
                            className="cst-full"
                            x={width - plan.right}
                            y={middle - 3}
                            width={Math.max(3, found)}
                            height={6}
                            rx={3}
                          />
                        )}
                      </>
                    )}
                    <text className="cst-part" x={width - 5} y={middle + 4} textAnchor="end">
                      {figures.listed}/{figures.pages}
                    </text>
                  </g>
                )
              })}
              {plan.band !== undefined && !plan.narrow && (
                <text
                  className="cst-axis cst-third"
                  x={plan.end - 2}
                  y={plan.height - foot - 6}
                  textAnchor="end"
                  aria-hidden="true"
                >
                  {t('cyStrongThird')}
                </text>
              )}
              {plan.dots.map(({ page, x, y, r }) => (
                <Mark
                  key={page.url}
                  page={page}
                  tone={toneOf(page, look, known)}
                  chosen={page.url === open}
                  at={{ x, y, r }}
                  words={words}
                  open={() => openPage(page)}
                />
              ))}
            </svg>
          )
        )}
      </div>
    </Panel>
  )
}

// The direction has a shape of its own, so it does not depend on the colour.
function Mark({
  page,
  tone,
  chosen,
  at: { x, y, r },
  words,
  open,
}: {
  page: StudyPage
  tone: Tone
  chosen: boolean
  at: { x: number; y: number; r: number }
  words: StudyWords
  open: () => void
}) {
  const { t } = usePage()
  const { title, visits, keywords } = page
  const text = t('cyDotHint', {
    title,
    visits: words.count(visits),
    keywords: words.count(keywords),
    course: words.moved(page),
  })
  const shared = {
    ...{ className: 'cst-dot ' + tone, role: 'button', tabIndex: 0 },
    ...{ 'aria-label': text, 'aria-pressed': chosen },
    ...press(open),
  }
  const up = tone === 'rising' ? -1 : tone === 'falling' ? 1 : 0
  if (!up)
    return (
      <circle {...shared} cx={x} cy={y} r={r}>
        <title>{text}</title>
      </circle>
    )
  const [tip, base, half] = [y + up * r * 1.15, y - up * r * 0.8, r * 1.1]
  return (
    <path {...shared} d={`M${x} ${tip}L${x - half} ${base}H${x + half}Z`}>
      <title>{text}</title>
    </path>
  )
}

export function BackButton({ back }: { back: () => void }) {
  const { t } = usePage()
  return (
    <Button
      variant="ghost"
      className="icon-only"
      icon="close"
      aria-label={t('cyBack')}
      title={t('cyBack')}
      onClick={back}
    />
  )
}
