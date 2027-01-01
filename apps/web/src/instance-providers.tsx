import type {
  ProviderKind,
  ProviderSettings,
  SignInProvider,
} from '@crawlfoundry/contracts/provider-settings'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useSessionPage, useWords, WordsContext } from './context.ts'
import { GithubSetUp } from './github-guide.tsx'
import { MailSetUp } from './mail-guide.tsx'
import { LocalChatSetUp } from './local-chat.tsx'
import type { Locale, Translate } from './messages.ts'
import { AiGuide } from './provider-guide-ai.tsx'
import { CruxGuide, IdeasGuide } from './provider-guide-free.tsx'
import { MarketGuide } from './provider-guide-market.tsx'
import type { ProviderGuideProps } from './provider-guide.tsx'
import { useProviderSetup, useSteps, type Steps } from './provider-setup.tsx'
import { providerNames, useProviderSettings, type GuidedProvider } from './provider-store.ts'
import type { ProviderSetupWord } from './setup-words.ts'
import { SignInGuide } from './sign-in-guide.tsx'
import { AccessTransfer } from './supplier-access.tsx'
import { docsLink } from './docs-links.ts'
import { useSignInSetup } from './sign-in-setup.tsx'

type Way = Pick<ProviderGuideProps, 'sheet' | 'turn' | 'close'>

// Every access of the installation, by the word its address uses.
export function AccessSetUp({
  word,
  returned,
  ...way
}: Way & {
  word: ProviderSetupWord
  // What GitHub said on the way back, as the address reports it.
  returned?: string | undefined
}) {
  if (word === 'mail') return <MailSetUp {...way} />
  if (word === 'local-chat') return <LocalChatSetUp close={way.close} />
  if (word === 'github') return <GithubSetUp returned={returned} {...way} />
  return <ProviderSetUp kind={word} {...way} />
}
// One provider set up in place, such as from a fetch that needs it. With `turn` the page of the
// window stands in the address.
export function ProviderSetUp({ kind, ...way }: Way & { kind: ProviderKind }) {
  const { data } = useSessionPage()
  return <Provider kind={kind} session={data.identity.session} {...way} />
}
// Also for a page without a dashboard, such as the one that connects a program.
export function ProviderWindow({
  t,
  locale,
  at,
  ...rest
}: {
  t: Translate
  locale: Locale
  kind: GuidedProvider
  session: string
  at?: 'programs'
  close: () => void
}) {
  return (
    <WordsContext value={{ t, locale }}>
      <Provider {...rest} first={at} />
    </WordsContext>
  )
}

function Provider({
  kind,
  session,
  ...way
}: Way & { kind: ProviderKind; session: string; first?: string | undefined }) {
  const store = useProviderSettings(session)
  const { data, error } = store.settings
  if (error && !data) return <Unread kind={kind} error={error} again={store.reload} close={way.close} />
  if (!data) return null
  if ((kind === 'dataforseo' || kind === 'seranking') && data.directMarket === false)
    return <HostedAccess kind={kind} cloud={data.cloudMarket} close={way.close} />
  return <Stepwise kind={kind} store={store} settings={data} {...way} />
}

type Loaded = Omit<ProviderGuideProps, 'access'> & {
  kind: ProviderKind
  store: ReturnType<typeof useProviderSettings>
  settings: ProviderSettings
}
// The window opens once the server has said how far this provider is.
function Stepwise(props: Loaded) {
  const steps = useSteps(props.store, props.kind)
  if (steps.setup) return <Opened {...props} steps={steps} setup={steps.setup} />
  return steps.error ? (
    <Unread kind={props.kind} error={steps.error} again={steps.reload} close={props.close} />
  ) : null
}
// The click that opened the window must never lead nowhere.
function Unread({
  kind,
  error,
  again,
  close,
}: {
  kind: ProviderKind
  error: Error
  again: () => Promise<unknown>
  close: () => void
}) {
  const { t } = useWords()
  return (
    <Dialog title={t(providerNames[kind])} closeLabel={t('close')} close={close}>
      <Notice
        tone="red"
        alert
        title={t(errorLabel(error))}
        action={
          <Button icon="refresh" onClick={() => void again().catch(() => undefined)}>
            {t('retry')}
          </Button>
        }
      />
    </Dialog>
  )
}
// The operator can inspect the setup without giving the web process a purchasing key.
function HostedAccess({
  kind,
  cloud,
  close,
}: {
  kind: 'dataforseo' | 'seranking'
  cloud: ProviderSettings['cloudMarket']
  close: () => void
}) {
  const { t, locale } = useWords()
  const ranking = kind === 'seranking'
  return (
    <Dialog title={t(providerNames[kind])} closeLabel={t('close')} close={close}>
      <div className="stack">
        {cloud ? (
          <>
            <strong>{t(cloud === 'missing' ? 'adCloudMissing' : 'adCloudTariff')}</strong>
            <p>{t('adCloudWorker')}</p>
            <p>{t(ranking ? 'adCloudRanking' : 'adCloudChange')}</p>
            <p className="hint">{t('adCloudVerify')}</p>
            <AccessTransfer channel="cloud" supplier={kind} />
          </>
        ) : (
          <p>{t('adCloudSeparate')}</p>
        )}
        <a
          className="btn link"
          href={docsLink(cloud && !ranking ? 'cloudData' : ranking ? 'cloudRanking' : 'sales', locale)}
          target="_blank"
          rel="noreferrer"
        >
          {t('adCloudAccess')}
        </a>
      </div>
    </Dialog>
  )
}

type Known = Loaded & { steps: Steps; setup: NonNullable<Steps['setup']> }
function Opened({ kind, ...known }: Known) {
  return kind === 'google' || kind === 'bing' ? (
    <SignIn {...known} kind={kind} />
  ) : (
    <Account {...known} kind={kind} />
  )
}
function SignIn({
  kind,
  store,
  settings,
  steps,
  setup,
  sheet,
  turn,
  close,
}: Known & { kind: SignInProvider }) {
  const access = useSignInSetup(kind, store, settings, steps, setup)
  return <SignInGuide access={access} sheet={sheet} turn={turn} close={close} />
}
function Account({ kind, store, settings, steps, setup, ...way }: Known & { kind: GuidedProvider }) {
  const guide = { ...way, access: useProviderSetup(kind, store, settings, steps, setup) }
  if (kind === 'dataforseo' || kind === 'seranking') return <MarketGuide {...guide} />
  if (kind === 'crux') return <CruxGuide {...guide} />
  return kind === 'autocomplete' ? <IdeasGuide {...guide} /> : <AiGuide {...guide} />
}
