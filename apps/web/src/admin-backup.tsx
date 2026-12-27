import './admin-system.css'
import { useState, type ReactNode } from 'react'
import type { AutomaticBackup } from '@crawlfoundry/contracts/session'
import { Button, Field, Icon, Panel, StepDialog } from '@crawlfoundry/ui'
import { StateText, Two } from './admin-parts.tsx'
import type { Check } from './admin-checks.ts'
import type { Admin } from './admin-state.ts'
import { api, errorLabel } from './api.ts'
import { backupMoves, backupView, lastBackup, type BackupView } from './backup-state.ts'
import { displayDate, useSessionPage } from './context.ts'
import type { Label, Locale } from './messages.ts'
import {
  CommandLines,
  GuideLink,
  HelpButton,
  ServerCommand,
  type ServerHelp,
} from './server-command.tsx'

// Today and its neighbours with the time, anything else as its distance.
function nearDay(at: number, locale: Locale) {
  const start = (time: number) => new Date(time).setHours(0, 0, 0, 0)
  const days = Math.round((start(at) - start(Date.now())) / 86_400_000)
  const day = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day')
  if (Math.abs(days) > 1) return day
  return day + ', ' + new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at)
}
function sizeText(bytes: number, locale: Locale) {
  const giga = bytes >= 1e9
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: giga ? 'gigabyte' : 'megabyte',
    maximumFractionDigits: giga ? 1 : 0,
  }).format(Math.max(bytes / (giga ? 1e9 : 1e6), 1))
}
function Day({ at }: { at: number }) {
  const { locale } = useSessionPage()
  return (
    <time dateTime={new Date(at).toISOString()} title={displayDate(at, locale)}>
      {nearDay(at, locale)}
    </time>
  )
}

function Figures({ admin, automatic }: { admin: Admin; automatic: AutomaticBackup | undefined }) {
  const { t, locale } = useSessionPage()
  const { at, verified } = lastBackup(admin.backup, admin.status)
  const items: [Label, ReactNode][] = [
    ['syLast', at ? <Day at={at} /> : t('syNever')],
    ['syChecked', verified ? <Day at={verified} /> : t('syNever')],
  ]
  if (automatic) {
    const { nextAt, count, bytes, state, reason } = automatic
    const silent = state === 'overdue' && reason !== 'overdue'
    items.push(
      [
        'syNext',
        silent || !nextAt ? (
          <span title={t('syNoNext')}>–</span>
        ) : nextAt > Date.now() ? (
          <Day at={nextAt} />
        ) : (
          t('syNow')
        ),
      ],
      ['syKept', count ? t('syKeptSize', { count, size: sizeText(bytes, locale) }) : t('syNoneKept')],
    )
  }
  return (
    <dl className="sy-figures">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const copies = {
  waiting: { state: 'syWordSoon', tone: 'neutral' },
  ok: { state: 'sySecondWord', tone: 'teal' },
  failed: { state: 'failed', tone: 'red' },
} as const satisfies Record<string, Check>
function SecondPlace({ backup, open }: { backup: AutomaticBackup; open: () => void }) {
  const { t, locale } = useSessionPage()
  const { copyState = 'off', copiedAt, copyNextAt } = backup
  const near = (at: number | null | undefined) => (at ? nearDay(at, locale) : '–')
  const text = {
    off: t('sySecondOff'),
    waiting: t(copyNextAt ? 'sySecondNow' : 'sySecondNext'),
    ok: t('sySecondFine', { at: near(copiedAt) }),
    failed: t('syCopyDo') + ' ' + t('sySecondAgain', { at: near(copyNextAt) }),
  }[copyState]
  const act = t(copyState === 'off' ? 'prvSetUp' : 'adChange')
  return (
    <li>
      <Two top={t('sySecond')} sub={text} />
      <span className="ad-end">
        {copyState !== 'off' && <StateText check={copies[copyState]} />}
        <Button aria-label={`${act}: ${t('sySecond')}`} onClick={open}>
          {act}
        </Button>
      </span>
    </li>
  )
}
// Any full path of a server with Linux or Windows.
const fullPath = /^(\/|\\\\|[a-z]:[\\/])[^\p{Cc}]*$/iu
function PlaceDialog({ close }: { close: () => void }) {
  const { t } = useSessionPage()
  const [folder, setFolder] = useState('/mnt/usb/daily')
  return (
    <StepDialog
      title={t('syPlaceTitle')}
      closeLabel={t('close')}
      close={close}
      steps={[
        {
          id: 'place',
          label: t('syPlaceStep'),
          ready: fullPath.test(folder.trim()),
          content: (
            <>
              <p>{t('syPlaceText')}</p>
              <Field label={t('syPlaceField')} type="text" value={folder} change={setFolder} />
              <p className="hint">{t('syPlaceHint')}</p>
            </>
          ),
        },
        {
          id: 'command',
          label: t('syCommandStep'),
          content: (
            <>
              <p>
                {t('syPlaceDo')} {t('syPlaceKey')}
              </p>
              <CommandLines commands={[{ name: 'backup-auto', folder: folder.trim() }]} guide="backup" />
            </>
          ),
        },
      ]}
      finish={{ label: t('vaFinish'), run: close }}
    />
  )
}

const unread: BackupView = {
  state: 'adUnread',
  tone: 'amber',
  icon: 'error',
  title: 'adUnread',
  text: 'syUnreadText',
  problem: true,
}
function Help({ view, open }: { view: BackupView; open: (help: ServerHelp) => void }) {
  const { t, go, href } = useSessionPage()
  const { help } = view
  if (!help) return null
  if (help === 'jobs')
    return (
      <Button
        href={href('/dashboard', { ansicht: 'jobs' })}
        onClick={() => go('/dashboard', { ansicht: 'jobs' })}
      >
        {t('ssOpenJobs')}
      </Button>
    )
  if (help === 'guide' || help === 'sales')
    return <GuideLink page={help === 'sales' ? 'sales' : 'backup'} />
  return <HelpButton about={t(view.title)} open={() => open(help)} />
}

export function BackupPanel({ admin }: { admin: Admin }) {
  const { t, data } = useSessionPage()
  const { backup, status, now, readBackup } = admin
  const [asking, ask] = useState(false)
  const [refused, refuse] = useState<Label>()
  const [help, open] = useState<ServerHelp | 'place'>()
  const automatic = backup && backup.state !== 'off' && backup.state !== 'unavailable'
  const moves = backupMoves(backup)
  const known = backupView(backup, status, now) ?? unread
  const view: BackupView =
    refused && automatic && !moves ? { ...unread, title: 'syNotAsked', text: refused } : known
  async function request() {
    ask(true)
    refuse(undefined)
    try {
      await api.backUp(data.identity.session)
    } catch (e) {
      refuse(errorLabel(e))
    } finally {
      // The button waits until the page shows what became of it.
      await readBackup()
      ask(false)
    }
  }
  return (
    <Panel
      title={t('opBackup')}
      tools={
        automatic && (
          <Button
            variant="primary"
            icon={asking || (moves && !known.problem) ? 'loading' : 'shield'}
            disabled={asking || moves}
            onClick={() => {
              request().catch(() => undefined)
            }}
          >
            {t('syBackupNow')}
          </Button>
        )
      }
    >
      <div className="sy-state">
        <span className={'ad-mark-tone ' + view.tone}>
          <Icon name={view.icon} />
        </span>
        <span role="status">
          <Two top={t(view.title)} sub={t(view.text, { file: backup?.futureFile ?? '–' })} />
        </span>
        <span className="ad-end">
          <Help view={view} open={open} />
        </span>
      </div>
      {(backup ?? status) && <Figures admin={admin} automatic={automatic ? backup : undefined} />}
      {automatic && (
        <ul className="ad-rows sy-rows">
          <SecondPlace backup={backup} open={() => open('place')} />
        </ul>
      )}
      {help === 'place' ? (
        <PlaceDialog close={() => open(undefined)} />
      ) : (
        help && <ServerCommand help={help} close={() => open(undefined)} />
      )}
    </Panel>
  )
}
