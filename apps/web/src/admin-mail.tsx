import './admin-mail.css'
import { useState, type ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { ConnectView } from '@crawlfoundry/contracts/connect-installation'
import { MailResult, type MailSettings } from '@crawlfoundry/contracts/mail'
import {
  Button,
  EmptyState,
  Icon,
  MailCount,
  MailSender,
  MailTable,
  State,
  type SymbolName,
} from '@crawlfoundry/ui'
import { failedMailTest } from './admin-checks.ts'
import { liveLink } from './admin-connect.tsx'
import { Refresh } from './admin-parts.tsx'
import type { Admin } from './admin-state.ts'
import { errorLabel, read } from './api.ts'
import { useSessionPage } from './context.ts'
import { mailApi, mailFailures, mailIssues, useMailAccess } from './mail-store.ts'
import { RemoveMailServer } from './mail-remove.tsx'
import type { Label } from './messages.ts'
import { setupApi } from './setup-api.ts'

type Sent = MailSettings['kinds'][number]
// `rest`: what happens to this kind while nobody sends it by email.
const kinds: Record<Sent['kind'], { icon: SymbolName; name: Label; use: Label; rest: Label }> = {
  codes: { icon: 'shield', name: 'maCodes', use: 'maCodesFor', rest: 'maCodesOff' },
  notices: { icon: 'bell', name: 'maNotices', use: 'maNoticesFor', rest: 'maInApp' },
  invitations: { icon: 'team', name: 'maInvitations', use: 'maInvitationsFor', rest: 'maHandOn' },
  alerts: { icon: 'activity', name: 'maAlerts', use: 'maAlertsFor', rest: 'maInApp' },
  reports: { icon: 'chart', name: 'maReports', use: 'maReportsFor', rest: 'maReportsOff' },
}
const mailed = ({ way }: Sent) => way === 'smtp' || way === 'connect'
const isFull = (row: Sent) =>
  row.codesFull || (row.limit !== null && (row.poolUsed ?? row.today) >= row.limit)

function List({ rows }: { rows: Sent[] }) {
  const { t, locale } = useSessionPage()
  const number = (value: number) => value.toLocaleString(locale)
  const who = ({ way }: Sent) =>
    way === 'connect' || way === 'smtp' ? (
      <MailSender own={way === 'smtp'} name={way === 'smtp' ? t('maServer') : 'Connect'} />
    ) : (
      <span className="sub" title={way === 'off' ? t('maOffWhy') : undefined}>
        {t(way === 'off' ? 'maOff' : 'maLink')}
      </span>
    )
  const today = (row: Sent) => {
    if (row.limit === null)
      return (
        <MailCount
          value={number(row.today)}
          title={row.way === 'connect' ? t('maNoLimit') : undefined}
        />
      )
    const used = row.poolUsed ?? row.today
    const peers = row.sharedWith?.map((kind) => t(kinds[kind].name)).join(', ')
    const own = row.ownUsed ?? row.today
    const note = [
      peers && t('maWith', { peers }),
      own !== row.today && t('maViaConnect', { count: number(own) }),
    ]
      .filter(Boolean)
      .join(' · ')
    const percent = (n: number) => Math.min(100, (100 * n) / Math.max(row.limit ?? 0, 1))
    const limit = number(row.limit)
    return (
      <MailCount
        value={number(row.today)}
        of={
          peers || row.today !== used || own !== used
            ? t('maTotal', { used: number(used), limit })
            : t('maOfLimit', { limit })
        }
        share={percent(used)}
        own={percent(own)}
        title={t(row.shared ? 'maShared' : 'maOfAll', { used: number(used), limit })}
        {...(note && { peers: note })}
      />
    )
  }
  return (
    <MailTable
      caption={t('maTitle')}
      heads={[t('maWhat'), t('maWho'), t('maToday')]}
      lines={rows.map((row) => {
        const { icon, name, use, rest } = kinds[row.kind]
        return {
          key: row.kind,
          icon,
          name: t(name),
          text: t(mailed(row) ? use : rest),
          who: who(row),
          today: mailed(row) || row.today ? today(row) : null,
        }
      })}
    />
  )
}

function Strip({
  tone,
  title,
  text,
  children,
}: {
  tone: 'bad' | 'warn'
  title: string
  text: string
  children?: ReactNode
}) {
  return (
    <div className={'ma-strip ' + tone} role="status">
      <Icon name="warning" />
      <span>
        <strong>{title}</strong>
        <span>{text}</span>
      </span>
      {children}
    </div>
  )
}

// New accounts cannot confirm their address until midnight UTC.
function CodesFull({ edit }: { edit: () => void }) {
  const { t, data, go } = useSessionPage()
  const { session } = data.identity
  const { data: registration } = useQuery({
    queryKey: ['operator-registration', session],
    queryFn: ({ signal }) => setupApi(session).registration(signal),
    retry: false,
  })
  const count = registration?.requests.length ?? 0
  return (
    <Strip
      tone="bad"
      title={t('maFull')}
      text={count ? t('maFullWaiting', { count }) : t('maFullServer')}
    >
      {count ? (
        <Button variant="primary" onClick={() => go('/betreiber', { s: 'registration' })}>
          {t('maApprove')}
        </Button>
      ) : (
        <Button variant="primary" onClick={edit}>
          {t('prvSetUp')}
        </Button>
      )}
    </Strip>
  )
}

const ghost = (['codes', 'notices', 'invitations', 'alerts', 'reports'] as const).map((kind): Sent => ({
  kind,
  way: 'connect',
  today: 0,
  limit: null,
}))

function useTest() {
  const { headers, stored } = useMailAccess()
  const test = useMutation({
    mutationFn: () => read(mailApi.test.$post({ json: {} }, { headers }), MailResult),
    onSuccess: (result) => {
      if (result.ok) stored(result.settings)
    },
  })
  const refused: Label | undefined = test.error
    ? errorLabel(test.error)
    : test.data?.ok === false
      ? mailIssues[test.data.issue]
      : undefined
  return { send: () => test.mutate(), busy: test.isPending, asked: test.isSuccess, refused }
}

type Known = { mail: MailSettings; view: ConnectView | undefined; edit: () => void }
const byConnect = (mail: MailSettings) => mail.kinds.some(({ way }) => way === 'connect')
function wayOf(mail: MailSettings, link: ReturnType<typeof liveLink>) {
  if (mail.configured) return link ? 'maOwnFirst' : 'maOwnOnly'
  if (byConnect(mail)) return 'maFree'
  return link ? 'maNotOffered' : undefined
}

function Nobody({ view, edit }: Known) {
  const { t, go } = useSessionPage()
  const offered = view?.available === true
  return (
    <EmptyState
      state="connect"
      backdrop={<List rows={ghost} />}
      title={t('maNobody')}
      note={t(offered ? 'maNobodyConnect' : 'maNobodyServer')}
      action={
        offered ? (
          // The entry of Connect above holds the main action of this page.
          <Button icon="link" onClick={() => go('/betreiber', { s: 'connect' })}>
            {t('maConnect')}
          </Button>
        ) : (
          <Button variant="primary" onClick={edit}>
            {t('prvSetUp')}
          </Button>
        )
      }
    />
  )
}

function Listed({ mail, view, edit }: Known) {
  const { t, go } = useSessionPage()
  const rows = mail.kinds
  const test = failedMailTest(mail)
  const codes = rows.find(({ kind }) => kind === 'codes')
  return (
    <>
      {test ? (
        <Strip
          tone="bad"
          title={t('maTestFailed')}
          text={t(mailFailures[test.failure ?? 'unavailable'])}
        >
          <Button onClick={edit}>{t('gdChange')}</Button>
        </Strip>
      ) : byConnect(mail) && view?.reachable === false ? (
        <Strip tone="warn" title={t('maSilent')} text={t('maSilentText')}>
          <Button onClick={() => go('/betreiber', { s: 'connect' })}>{t('maCheckLink')}</Button>
        </Strip>
      ) : (
        codes?.way === 'connect' && isFull(codes) && <CodesFull edit={edit} />
      )}
      <List rows={rows} />
    </>
  )
}

function OwnServer({ mail, view, edit }: Known) {
  const { t } = useSessionPage()
  const [removing, remove] = useState(false)
  const act = (label: Label, run: () => void) => (
    <Button aria-label={t(label) + ': ' + t('maOwn')} onClick={run}>
      {t(label)}
    </Button>
  )
  return (
    <>
      <Card
        title={t('maOwn')}
        single
        sub={
          mail.configured
            ? t(liveLink(view) ? 'maOwnAlone' : 'maOwnAll', { sender: mail.sender ?? '' })
            : t('maOwnFor')
        }
        tools={
          mail.configured ? (
            <>
              {act('gdChange', edit)}
              {act('gdRemove', () => remove(true))}
            </>
          ) : (
            act('prvSetUp', edit)
          )
        }
      />
      {removing && <RemoveMailServer mail={mail} close={() => remove(false)} />}
    </>
  )
}

// Who sends which email, how many left today, and the own mail server below.
export function AdminMail({ admin, edit }: { admin: Admin; edit: () => void }) {
  const { t, go } = useSessionPage()
  const { send, busy, asked, refused } = useTest()
  const { mail } = admin
  if (!mail)
    return (
      <Card title={t('maTitle')}>
        <State
          kind="error"
          title={t('adUnread')}
          description={t('adPartlyText')}
          action={<Refresh admin={admin} />}
        />
      </Card>
    )
  const { view } = admin.connect
  const link = liveLink(view)
  const known = { mail, view, edit }
  const stopped = !mail.configured && !!link && link.state !== 'active'
  const way = stopped ? undefined : wayOf(mail, link)
  const pending = busy || mail.test?.state === 'pending'
  const full = !mail.configured && mail.kinds.some((row) => row.kind === 'codes' && isFull(row))
  const say = refused ?? (asked && mail.test?.state === 'sent' ? 'maTestSent' : way)
  return (
    <>
      <Card
        title={t('maTitle')}
        sub={say && t(say)}
        failed={!!refused}
        tools={
          (mail.configured || (mail.connectTest && !stopped)) && (
            <Button
              icon="mail"
              disabled={pending || full}
              title={t(full ? 'maFull' : 'maTestTo')}
              onClick={send}
            >
              {t(pending ? 'maTestBusy' : 'maTest')}
            </Button>
          )
        }
      >
        {stopped ? (
          <State
            kind="error"
            title={t('maStopped')}
            description={t(link.state === 'paused' ? 'maPausedText' : 'maWaitsText')}
            action={
              <Button variant="primary" onClick={() => go('/betreiber', { s: 'connect' })}>
                {t('maCheckLink')}
              </Button>
            }
          />
        ) : way ? (
          <Listed {...known} />
        ) : (
          <Nobody {...known} />
        )}
      </Card>
      <OwnServer {...known} />
    </>
  )
}

function Card({
  title,
  sub,
  failed = false,
  single = false,
  tools,
  children,
}: {
  title: string
  sub?: string | undefined
  failed?: boolean
  // One line without a list below.
  single?: boolean
  tools?: ReactNode
  children?: ReactNode
}) {
  return (
    <section className={'panel site-setting ma-card' + (single ? ' ma-single' : '')}>
      <header className="site-setting-head">
        <div>
          <h2>{title}</h2>
          {sub && (
            <p className={failed ? 'ma-bad' : 'sub'} role={failed ? 'alert' : 'status'}>
              {sub}
            </p>
          )}
        </div>
        {tools && <div className="actions">{tools}</div>}
      </header>
      {children}
    </section>
  )
}
