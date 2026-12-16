import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button, Icon, Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { reportKinds, reportPreview, type ReportKind } from './help-preview.ts'
import { hints, type Hint } from './help-steps.ts'
import { position, sameTargets, targets } from './help-targets.ts'

export function Report() {
  const { path, t } = usePage()
  const [kind, pick] = useState<ReportKind>('hpBug')
  const [notice, setNotice] = useState<'copied' | 'copyFailed'>()
  const release = document.querySelector<HTMLMetaElement>('meta[name="cf-release"]')?.content ?? ''
  const text = reportPreview(path, kind, release, t)
  function copy() {
    if (!navigator.clipboard) return setNotice('copyFailed')
    navigator.clipboard.writeText(text).then(
      () => setNotice('copied'),
      () => setNotice('copyFailed'),
    )
  }
  return (
    <div className="hp-report stack">
      <Segments<ReportKind>
        label={t('hpIssueType')}
        value={kind}
        options={reportKinds.map((value) => ({ value, label: t(value) }))}
        change={(value) => {
          setNotice(undefined)
          pick(value)
        }}
      />
      <div className="stack compact">
        <strong>{t('hpPreview')}</strong>
        <pre>{text}</pre>
        <p className="sub">{t('hpLocal')}</p>
      </div>
      <div className="actions">
        {notice && (
          <span className="sub" role="status">
            {t(notice)}
          </span>
        )}
        <Button icon="copy" className="hp-next" onClick={copy}>
          {t('copy')}
        </Button>
      </div>
    </div>
  )
}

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
    const x = window.scrollX,
      y = window.scrollY
    return () => window.scrollTo({ left: x, top: y, behavior: 'instant' })
  }, [])
  useLayoutEffect(() => {
    const dialog = root.current?.closest('dialog')
    if (!dialog || !step) return
    const { element } = step
    const place = () => position(dialog, element, true)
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
    const move = () => position(dialog, element, false)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', move, true)
    return () => {
      cancelAnimationFrame(frame)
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
