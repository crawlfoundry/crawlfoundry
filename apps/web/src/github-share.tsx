import './repository.css'
import { useEffect, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { GithubGuest, GithubGuestTicket } from '@crawlfoundry/contracts/repository'
import { Brand, Button, Field, Icon, Loading, Notice, Panel, Radio } from '@crawlfoundry/ui'
import { read } from './api-response.ts'
import { RequestError } from './api.ts'
import { projectOrder } from './github-projects.ts'
import { language, loadAnyLanguage } from './language.ts'
import { LanguageMissing } from './language-missing.tsx'
import type { Locale } from './messages.ts'

// The secret travels only in the fragment and leaves the address bar before the
// first request. After the way through GitHub a cookie of this browser stands in.
const secret = location.hash.slice(1)
if (location.hash) history.replaceState(null, '', location.pathname)
// A customer changed the shared projects at GitHub long after using the link.
const saved = location.search === '?github=saved'

const Address = z.object({ url: z.url() })
const post = (path: string, body?: unknown) =>
  fetch('/api/v1/public/github' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    referrerPolicy: 'no-referrer',
  })

type State =
  | { phase: 'loading' }
  | { phase: 'missing' }
  | { phase: 'failed' }
  | { phase: 'ready'; guest: GithubGuest }
// A server whose operator has turned GitHub off knows no such address and forbids it.
const gone = (error: unknown) =>
  error instanceof RequestError && (error.code === 'not_found' || error.code === 'forbidden')
const failed = (error: unknown): State => ({ phase: gone(error) ? 'missing' : 'failed' })
const open = (): Promise<State> => {
  const ticket = GithubGuestTicket.safeParse(secret ? { secret } : {})
  if (!ticket.success) return Promise.resolve({ phase: 'missing' })
  return read(post('', ticket.data), GithubGuest).then(
    (guest): State => ({ phase: 'ready', guest }),
    (error: unknown) => {
      const state = failed(error)
      // Without an answer there is no cookie yet, so a reload needs the link again.
      if (state.phase === 'failed' && secret) history.replaceState(null, '', '#' + secret)
      return state
    },
  )
}

function GuestChoice({
  guest,
  locale,
  done,
}: {
  guest: GithubGuest
  locale: Locale
  done: (guest: GithubGuest) => void
}) {
  const t = language(locale)
  const { rows, suggested } = projectOrder(guest.domain, guest.projects ?? [])
  const [chosen, choose] = useState(suggested?.repositoryId)
  const [text, search] = useState('')
  const [busy, setBusy] = useState(false)
  const term = text.trim().toLowerCase()
  const visible = rows.filter(({ owner, repo }) => (owner + '/' + repo).toLowerCase().includes(term))
  const confirm = () => {
    setBusy(true)
    read(post('', { repositoryId: chosen }), GithubGuest)
      .then(done)
      .catch(() => done({ ...guest, state: 'failed' }))
  }
  return (
    <>
      <Field label={t('ghPickSearch')} value={text} change={search} maxLength={140} />
      <div className="gk-list" role="group" aria-label={t('ghProject')}>
        <fieldset className="gk-group">
          <legend>{guest.account}</legend>
          {visible.map(({ repositoryId, repo }) => (
            <Radio
              key={repositoryId}
              name="project"
              label={repo}
              checked={repositoryId === chosen}
              change={() => choose(repositoryId)}
            />
          ))}
          {!visible.length && <p className="gk-none">{t('ghPickEmpty')}</p>}
        </fieldset>
      </div>
      <Button
        variant="primary"
        disabled={busy || !visible.some((row) => row.repositoryId === chosen)}
        onClick={confirm}
      >
        {t('gkGuestConfirm')}
      </Button>
    </>
  )
}

// Only the customer sees the projects before confirming one.
export function GithubShare() {
  // null: neither language could be loaded.
  const [locale, setLocale] = useState<Locale | null>()
  const [state, setState] = useState<State>({ phase: 'loading' })
  const [busy, setBusy] = useState(false)
  const [started] = useState(() => open)
  useEffect(() => {
    started()
      .then(setState)
      .catch(() => undefined)
  }, [started])
  useEffect(() => {
    loadAnyLanguage(navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en')
      .then(setLocale)
      .catch(() => setLocale(null))
  }, [])
  useEffect(() => {
    if (locale) document.documentElement.lang = locale
    document.title = 'GitHub · Crawl Foundry'
  }, [locale])
  const go = () => {
    setBusy(true)
    read(post('/start'), Address)
      .then(({ url }) => location.assign(url))
      .catch((error: unknown) => {
        setState(failed(error))
        setBusy(false)
      })
  }
  if (locale === null) return <LanguageMissing />
  if (!locale) return null
  const t = language(locale)
  const button = (label: 'ghSetupGo' | 'gkAtGithub') => (
    <div className="actions">
      <Button variant="primary" icon={busy ? 'loading' : 'external'} disabled={busy} onClick={go}>
        {t(label)}
      </Button>
    </div>
  )
  const box = (title: string, body: ReactNode) => (
    <div className="stack gh">
      <h1>{title}</h1>
      {body}
    </div>
  )
  const content = () => {
    if (state.phase === 'loading') return <Loading label={t('loading')} />
    if (state.phase === 'failed') return <Notice title={t('networkError')} tone="red" />
    if (state.phase === 'missing' && saved) return box(t('ghSaved'), <p>{t('gkGuestSaved')}</p>)
    if (state.phase === 'missing') return box(t('gkGuestGone'), <p>{t('gkGuestGoneText')}</p>)
    const { organization, domain, account } = state.guest
    switch (state.guest.state) {
      case 'open':
        return box(
          t('gkGuestTitle', { organization, domain }),
          <>
            <p>{t('gkGuestText', { organization })}</p>
            <ul className="gh-may">
              {(['gkGuestRead', 'ghMayPrepare', 'gkGuestMerge'] as const).map((label) => (
                <li key={label}>
                  <Icon name="check" />
                  <span>{t(label)}</span>
                </li>
              ))}
            </ul>
            <p className="sub">{t('gkGuestNote')}</p>
            {button('ghSetupGo')}
          </>,
        )
      case 'shared':
        return box(
          t('gkGuestShared'),
          <p>{t('gkGuestSharedText', { account: account ?? 'GitHub', domain })}</p>,
        )
      case 'all':
        return box(
          t('ghPickTitle', { domain }),
          <GuestChoice
            guest={state.guest}
            locale={locale}
            done={(guest) => setState({ phase: 'ready', guest })}
          />,
        )
      case 'empty':
        return box(
          t('gkGuestEmpty'),
          <>
            <p>{t('gkGuestEmptyText', { domain })}</p>
            {button('gkAtGithub')}
          </>,
        )
      case 'failed':
        return box(
          t('ghFailed'),
          <>
            <p>{t('ghFailedHint')}</p>
            {button('ghSetupGo')}
          </>,
        )
      case 'taken':
        return box(t('gkGuestTaken'), <p>{t('gkGuestTakenText', { organization })}</p>)
    }
  }
  return (
    <main id="main" className="gk-public">
      <Brand />
      <div className="gk-guest">
        <Panel>{content()}</Panel>
      </div>
    </main>
  )
}
