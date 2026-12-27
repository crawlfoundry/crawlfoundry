import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  MailAddress,
  MailCheckReason,
  MailHost,
  MailResult,
  MailSetup,
  type MailFailure,
  type MailSettings,
  type MailSettingsInput,
} from '@crawlfoundry/contracts/mail'
import {
  GuideEntry,
  GuideFacts,
  GuideField,
  GuideFields,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  LinkPicture,
  Sketch,
  SketchBox,
  SketchGroup,
  type GuideState,
} from '@crawlfoundry/ui'
import { Form } from './form-dialog.tsx'
import { errorLabel, read, RequestError } from './api.ts'
import { useWords } from './context.ts'
import { useGuideFields, type GuideAnswer } from './guide-fields.tsx'
import { Guide, type GuidePage, type GuideStep } from './guide-flow.tsx'
import { LetterPicture } from './guide-pictures.tsx'
import { onDay, press, say } from './guide-say.tsx'
import { mailApi, useMailSettings } from './mail-store.ts'
import type { Label } from './messages.ts'
import { Refusal, refused } from './payment-board.ts'

type Way = {
  sheet?: number | undefined
  turn?: ((sheet: number | undefined) => void) | undefined
  close: () => void
}
type Server = Pick<MailSettingsInput, 'host' | 'port' | 'security'>
type Login = Pick<MailSettingsInput, 'username' | 'password'>

const reasons: Record<MailCheckReason, readonly [what: Label, fix: Label]> = {
  dns: ['gxMailNoHost', 'gxMailNoHostFix'],
  connect: ['gxMailSilent', 'gxMailSilentFix'],
  timeout: ['gxMailSilent', 'gxMailSilentFix'],
  tls: ['gxMailTls', 'gxMailTlsFix'],
  auth: ['gxMailAuth', 'gxMailAuthFix'],
  sender: ['gxMailSender', 'gxMailSenderFix'],
}
// Why the test mail did not leave. The server that sends it later knows a few reasons more.
const failures: Record<MailFailure, MailCheckReason | 'later'> = {
  connection: 'connect',
  timeout: 'connect',
  unavailable: 'later',
  setup: 'dns',
  tls: 'tls',
  auth: 'auth',
  rejected: 'sender',
}
const issues = {
  conflict: 'mailConflict',
  password_required: 'mailPasswordRequired',
  not_configured: 'mailNotConfigured',
} as const satisfies Record<Extract<MailResult, { ok: false }>['issue'], Label>
// Nothing is sent while a server is only asked, so any address will do.
const nobody = 'crawlfoundry@example.com'
const encrypted = (port: number): Server['security'] => (port === 465 ? 'tls' : 'starttls')

export function MailSetUp(way: Way) {
  const { settings, headers, stored } = useMailSettings()
  const queries = useQueryClient()
  const queryKey = ['operator-mail-setup', headers['X-Crawl-Session']]
  const load = () => read(mailApi.setup.$get({}, { headers }), MailSetup)
  const setup = useQuery({ queryKey, queryFn: load, retry: false, gcTime: 0 })
  if (!settings.data || !setup.data) return null
  return (
    <MailGuide
      {...way}
      current={settings.data}
      setup={setup.data}
      headers={headers}
      // The new values and the steps they lead to appear together.
      take={async (next) => {
        const fresh = await load().catch(() => undefined)
        stored(next)
        if (fresh) queries.setQueryData(queryKey, fresh)
      }}
      reload={() => settings.refetch().then(() => undefined)}
    />
  )
}

function MailGuide({
  current,
  setup,
  headers,
  take,
  reload,
  close,
  ...way
}: Way & {
  current: MailSettings
  setup: MailSetup
  headers: { 'X-Crawl-Session': string }
  take: (next: MailSettings) => Promise<void>
  reload: () => Promise<void>
}) {
  const { t, locale } = useWords()
  // Checked, and stored together once the server has accepted the sender too.
  const [server, setServer] = useState<Server>()
  const [login, setLogin] = useState<Login>()
  const [address, setAddress] = useState<string>()
  const [trouble, setTrouble] = useState<GuideAnswer>()
  const [stopping, stop] = useState(false)
  const name = t('mailTitle')

  const wrong = (reason: MailCheckReason | null | undefined, at?: string): GuideAnswer => {
    const [what, fix] = reason ? reasons[reason] : (['gdUnclear', 'gdSilentFix'] as const)
    return {
      state: 'bad',
      reason,
      at,
      again: reason === 'auth' ? 'paste' : 'check',
      say: (
        <>
          <strong>{t(what, { name: t('gxMailServer') })}</strong>{' '}
          {reason === 'sender' && !ownAddress
            ? t('gxMailSenderPlain')
            : say(t(fix), { own: press(takeOwn) })}
        </>
      ),
    }
  }
  // Most servers accept the address of the login as the sender.
  const own = MailAddress.safeParse(login ? login.username : current.username).data
  const ownAddress = own !== current.sender || address !== undefined ? own : undefined
  function takeOwn() {
    if (!own) return
    setTrouble(undefined)
    save(sent({ sender: own }))
      .catch(failed)
      .then((answer) => {
        if (answer.state !== 'ok') return setTrouble(answer)
        if (current.test?.state === 'failed') send()
      })
      .catch(() => undefined)
  }
  const label = (words: Label): GuideAnswer => ({ state: 'bad', say: <strong>{t(words)}</strong> })
  const failed = (error: unknown): GuideAnswer => {
    const [field] = error instanceof RequestError ? error.fields : []
    const reason = MailCheckReason.safeParse(field?.issue)
    return reason.success ? wrong(reason.data) : label(errorLabel(error))
  }
  // What counts now, with the values of this window in place of the stored ones.
  function sent(change: Partial<MailSettingsInput> = {}): MailSettingsInput {
    return {
      version: current.version,
      host: server?.host ?? current.host ?? '',
      port: server?.port ?? current.port ?? 587,
      security: server?.security ?? current.security ?? 'starttls',
      username: login ? login.username : current.username,
      ...(login?.password && { password: login.password }),
      sender: (address ?? current.sender ?? login?.username ?? '').trim(),
      ...change,
    }
  }
  const ask = (input: MailSettingsInput) =>
    read(mailApi.check.$post({ json: input }, { headers }), MailSetup)
  // What was entered on a page that is left counts no longer.
  function forget() {
    setServer(undefined)
    setLogin(undefined)
    setAddress(undefined)
    setTrouble(undefined)
    setOpen(undefined)
  }
  async function save(input = sent()): Promise<GuideAnswer> {
    const result = await read(mailApi.$post({ json: input }, { headers }), MailResult)
    if (!result.ok) {
      if (result.issue === 'conflict') await reload()
      return label(issues[result.issue])
    }
    await take(result.settings)
    forget()
    return { state: 'ok', say: t('gxMailSaved') }
  }

  const serverFields = useGuideFields(
    [
      {
        id: 'host',
        label: t('gxMailHost'),
        secret: false,
        named: true,
        keep: true,
        stored: server?.host ?? current.host,
      },
      {
        id: 'port',
        label: t('mailPort'),
        secret: false,
        named: true,
        keep: true,
        stored: String(server?.port ?? current.port ?? 587),
      },
    ],
    async ({ host = '', port = '' }) => {
      const target = MailHost.safeParse(host)
      if (!target.success) return { ...label('gxMailHostWrong'), at: 'host' }
      const number = Number(port)
      if (!Number.isInteger(number) || number < 1 || number > 65535)
        return { ...label('gxMailPortWrong'), at: 'port' }
      const usual = encrypted(number)
      // Other ports speak either way, so the second one is asked before giving up.
      const ways: Server['security'][] = [25, 465, 587].includes(number) ? [usual] : [usual, 'tls']
      let reason: MailCheckReason | null = null
      for (const security of ways) {
        const next = { host: target.data, port: number, security }
        const answer = await ask({
          ...{ version: current.version, username: null, sender: nobody },
          ...next,
        })
        const step = answer.steps.find(({ id }) => id === 'server')
        if (step?.state === 'done') {
          setServer(next)
          // Another server never gets the password of the former one.
          setLogin(undefined)
          return { state: 'ok', say: t('gxMailAnswers') }
        }
        reason = step?.reason ?? null
      }
      return wrong(reason, 'host')
    },
  )
  const signIn = async (next: Login): Promise<GuideAnswer> => {
    const own = MailAddress.safeParse(next.username)
    const input = sent({ password: undefined, ...next, sender: own.data ?? nobody })
    const step = (await ask(input)).steps.find(({ id }) => id === 'login')
    if (step?.state === 'failed') return wrong(step.reason, 'password')
    if (step?.state === 'open') return wrong('connect', 'password')
    // With a stored sender nothing else is missing.
    if (current.sender) {
      const saved = await save(sent({ password: undefined, ...next }))
      return saved.state === 'ok' ? { state: 'ok', say: t('gxMailIn') } : saved
    }
    setLogin(next)
    return { state: 'ok', say: t('gxMailIn') }
  }
  const [open, setOpen] = useState<'busy' | GuideAnswer>()
  const loginFields = useGuideFields(
    [
      {
        id: 'user',
        label: t('mailUser'),
        secret: false,
        named: true,
        keep: true,
        stored: login?.username ?? current.username,
      },
      { id: 'password', label: t('mailPassword'), named: true },
    ],
    ({ user = '', password = '' }) => {
      setOpen(undefined)
      return signIn({ username: user, password }).catch(failed)
    },
  )
  const without = () => {
    setOpen('busy')
    signIn({ username: null })
      .catch(failed)
      .then(setOpen)
      .catch(() => undefined)
  }

  const serverPage: GuidePage = {
    ...serverFields.page({
      hint: t('gxMailHint'),
      checking: t('gxMailAsks'),
      known: server && { state: 'ok', say: t('gxMailAnswers') },
    }),
    title: t('gxMailServerTitle'),
    why: t(current.connect ? 'mailConnectOn' : 'gxMailServerWhy'),
    todo: [say(t('gxMailFind'))],
    picture: (first) => <ServerPicture first={first} />,
  }
  const loginPage = (): GuidePage => {
    const page = loginFields.page({
      hint: say(t('gxMailNothingSent'), { open: press(without) }),
      checking: t('gxMailSigning'),
      known: login && { state: 'ok', say: t('gxMailIn') },
    })
    const state: GuideState = open === 'busy' ? 'busy' : (open?.state ?? page.state)
    return {
      ...page,
      state,
      ...(open && {
        body: () => (
          <GuideResult state={state}>{open === 'busy' ? t('gxMailSigning') : open.say}</GuideResult>
        ),
      }),
      title: t('gxMailLoginTitle'),
      why: t('gxMailLoginWhy'),
      todo: [t('gxMailLoginAll')],
      picture: () => <LinkPicture icon="mail" state={state === 'ok' ? 'ok' : 'open'} />,
    }
  }
  const sender = sent().sender
  const right = MailAddress.safeParse(sender).success
  const senderPage: GuidePage = {
    title: t('gxMailSenderTitle'),
    why: t('gxMailSenderWhy'),
    // Without an address there is nothing to go on with.
    ...(!right && { state: 'open' as const }),
    entered: address !== undefined && address !== current.sender,
    before: {
      run: () =>
        save()
          .catch(failed)
          .then((answer) => {
            setTrouble(answer.state === 'ok' ? undefined : answer)
            return answer.state === 'ok'
          }),
    },
    picture: () => <LetterPicture from={right ? sender : ''} subject={t('gxMailReport')} />,
    body: () => (
      <>
        <GuideFields>
          <GuideField label={t('mailSender')} named state={trouble ? 'bad' : 'open'}>
            <GuideEntry
              type="email"
              name="guide-sender"
              maxLength={254}
              value={sender}
              aria-invalid={!!trouble || undefined}
              onChange={(event) => {
                setAddress(event.target.value)
                setTrouble(undefined)
              }}
            />
          </GuideField>
        </GuideFields>
        <GuideResult state={trouble ? 'bad' : 'open'}>
          {trouble?.say ?? t('gxMailSenderHint')}
        </GuideResult>
      </>
    ),
  }

  const test = current.test
  const [asking, setAsking] = useState(false)
  const [denied, setDenied] = useState<GuideAnswer>()
  function send() {
    setAsking(true)
    setDenied(undefined)
    read(mailApi.test.$post({ json: {} }, { headers }), MailResult)
      .then((result) => (result.ok ? take(result.settings) : setDenied(label(issues[result.issue]))))
      .catch((error: unknown) => setDenied(label(errorLabel(error))))
      .finally(() => setAsking(false))
  }
  const cause = test?.failure && failures[test.failure]
  const testAnswer: GuideAnswer | undefined =
    denied ??
    (test?.state === 'sent'
      ? { state: 'ok', say: t('gxMailSent') }
      : test?.state === 'failed'
        ? cause === 'later'
          ? { ...label('gxMailLater') }
          : wrong(cause)
        : undefined)
  const testState: GuideState =
    asking || test?.state === 'pending' ? 'busy' : (testAnswer?.state ?? 'open')
  const testLine = (
    <GuideResult state={testState}>
      {testState === 'busy' ? t('gxMailHanding') : (testAnswer?.say ?? t('gxMailTo'))}
    </GuideResult>
  )

  const done = (id: string) => setup.steps.some((step) => step.id === id && step.state === 'done')
  const known = current.configured
  const facts = [
    {
      id: 'server',
      label: t('gxMailServer'),
      value: t('gxMailAt', { host: current.host ?? '', port: String(current.port ?? '') }),
    },
    { id: 'login', label: t('gxMailLogin'), value: current.username ?? t('gxMailOpen') },
    { id: 'sender', label: t('gxMailFrom'), value: current.sender },
  ]
  const steps = (changing: string | undefined): GuideStep[] => [
    {
      id: 'server',
      label: t('gxMailServer'),
      done: changing !== 'server' && (known || !!server),
      // The password of the former server is not sent to another one.
      pages: changing === 'server' ? [serverPage, loginPage()] : [serverPage],
    },
    {
      id: 'login',
      label: t('gxMailLogin'),
      done: changing !== 'login' && (known || !!login),
      pages: [loginPage()],
    },
    {
      id: 'sender',
      label: t('gxMailFrom'),
      done: changing !== 'sender' && known,
      pages: [senderPage],
    },
    {
      id: 'test',
      label: t('gxMailTest'),
      done: done('attempt'),
      pages: [
        {
          title: t('gxMailTestTitle'),
          why: t('gxMailTestWhy'),
          state: testState,
          act: { label: t('mailSend'), again: t('gxMailAgain'), run: send },
          picture: () => (
            <LetterPicture
              from={current.sender ?? ''}
              subject={t('gxMailWorks')}
              sent={testState === 'ok'}
            />
          ),
          body: () => (
            <>
              <GuideRecap facts={facts} />
              {testLine}
            </>
          ),
        },
      ],
    },
  ]
  const works = testState !== 'bad'
  const link = <LinkPicture icon="mail" state={works ? 'ok' : 'late'} />
  return (
    <>
      <Guide
        {...way}
        name={name}
        steps={steps}
        settled={known && done('attempt')}
        end={{
          title: t('gxMailDone'),
          why: t('gxMailDoneWhy'),
          picture: link,
          body: <GuideRecap facts={facts} />,
        }}
        overview={(change) => ({
          title: t(works ? 'gdConnected' : 'gxMailBroken', { name }),
          why: current.connect ? t('mailViaConnect') + ': ' + t('mailConnectStandby') : t('gvForAll'),
          picture: link,
          body: (
            <>
              <GuideFacts
                facts={facts.map((fact) => ({
                  ...fact,
                  action: (
                    <GuideQuiet
                      label={t('gdChange')}
                      about={`${fact.label}: ${t('gdChange')}`}
                      run={() => {
                        forget()
                        serverFields.reset()
                        loginFields.reset()
                        change(fact.id)
                      }}
                    />
                  ),
                }))}
              />
              <GuideResult state={testState}>
                {testState === 'ok' && test?.finishedAt
                  ? t('gxMailSentOn', { date: onDay(test.finishedAt, locale) })
                  : testState === 'busy'
                    ? t('gxMailHanding')
                    : (testAnswer?.say ?? t('gxMailTo'))}
              </GuideResult>
            </>
          ),
          left: <GuideQuiet label={t('gdRemove')} run={() => stop(true)} />,
          main: {
            label: t('mailSend'),
            run: send,
            busy: testState === 'busy',
            primary: !works,
          },
        })}
        close={close}
      />
      {stopping && (
        <Form
          title={t('gdRemoveTitle', { name })}
          label={t('gdRemove')}
          ready
          close={() => stop(false)}
          run={async () => {
            const json = { version: current.version, confirmed: true as const }
            const result = await read(mailApi.remove.$post({ json }, { headers }), MailResult)
            if (!result.ok) throw new Refusal(issues[result.issue])
            await take(result.settings)
            close()
          }}
          failure={refused}
        >
          <p className="sub">{t(current.connect ? 'mailConnectRemove' : 'mailRemoveConfirm')}</p>
        </Form>
      )}
    </>
  )
}

function ServerPicture({ first }: { first: number }) {
  const { t } = useWords()
  return (
    <Sketch host={t('gxMailHelp')}>
      <SketchGroup n={first}>
        <SketchBox label={t('gxMailShown')} value="smtp.example.com" copy />
        <SketchBox label={t('mailPort')} value="587" copy />
      </SketchGroup>
    </Sketch>
  )
}
