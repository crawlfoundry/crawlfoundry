import { useState } from 'react'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { keyFile, type IndexPing } from '@crawlfoundry/contracts/index-ping'
import { ProviderRow, ServiceMark } from './agents-connections.tsx'
import { displayDate, usePage } from './context.ts'
import { downloadText } from './delimited.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'

const fileIssues = {
  missing: 'inMissing',
  different: 'inDifferent',
  unreachable: 'inUnreachable',
  refused: 'inRefused',
} as const
export const issueText = (reason: string) =>
  reason in fileIssues ? fileIssues[reason as keyof typeof fileIssues] : 'inUnreachable'

// One row of the website connections. The key file proves that the website belongs to them.
export function IndexNowConnection() {
  const { t, client, locale } = usePage()
  const query = useSiteQuery(['index-now'], (signal) => client.indexNow(signal))
  const [open, show] = useState(false)
  const { data } = query
  if (!data) return null
  const { host, last } = data
  return (
    <ProviderRow
      mark={<ServiceMark icon="bell" />}
      name={t('inTitle')}
      by={t('inHint')}
      state={t(host ? 'gcLinked' : 'agNotConnected')}
      note={
        last ? t('inLast', { count: last.addresses, date: displayDate(last.sentAt, locale) }) : undefined
      }
      tone={host ? 'good' : 'quiet'}
      action={
        data.mayRun ? (
          <span className="actions">
            <Button aria-label={host ? undefined : t('inConnect')} onClick={() => show(true)}>
              {t(host ? 'inCheck' : 'vbConnect')}
            </Button>
            {open && <IndexNowDialog close={() => show(false)} />}
          </span>
        ) : undefined
      }
    />
  )
}

// Where the file belongs, the file itself and what the last look at it found.
export function KeyFile({ ping: { key, host, reason } }: { ping: IndexPing }) {
  const { t, site } = usePage()
  return (
    <>
      <p>{t('inAbout', { domain: site.domain })}</p>
      {key && (
        <div className="setting-item">
          <div>
            <strong>{t('inFile')}</strong>
            <p className="sub url-path">{keyFile(host ?? site.domain, key)}</p>
          </div>
          <Button icon="download" onClick={() => downloadText(key + '.txt', key, 'text/plain')}>
            {t('inDownload')}
          </Button>
        </div>
      )}
      {!host && reason && key && <Notice tone="amber" icon="warning" title={t(issueText(reason))} />}
    </>
  )
}

export function IndexNowDialog({ close }: { close: () => void }) {
  const { t, client } = usePage()
  const { data } = useSiteQuery(['index-now'], (signal) => client.indexNow(signal))
  const { run, pending, problem } = useCommand()
  if (!data) return null
  const { key, host } = data
  // The first look creates the key, so the file can be offered.
  const check = () =>
    run(
      () => client.checkIndexNow(),
      () => undefined,
    )
  return (
    <Dialog title={t('inTitle')} closeLabel={t('close')} close={() => !pending && close()}>
      <div className="stack">
        <KeyFile ping={data} />
        {host && <Notice tone="teal" icon="check" title={t('inReady', { host })} />}
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('close')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : undefined}
            disabled={pending}
            onClick={check}
          >
            {t(key ? 'inCheckFile' : 'inStart')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
