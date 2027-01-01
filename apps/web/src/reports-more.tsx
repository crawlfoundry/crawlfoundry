import { useState } from 'react'
import {
  ActionMenu,
  Button,
  Dialog,
  Notice,
  ToolButton,
  HeadNote,
  type MenuAction,
} from '@crawlfoundry/ui'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import type { ExportFormat } from '@crawlfoundry/contracts/exports'
import { usePage } from './context.ts'
import { downloadBlob } from './delimited.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { reportApi } from './reports-api.ts'
import { RowPages } from './reports-preview.tsx'
import { SendDialog } from './reports-send.tsx'
import { TemplateFromReport, useTemplates } from './reports-templates.tsx'
import { useSiteOptions } from './site-options.ts'
import { useBinned } from './trash-api.ts'

const formatNames: Record<ExportFormat, string> = {
  pdf: 'PDF',
  html: 'HTML',
  csv: 'CSV',
  xlsx: 'Excel',
  json: 'JSON',
}

function useReportApi() {
  const { site, data } = usePage()
  return reportApi(data.identity.session, site)
}

// Everything one can do with a report besides reading and planning it.
export function ReportMenu({
  record,
  draft,
  removed,
}: {
  record: DocumentInfo
  draft: boolean
  removed: () => void
}) {
  const { t, locale, site } = usePage()
  const api = useReportApi()
  const manage = !!useSiteOptions().data?.canManage
  const templates = useTemplates(site.canStart)
  const files = useSiteQuery(['report-files'], (signal) => api.formats(signal), !draft)
  const [open, setOpen] = useState<'send' | 'template' | 'trash'>()
  const { run, pending, problem } = useCommand('report-menu')
  const binned = useBinned()
  const close = () => setOpen(undefined)
  const items: MenuAction[] = [
    ...(manage && !draft
      ? [{ id: 'send', label: t('rsByMail'), icon: 'mail' as const, act: () => setOpen('send') }]
      : []),
    ...(templates.data?.canChange
      ? [{ id: 'template', label: t('rtSaveAs'), icon: 'copy' as const, act: () => setOpen('template') }]
      : []),
    ...(draft ? [] : (files.data?.formats ?? [])).map((format) => ({
      id: format,
      label: t('rmFile', { format: formatNames[format] }),
      icon: 'download' as const,
      act: () =>
        run(
          () => api.file(record.id, format, locale),
          ({ name, content }) => downloadBlob(name, content),
        ),
    })),
    ...(manage
      ? [
          {
            id: 'trash',
            label: t('rmTrash'),
            icon: 'trash' as const,
            danger: true,
            act: () => setOpen('trash'),
          },
        ]
      : []),
  ]
  return (
    <>
      {pending && open === undefined ? (
        <ToolButton icon="more" label={t('rmPreparing')} busy />
      ) : (
        <ActionMenu label={t('rmActions')} items={items} />
      )}
      {open === undefined && <HeadNote>{problem}</HeadNote>}
      {open === 'send' && <SendDialog record={record} close={close} />}
      {open === 'template' && <TemplateFromReport record={record} close={close} />}
      {open === 'trash' && (
        <Dialog title={t('rmTrash')} closeLabel={t('close')} close={close}>
          <div className="stack">
            <p>{t('rmTrashText', { name: record.title })}</p>
            {problem}
            <div className="actions">
              <Button disabled={pending} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                className="danger"
                icon="trash"
                disabled={pending}
                onClick={() =>
                  run(
                    () => api.remove(record.id),
                    () => {
                      binned({ kind: 'reports.report', items: [record.id], name: record.title })
                      removed()
                    },
                  )
                }
              >
                {t('rmTrash')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

// Addresses a connection named for the first time. Only a person lets reports go there.
export function NewRecipients() {
  const { t, site } = usePage()
  const api = useReportApi()
  const query = useSiteQuery(
    ['report-known-recipients'],
    (signal) => api.recipients(signal),
    site.canStart,
  )
  const { run, pending, problem } = useCommand('report-recipient')
  const [open, setOpen] = useState(false)
  if (query.isError) return <ResultPanel query={query}>{() => null}</ResultPanel>
  const waiting = query.data?.canDecide ? query.data.items.filter((x) => x.state === 'waiting') : []
  if (!waiting.length) return null
  const decide = (address: string, decision: 'allow' | 'deny') =>
    run(
      () => api.decide({ address, decision }),
      ({ items }) => {
        if (!items.some((item) => item.state === 'waiting')) setOpen(false)
        query.refetch().catch(() => undefined)
      },
    )
  return (
    <>
      <Notice
        icon="mail"
        tone="amber"
        title={t('rwWaiting', { count: waiting.length })}
        action={<Button onClick={() => setOpen(true)}>{t('rwCheck')}</Button>}
      />
      {open && (
        <Dialog title={t('rwTitle')} closeLabel={t('close')} close={() => setOpen(false)}>
          <div className="stack">
            <p>{t('rwText')}</p>
            <RowPages label={t('rwTitle')} items={waiting} size={5}>
              {({ address, connection }) => (
                <li key={address}>
                  <span>
                    <strong>
                      <bdi>{address}</bdi>
                    </strong>
                    {connection && <small>{t('rwBy', { connection })}</small>}
                  </span>
                  <Button
                    disabled={pending}
                    aria-label={t('rwDenyLabel', { address })}
                    onClick={() => decide(address, 'deny')}
                  >
                    {t('rwDeny')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={pending}
                    aria-label={t('rwAllowLabel', { address })}
                    onClick={() => decide(address, 'allow')}
                  >
                    {t('rwAllow')}
                  </Button>
                </li>
              )}
            </RowPages>
            {problem}
          </div>
        </Dialog>
      )}
    </>
  )
}
