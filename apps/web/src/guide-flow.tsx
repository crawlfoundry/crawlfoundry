import './guide.css'
import { useState, type ReactNode } from 'react'
import {
  Button,
  GuideDialog,
  GuideOpen,
  GuideQuiet,
  GuideTodo,
  type GuideButton,
  type GuideState,
  type GuideTone,
} from '@crawlfoundry/ui'
import { useWords } from './context.ts'

// One instruction: a sentence, the button to a page of the provider in a new tab, or the button
// that signs in there and comes back to this page.
export type GuideTask = ReactNode | GuideTarget | GuideSignIn
type GuideTarget = { open: string; href: string }
type GuideSignIn = { sign: string; busy?: boolean; run: () => void }
const isTarget = (task: GuideTask): task is GuideTarget =>
  typeof task === 'object' && task !== null && 'href' in task
const isSignIn = (task: GuideTask): task is GuideSignIn =>
  typeof task === 'object' && task !== null && 'sign' in task

// One small page: one goal and at most three instructions.
export type GuidePage = {
  title: string
  why: ReactNode
  todo?: readonly GuideTask[]
  // Gets the number of the first instruction on this page.
  picture: (first: number) => ReactNode
  list?: boolean
  // What is entered, chosen or shown below the instructions. Gets whether it is the next thing to do.
  body?: (next: boolean) => ReactNode
  // What the server says about this page. Without it the page only explains.
  state?: GuideState
  // Runs in place of going on until the state is ok, such as "Create now".
  act?: { label: string; again: string; run: () => void }
  // Runs before going on, such as switching on. Without success the page stays.
  before?: { label?: string; run: () => Promise<boolean> }
  // Something is entered that nobody has stored yet.
  entered?: boolean
  // Belongs to the list and stands below it on a phone.
  below?: ReactNode
  // In place of `why` while the step is being changed.
  changed?: ReactNode
}
export type GuideStep = {
  id: string
  label: string
  // Only what the server has confirmed.
  done: boolean
  // Happens at the provider alone, so the server cannot tell and nobody is held up here.
  outside?: boolean
  pages: readonly GuidePage[]
}
// The end of a setup and the overview of a finished one.
export type GuideRest = {
  title: string
  why: ReactNode
  picture: ReactNode
  body?: ReactNode
  left?: ReactNode
  back?: GuideButton
  main?: GuideButton
}
type At = { step: number; page: number }

export function Guide({
  name,
  tone = 'operator',
  steps: stepsOf,
  end,
  overview,
  settled,
  first,
  children,
  sheet = 1,
  turn,
  close,
}: {
  name: string
  tone?: GuideTone
  // Gets the step that is being changed. Its stored value counts until the new one is checked.
  steps: (changing: string | undefined) => readonly GuideStep[]
  end: GuideRest
  // What applies. `change` opens the pages of one step.
  overview: (change: (step: string) => void) => GuideRest
  // Whether it opens with what applies. Without it, once every step is done.
  settled?: boolean
  // Opens the change of this step at once, for whoever came for it.
  first?: string | undefined
  children?: ReactNode
  // The page counted from the first open step, as the address names it.
  sheet?: number | undefined
  turn?: ((sheet: number | undefined) => void) | undefined
  close: () => void
}) {
  const { t } = useWords()
  const [view, setView] = useState<'way' | 'end' | 'overview' | { change: string }>(() => {
    if (!(settled ?? stepsOf(undefined).every((step) => step.done))) return 'way'
    return first ? { change: first } : 'overview'
  })
  const changing = typeof view === 'object' ? view.change : undefined
  const every = stepsOf(changing)
  const steps = changing ? every.filter((step) => step.id === changing) : every
  const open = steps.findIndex((step) => !step.done)
  const [at, setAt] = useState<At>(() => {
    const places = reach(steps, open)
    // With every step done the last one says how it went.
    return places[Math.min(sheet, places.length) - 1] ?? { step: Math.max(steps.length - 1, 0), page: 0 }
  })
  const [opened, setOpened] = useState<readonly string[]>([])
  const [running, setRunning] = useState(false)
  const step = steps[at.step]
  const page = step?.pages[at.page]
  const move = (next: At) => {
    setAt(next)
    if (changing) return
    const place = reach(steps, open).findIndex((to) => to.step === next.step && to.page === next.page)
    if (place >= 0) turn?.(place ? place + 1 : undefined)
  }
  const shell = { tone, close, closeLabel: t('close') }

  if (view === 'overview' || view === 'end' || !step || !page) {
    const rest =
      view === 'end'
        ? end
        : overview((id) => {
            setAt({ step: 0, page: 0 })
            setView({ change: id })
          })
    return (
      <GuideDialog
        {...shell}
        name={name}
        view={view === 'end' ? 'end' : 'overview'}
        entered={false}
        steps={view === 'end' ? trail(steps) : undefined}
        title={rest.title}
        why={rest.why}
        picture={rest.picture}
        left={rest.left}
        back={rest.back}
        main={rest.main ?? { label: t('payFinish'), run: close, primary: true }}
      >
        {rest.body}
        {children}
      </GuideDialog>
    )
  }

  const lastPage = at.page + 1 === step.pages.length
  const forward = () => {
    if (!lastPage) return move({ step: at.step, page: at.page + 1 })
    if (changing) return setView('overview')
    if (at.step + 1 < steps.length) return move({ step: at.step + 1, page: 0 })
    setView('end')
  }
  const next = () => {
    if (!page.before) return forward()
    setRunning(true)
    page.before
      .run()
      .then((done) => done && forward())
      .catch(() => undefined)
      .finally(() => setRunning(false))
  }
  const turnOf = nextThing(page, opened, running)
  const from = step.pages.slice(0, at.page).reduce((sum, { todo }) => sum + (todo?.length ?? 0), 1)
  return (
    <GuideDialog
      {...shell}
      name={changing ? t('gdChanging', { name, step: step.label }) : t('gdSettingUp', { name })}
      view={`${step.id}-${at.page}`}
      entered={!!page.entered}
      steps={trail(steps)}
      at={at}
      jump={(index) => move({ step: index, page: 0 })}
      title={page.title}
      why={changing ? (page.changed ?? t('gdStillValid')) : page.why}
      below={page.below}
      picture={page.picture(from)}
      list={page.list ?? false}
      left={
        changing ? (
          <GuideQuiet label={t('gdKeep')} run={() => setView('overview')} />
        ) : (
          <GuideQuiet label={t('gdLater')} run={close} />
        )
      }
      back={
        at.page || at.step
          ? {
              label: t('back'),
              disabled: running || page.state === 'busy',
              run: () =>
                move(
                  at.page
                    ? { step: at.step, page: at.page - 1 }
                    : { step: at.step - 1, page: (steps[at.step - 1]?.pages.length ?? 1) - 1 },
                ),
            }
          : undefined
      }
      main={mainOf()}
    >
      {page.todo && (
        <GuideTodo
          from={from}
          items={page.todo.map((task) =>
            isTarget(task)
              ? {
                  button: true,
                  content: (
                    <GuideOpen
                      label={task.open}
                      href={task.href}
                      opened={opened.includes(task.href)}
                      primary={turnOf === task.href}
                      open={() => setOpened((before) => [...before, task.href])}
                    />
                  ),
                }
              : isSignIn(task)
                ? {
                    button: true,
                    content: (
                      <Button
                        className="guide-go"
                        variant={turnOf === 'sign' ? 'primary' : 'plain'}
                        icon={task.busy ? 'loading' : undefined}
                        disabled={task.busy}
                        aria-busy={task.busy || undefined}
                        onClick={task.run}
                      >
                        {task.sign}
                      </Button>
                    ),
                  }
                : { content: task },
          )}
        />
      )}
      {page.body?.(turnOf === 'body')}
      {children}
    </GuideDialog>
  )

  function mainOf(): GuideButton {
    const { state, act, before } = page!
    const primary = turnOf === 'main'
    if (act && state !== 'ok')
      return state === 'busy'
        ? { label: t('gdMoment'), busy: true, primary: true }
        : { label: state === 'bad' ? act.again : act.label, run: act.run, primary }
    const label = before?.label ?? t(changing && lastPage ? 'payFinish' : 'next')
    if (running || (before && state === 'busy')) return { label, busy: true, primary: true }
    return { label, run: next, primary, disabled: !!state && state !== 'ok' && state !== 'late' }
  }
}

const trail = (steps: readonly GuideStep[]) =>
  steps.map(({ id, label, done, pages }) => ({ id, label, done, pages: pages.length }))

// Every page an address can lead to: those of the first open step, and on through steps that
// happen outside. Nothing the server has yet to confirm is passed over.
function reach(steps: readonly GuideStep[], open: number): At[] {
  if (open < 0) return []
  const last = steps.findIndex((step, index) => index >= open && !step.outside)
  return steps
    .slice(0, last < 0 ? steps.length : last + 1)
    .flatMap(({ pages }, step) => (step < open ? [] : pages.map((_, page) => ({ step, page }))))
}

// Only one thing is coloured: what comes next.
function nextThing(page: GuidePage, opened: readonly string[], running: boolean) {
  const { state, todo = [], act } = page
  if (running || state === 'busy') return undefined
  if (state === 'ok' || state === 'late') return 'main'
  if (todo.some(isSignIn)) return 'sign'
  // Once something stands in the field, the way to the provider has been walked.
  if (state && !act && (state === 'bad' || page.entered)) return 'body'
  const target = todo.find((task) => isTarget(task) && !opened.includes(task.href))
  if (target && isTarget(target)) return target.href
  return state && !act ? 'body' : 'main'
}
