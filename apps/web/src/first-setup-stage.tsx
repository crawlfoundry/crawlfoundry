import '@crawlfoundry/ui/setup-way.css'
import '@crawlfoundry/ui/setup-frame.css'
import '@crawlfoundry/ui/setup-scenes.css'
import '@crawlfoundry/ui/setup-pictures.css'
import { createContext, useContext, useState, type ReactNode } from 'react'
import type { SetupProgress } from '@crawlfoundry/contracts/session'
import { Notice, Panel, Segments } from '@crawlfoundry/ui'
import { SetupFrame, type PictureApp } from '@crawlfoundry/ui/setup'
import { api, errorLabel } from './api.ts'
import { useSessionPage, type Shell } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { Label, Locale } from './messages.ts'
import { pictureWords } from './setup-picture-words.ts'
import { left, nextPage, pageBefore, pausedAt, wayOf, wayParts } from './setup-progress.ts'
import type { SetupData } from './setup-state.ts'
import type { Wish } from './setup-supply.ts'
import type { SetupPage } from './setup-words.ts'

export function Languages({
  t,
  locale,
  pick,
}: Pick<Shell, 't' | 'locale'> & { pick: (locale: Locale) => void }) {
  return (
    <Segments
      label={t('fsLanguage')}
      value={locale}
      options={[
        { value: 'de', label: 'Deutsch' },
        { value: 'en', label: 'English' },
      ]}
      change={(next) => {
        if (next !== locale) pick(next)
      }}
    />
  )
}
// The choice belongs to the account. The page switches at once and stays as it is.
export function AccountLanguages() {
  const { t, locale, dark, data, feed, toggleLocale } = useSessionPage()
  return (
    <Languages
      t={t}
      locale={locale}
      pick={(next) => {
        toggleLocale()
        api
          .changeAccount(data.identity.session, {
            action: 'appearance',
            appearance: { locale: next, theme: dark ? 'dark' : 'light' },
            expected: data.appearance?.version ?? null,
          })
          .then(feed.refresh)
          // This browser keeps the choice, the account follows with the next one.
          .catch(() => undefined)
      }}
    />
  )
}

export type SetupFlow = {
  page: SetupPage
  progress: SetupProgress
  save: (change: (progress: SetupProgress) => SetupProgress) => Promise<SetupProgress>
  setup: SetupData
  // One page is changed on its own: it leads back to where its tile stands.
  change: boolean
  open: (page: SetupPage, replace?: boolean) => void
  leave: () => void
  // Whether SEO data, AI and emails should come from Connect, before anything is connected.
  wish: Wish
  choose: (wish: Wish) => void
  // What was typed into a page stays while others are open.
  kept: Map<string, unknown>
}
export const SetupFlowContext = createContext<SetupFlow | null>(null)
export function useFlow() {
  const flow = useContext(SetupFlowContext)
  if (!flow) throw new Error('Missing setup')
  return flow
}
export function useKept<T>(name: string, initial: T) {
  const { kept, page } = useFlow()
  const key = page + '.' + name
  const [value, set] = useState(() => (kept.has(key) ? (kept.get(key) as T) : initial))
  return [
    value,
    (next: T) => {
      kept.set(key, next)
      set(next)
    },
    kept.has(key),
  ] as const
}

// The installation in the drawings, as far as it is known.
export function usePictureApp(): PictureApp {
  const { t, data } = useSessionPage()
  const { setup } = useFlow()
  return {
    words: pictureWords(t),
    host: location.host,
    name: data.identity.name,
    site: data.sites[0]?.domain ?? '',
    modules: setup.modules.data?.enabled ?? [],
  }
}

// One page of the setup. What it stores is stored with "Continue", with "Pause" and with "Apply".
export function Stage({
  title,
  why,
  picture,
  set = true,
  blue = false,
  touched = false,
  valid = true,
  complain,
  mark = (progress) => progress,
  save,
  label,
  busy: working = false,
  windows,
  children,
}: {
  title: string
  why: string
  picture: ReactNode
  // Something was decided here. Without it the page counts as skipped.
  set?: boolean
  // The next thing to do stands on the page itself.
  blue?: boolean
  // Something was entered that "Pause" stores as well.
  touched?: boolean
  valid?: boolean
  complain?: () => void
  mark?: (progress: SetupProgress) => SetupProgress
  save?: (() => Promise<void>) | undefined
  label?: string | undefined
  busy?: boolean
  // Beside the form, a window has one of its own.
  windows?: ReactNode
  children: ReactNode
}) {
  const { t, go } = useSessionPage()
  const { page, progress, change, save: keep, open, leave, kept } = useFlow()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const forget = () => {
    for (const key of [...kept.keys()]) if (key.startsWith(page + '.')) kept.delete(key)
  }
  const run = (work: () => Promise<void>) => {
    if (busy || working) return
    setBusy(true)
    setError(undefined)
    work().catch((e: unknown) => {
      setError(errorLabel(e))
      setBusy(false)
    })
  }
  const next = async () => {
    await save?.()
    if (change) {
      if (mark(progress) !== progress) await keep(mark)
      forget()
      return leave()
    }
    const saved = await keep((now) => left(page, set ? 'done' : 'skipped')(mark(now)))
    forget()
    open(nextPage(page, saved.mode))
  }
  const pause = async () => {
    if (touched && valid) await save?.()
    await keep((now) => pausedAt(page)(touched ? mark(now) : now))
    go('/dashboard')
  }
  const former = pageBefore(page, progress.mode)
  const way = wayOf(page, progress.mode)
  return (
    <>
      <SetupFrame
        page={page}
        language={<AccountLanguages />}
        way={
          change
            ? undefined
            : { label: t('fsPage', { at: way.at, of: way.of }), parts: wayParts(t, way) }
        }
        title={title}
        why={why}
        picture={picture}
        left={
          change
            ? { label: t('cancel'), run: leave }
            : { label: t('fsPause'), hint: t('fsPauseTip'), run: () => run(pause) }
        }
        back={!change && former ? { label: t('back'), run: () => open(former) } : undefined}
        main={{
          label: change ? t('fsApply') : (label ?? t(blue && !set ? 'fsLater' : 'fsNext')),
          primary: !blue,
          busy: busy || working,
          run: () => (valid ? run(next) : complain?.()),
        }}
      >
        {children}
        {error && <Notice alert tone="red" title={t(error)} />}
      </SetupFrame>
      {windows}
    </>
  )
}
// What a page needs to know is missing. The way goes on without it.
export function Unread({ query }: { query: { error: unknown; refetch: () => Promise<unknown> } }) {
  return (
    <Panel>
      <LoadProblem
        error={query.error}
        retry={() => {
          query.refetch().catch(() => undefined)
        }}
      />
    </Panel>
  )
}
