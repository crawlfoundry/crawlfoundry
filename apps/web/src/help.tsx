import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button, Icon, pageScroller } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { hints, type Hint } from './help-steps.ts'
import { box, position, sameTargets, targets } from './help-targets.ts'

function useTargets() {
  const { path, search } = usePage()
  const tab = search.tab
  const [steps, setSteps] = useState(() => targets(hints(path, tab)))
  useLayoutEffect(() => {
    // Loading another panel must not move the finish line of an open tour.
    // Re-resolve its controls so hidden or revoked targets still disappear.
    const topics = new Set(targets(hints(path, tab)).map((step) => step.topic))
    function refresh() {
      const next = targets(hints(path, tab).filter(([, topic]) => topics.has(topic)))
      setSteps((old) => (sameTargets(old, next) ? old : next))
    }
    const observer = new MutationObserver(refresh)
    const main = document.querySelector('main')
    if (main)
      observer.observe(main, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['class', 'hidden', 'disabled', 'aria-hidden', 'open'],
      })
    window.addEventListener('resize', refresh)
    refresh()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', refresh)
    }
  }, [path, tab])
  return steps
}

export function Guide({ close }: { close: () => void }) {
  const { t } = usePage()
  const description = useId()
  const root = useRef<HTMLDivElement>(null)
  const steps = useTargets()
  const [active, select] = useState<Hint[1]>()
  const i = Math.max(
    0,
    steps.findIndex((step) => step.topic === active),
  )
  const step = steps[i]
  const last = i === steps.length - 1
  const previous = steps[i - 1]
  function next() {
    if (last) close()
    else select(steps[i + 1]?.topic)
  }
  useLayoutEffect(() => {
    const page = pageScroller()
    const { scrollLeft: left, scrollTop: top } = page
    // The open tour hides the page scrollbar (help.css). Where a browser drops the
    // stable gutter with it, the page would widen and the head controls jump. The
    // width is taken before the dialog opens (its showModal runs after this effect)
    // and any growth is padded away before the next paint.
    const root = document.documentElement
    const before = document.body.getBoundingClientRect().width
    queueMicrotask(() => {
      const grown = document.body.getBoundingClientRect().width - before
      if (grown > 0.5) root.style.paddingInlineEnd = String(grown) + 'px'
    })
    return () => {
      root.style.removeProperty('padding-inline-end')
      page.scrollTo({ left, top, behavior: 'instant' })
    }
  }, [])
  useLayoutEffect(() => {
    const dialog = root.current?.closest('dialog')
    if (!dialog || !step) return
    const { element } = step
    // The box the spot was last drawn around, to notice when the target moved.
    let placed = ''
    const draw = (reveal: boolean) => {
      placed = position(dialog, element, reveal) ?? placed
    }
    const place = () => draw(true)
    const move = () => draw(false)
    element.setAttribute('data-guide-target', '')
    const frame = requestAnimationFrame(() => {
      place()
      if (
        !dialog.contains(document.activeElement) ||
        !dialog.querySelector('.hp-card')?.contains(document.activeElement)
      )
        dialog.querySelector<HTMLButtonElement>('.hp-next')?.focus({ preventScroll: true })
    })
    const resize = new ResizeObserver(place)
    resize.observe(element)
    resize.observe(dialog)
    const main = document.querySelector('main')
    if (main) resize.observe(main)
    // A neighbour can move the target without resizing it, for example a head that
    // folds and unfolds its period choice while the tour opens. The spot follows.
    let follow = requestAnimationFrame(function track() {
      if (placed && placed !== box(element)) move()
      follow = requestAnimationFrame(track)
    })
    window.addEventListener('resize', place)
    window.addEventListener('scroll', move, true)
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(follow)
      resize.disconnect()
      element.removeAttribute('data-guide-target')
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', move, true)
    }
  }, [step])
  useLayoutEffect(() => {
    const dialog = root.current?.closest('dialog')
    if (!dialog) return
    function key(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key === 'ArrowRight' && steps[i + 1]) {
        e.preventDefault()
        select(steps[i + 1]?.topic)
      } else if (e.key === 'ArrowLeft' && previous) {
        e.preventDefault()
        select(previous.topic)
      } else if (e.key === 'Tab') {
        const buttons = dialog?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
        const first = buttons?.[0]
        const end = buttons?.[buttons.length - 1]
        if (first && end && document.activeElement === (e.shiftKey ? first : end)) {
          e.preventDefault()
          const target = e.shiftKey ? end : first
          target.focus()
        }
      }
    }
    dialog.addEventListener('keydown', key)
    return () => dialog.removeEventListener('keydown', key)
  }, [steps, i, previous])
  if (!step) return <p>{t('notAvailable')}</p>
  return (
    <div ref={root} className="hp-tour">
      <span className="hp-spot" aria-hidden="true" />
      <section className="hp-card">
        <span className="hp-icon">
          <Icon name="help" />
        </span>
        <div id={description} aria-live="polite" aria-atomic="true">
          <span className="sub">{t('hpStep', { step: i + 1, count: steps.length })}</span>
          <h3>{t(step.topic)}</h3>
          <p>{t(`${step.topic}Text`)}</p>
        </div>
        <progress max={steps.length} value={i + 1} aria-hidden="true" />
        <div className="actions">
          {previous && (
            <Button variant="ghost" onClick={() => select(previous.topic)}>
              {t('hpBack')}
            </Button>
          )}
          <Button
            className="hp-next"
            aria-describedby={description}
            icon={last ? 'check' : 'next'}
            onClick={next}
          >
            {t(last ? 'hpDone' : 'next')}
          </Button>
        </div>
      </section>
    </div>
  )
}
