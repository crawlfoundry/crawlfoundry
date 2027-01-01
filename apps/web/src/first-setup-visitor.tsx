import { useEffect, useState } from 'react'
import { Feature } from '@crawlfoundry/contracts/modules'
import { Setup } from '@crawlfoundry/contracts/session'
import { Notice } from '@crawlfoundry/ui'
import {
  AccountPicture,
  SetupAgain,
  SetupField,
  SetupForm,
  SetupFrame,
  TerminalPicture,
} from '@crawlfoundry/ui/setup'
import { api, errorLabel, RequestError } from './api.ts'
import { WordsContext, type Shell } from './context.ts'
import { Languages } from './appearance.tsx'
import { Give } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { suitedModules, wayOf, wayParts } from './setup-progress.ts'
import { pictureWords } from './setup-picture-words.ts'

type Draft = { code: string; name: string; email: string; password: string }
const command = 'node dist/cf.mjs code'
const shape = Setup.shape

// The two pages before anybody has an account: the code of the installer and the operator. What
// was typed stays in memory only, so a reload starts with the code again.
export function SetupVisitor({
  shell,
  sharedNetwork,
  account,
  go,
  success,
  refresh,
}: {
  t: Shell['t']
  shell: Shell
  // Whether the address already asks for the account.
  sharedNetwork: boolean
  account: boolean
  go: (place: '/setup' | '/setup/account', replace?: boolean) => void
  success: () => void
  // Somebody else may have finished the setup meanwhile.
  refresh: () => Promise<unknown>
}) {
  const [draft, setDraft] = useState<Draft>({ code: '', name: '', email: '', password: '' })
  const [checked, check] = useState(false)
  const [wrong, reject] = useState(false)
  const write = (part: Partial<Draft>) => setDraft((now) => ({ ...now, ...part }))
  const early = account && !checked
  useEffect(() => {
    if (early) go('/setup', true)
  }, [early, go])
  useEffect(() => {
    document.title = shell.t('fsTitle') + ' · Crawl Foundry'
  }, [shell])
  if (account && checked)
    return (
      <Account
        shell={shell}
        draft={draft}
        write={write}
        back={() => go('/setup')}
        success={success}
        refused={() => {
          reject(true)
          check(false)
          go('/setup', true)
          refresh().catch(() => undefined)
        }}
        refresh={refresh}
      />
    )
  return (
    <Code
      shell={shell}
      sharedNetwork={sharedNetwork}
      code={draft.code}
      wrong={wrong}
      write={(code) => {
        reject(false)
        write({ code })
      }}
      reject={() => reject(true)}
      done={() => {
        check(true)
        go('/setup/account')
      }}
      refresh={refresh}
    />
  )
}

function Code({
  shell,
  sharedNetwork,
  code,
  wrong,
  write,
  reject,
  done,
  refresh,
}: {
  shell: Shell
  sharedNetwork: boolean
  code: string
  wrong: boolean
  write: (code: string) => void
  reject: () => void
  done: () => void
  refresh: () => Promise<unknown>
}) {
  const { t } = shell
  const [busy, setBusy] = useState(false)
  const [missing, miss] = useState(false)
  const [failed, setFailed] = useState<Label>()
  const value = code.trim()
  const run = () => {
    if (busy) return
    if (!value) return miss(true)
    setFailed(undefined)
    // Never a code: the server need not count it as an attempt.
    if (!shape.code.safeParse(value).success) return reject()
    setBusy(true)
    api
      .checkSetup(value)
      .then(done)
      .catch((error: unknown) => {
        if (error instanceof RequestError && error.code === 'forbidden') reject()
        else setFailed(errorLabel(error))
        refresh().catch(() => undefined)
      })
      .finally(() => setBusy(false))
  }
  const way = wayOf('code', null)
  // Browsers without access to the clipboard keep the field alone.
  const paste =
    'clipboard' in navigator && 'readText' in navigator.clipboard
      ? {
          label: t('fsPaste'),
          run: () => {
            navigator.clipboard
              .readText()
              .then((text) => {
                miss(false)
                write(text.trim())
              })
              .catch(() => undefined)
          },
        }
      : undefined
  return (
    <SetupFrame
      page="code"
      language={<Languages t={t} locale={shell.locale} pick={shell.setLocale} />}
      way={{ label: t('fsPage', { at: way.at, of: way.of }), parts: wayParts(t, way) }}
      title={t('fsCodeTitle')}
      why={t('fsCodeWhy')}
      picture={<TerminalPicture code={value} wrong={wrong} />}
      main={{ label: t('fsNext'), run, primary: true, busy }}
    >
      {sharedNetwork && <Notice title={t('fsSharedNetwork')} />}
      <SetupForm>
        <SetupField
          label={t('fsCode')}
          code
          complete="one-time-code"
          placeholder={t('fsCodeNone')}
          limit={200}
          value={code}
          change={(next) => {
            miss(false)
            write(next)
          }}
          wrong={wrong || missing}
          note={t(wrong ? 'fsCodeWrong' : missing ? 'fsCodeMissing' : 'fsCodeValid')}
          end={paste}
        />
      </SetupForm>
      <SetupAgain label={t(wrong ? 'fsCodeAgain' : 'fsCodeLate')} wrong={wrong}>
        <WordsContext value={shell}>
          <Give value={command} />
        </WordsContext>
      </SetupAgain>
      {failed && <Notice alert tone="red" title={t(failed)} />}
    </SetupFrame>
  )
}

function Account({
  shell,
  draft,
  write,
  back,
  success,
  refused,
  refresh,
}: {
  shell: Shell
  draft: Draft
  write: (part: Partial<Draft>) => void
  back: () => void
  success: () => void
  refused: () => void
  refresh: () => Promise<unknown>
}) {
  const { t, locale } = shell
  const [asked, ask] = useState(false)
  const [shown, show] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Label>()
  const input = {
    code: draft.code.trim(),
    name: draft.name.trim(),
    email: draft.email.trim(),
    password: draft.password,
  }
  const wrong = {
    name: !shape.name.safeParse(input.name || undefined).success || !input.name,
    email: !shape.email.safeParse(input.email).success,
    password: !shape.password.safeParse(input.password).success,
  }
  const run = () => {
    if (busy) return
    if (wrong.name || wrong.email || wrong.password) return ask(true)
    setBusy(true)
    setFailed(undefined)
    api
      .setup({ ...input, language: locale, theme: shell.theme })
      .then(success)
      .catch((error: unknown) => {
        // The code ran out meanwhile. Everything else that was typed stays.
        if (error instanceof RequestError && error.code === 'forbidden') return refused()
        setFailed(errorLabel(error))
        setBusy(false)
        refresh().catch(() => undefined)
        return undefined
      })
  }
  const way = wayOf('account', null)
  const app = {
    words: pictureWords(t),
    host: location.host,
    name: input.name,
    site: '',
    modules: suitedModules('agency', Feature.options),
  }
  return (
    <SetupFrame
      page="account"
      language={<Languages t={t} locale={locale} pick={shell.setLocale} />}
      way={{ label: t('fsPage', { at: way.at, of: way.of }), parts: wayParts(t, way) }}
      title={t('fsAccountTitle')}
      why={t('fsAccountWhy')}
      picture={<AccountPicture app={app} />}
      back={{ label: t('back'), run: back }}
      main={{ label: t('fsCreate'), run, primary: true, busy }}
    >
      <SetupForm>
        <SetupField
          label={t('fsName')}
          placeholder={t('fsNameNone')}
          complete="name"
          limit={120}
          value={draft.name}
          change={(name) => write({ name })}
          wrong={asked && wrong.name}
          note={asked && wrong.name ? t('fsNameMissing') : ''}
        />
        <SetupField
          label={t('fsEmail')}
          type="email"
          mode="email"
          placeholder={t('fsEmailNone')}
          complete="email"
          limit={254}
          value={draft.email}
          change={(email) => write({ email })}
          wrong={asked && wrong.email}
          note={asked && wrong.email ? t('fsEmailWrong') : ''}
        />
        <SetupField
          label={t('fsPassword')}
          type={shown ? 'text' : 'password'}
          placeholder={t('fsPasswordNone')}
          complete="new-password"
          value={draft.password}
          change={(password) => write({ password })}
          wrong={asked && wrong.password}
          note={t(asked && wrong.password ? 'fsPasswordShort' : 'fsPasswordNote')}
          end={{ label: t(shown ? 'fsHide' : 'fsShow'), run: () => show(!shown) }}
        />
      </SetupForm>
      {failed && <Notice alert tone="red" title={t(failed)} />}
    </SetupFrame>
  )
}
