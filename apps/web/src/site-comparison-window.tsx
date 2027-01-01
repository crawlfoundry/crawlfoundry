import { useMemo, useState } from 'react'
import { Button, DataTable, Dialog, Layers, Segments, Select, type Column } from '@crawlfoundry/ui'
import {
  ComparedMeasure,
  type ComparedPage,
  type SiteComparison,
} from '@crawlfoundry/contracts/site-comparison'
import { PagePath, SpeedState } from './chrome-speed-parts.tsx'
import { DomainName } from './competitors-parts.tsx'
import type { Side } from './competitors-data.ts'
import { usePage } from './context.ts'
import { Paged } from './paged.tsx'
import {
  CleanShare,
  measureNames,
  measureNote,
  PageFindings,
  PageValue,
  SiteValue,
} from './site-comparison-parts.tsx'
import { unreadLabel } from './unread-label.ts'

export type ComparedRow = SiteComparison['sites'][number] & { side: Side }

// Every website with all values, or the pages of the chosen one. All of them lie behind each other,
// so the window keeps its size whichever is shown.
export function ComparisonWindow({
  rows,
  first,
  close,
}: {
  rows: ComparedRow[]
  first: string
  close: () => void
}) {
  const { t, locale } = usePage()
  const [host, look] = useState(first)
  const [view, show] = useState<'sites' | 'pages'>('pages')
  const websites = useMemo((): Column<ComparedRow>[] => {
    const choose = (name: string) => {
      look(name)
      show('pages')
    }
    const heads = ComparedMeasure.options.map((measure) => ({
      ...{ id: measure, title: t(measureNames[measure]), numeric: true },
      ...{ mobile: measure === 'response', header: <Head measure={measure} /> },
    }))
    function Head({ measure }: { measure: ComparedMeasure }) {
      return <span title={measureNote(t, measure, locale)}>{t(measureNames[measure])}</span>
    }
    return [
      {
        ...{ id: 'name', title: t('csWebsite'), mobile: true },
        display: ({ host: name, side, reason, total }) => (
          <div className="rv-name">
            <Button
              variant="link"
              aria-pressed={name === host}
              disabled={!total}
              onClick={() => choose(name)}
            >
              <DomainName side={side} />
            </Button>
            {reason && <SpeedState>{t(unreadLabel(reason))}</SpeedState>}
          </div>
        ),
      },
      {
        ...{ id: 'clean', title: t('pgcClean'), mobile: true },
        display: (row) => (row.read ? <CleanShare site={row} /> : <span className="sub">–</span>),
      },
      ...heads.map((head) => ({
        ...head,
        display: (row: ComparedRow) => <SiteValue site={row} measure={head.id} />,
      })),
    ]
  }, [t, locale, host])
  const pages = useMemo(
    (): Column<ComparedPage>[] => [
      {
        ...{ id: 'name', title: t('csPage'), mobile: true },
        display: ({ url, state, reason, facts }) => (
          <div className="rv-name">
            {url && (
              <a className="sc-page" href={url} target="_blank" rel="noopener noreferrer" title={url}>
                <PagePath path={new URL(url).pathname} />
              </a>
            )}
            {state !== 'read' && (
              <SpeedState>{t(state === 'waiting' ? 'pgcWaiting' : unreadLabel(reason))}</SpeedState>
            )}
            {facts && facts.rules.length > 0 && (
              <SpeedState>
                <span className="sc-phone">{facts.rules.map((rule) => t(rule)).join(', ')}</span>
              </SpeedState>
            )}
          </div>
        ),
      },
      {
        ...{ id: 'clean', title: t('pgcFindings'), mobile: true },
        display: (page) => <PageFindings page={page} />,
      },
      ...ComparedMeasure.options.map((measure) => ({
        ...{ id: measure, title: t(measureNames[measure]), numeric: true },
        mobile: measure === 'response',
        display: (page: ComparedPage) => <PageValue page={page} measure={measure} />,
      })),
    ],
    [t],
  )
  const read = rows.filter(({ total }) => total > 0)
  const chosen = rows.find((row) => row.host === host)
  return (
    <Dialog
      title={t('pgcTitle')}
      close={close}
      closeLabel={t('close')}
      actions={
        <Segments
          label={t('pgcTitle')}
          value={view}
          change={show}
          options={[
            { value: 'pages', label: t('acPages') },
            { value: 'sites', label: t('orgAllSites'), count: rows.length.toLocaleString(locale) },
          ]}
        />
      }
    >
      <div className="stack sc-window">
        <Layers
          at={view}
          of={[
            {
              key: 'pages',
              node: (
                <div className="stack compact">
                  <Select
                    label={t('csWebsite')}
                    value={host}
                    change={look}
                    options={read.map((row) => ({
                      value: row.host,
                      label: row.side.label ?? row.host,
                    }))}
                  />
                  <Layers
                    at={host}
                    of={read.map((row) => ({
                      key: row.host,
                      node: (
                        <section className="sc-pages" aria-label={t('pgcPagesOf', { host: row.host })}>
                          <Findings row={row} />
                          <Paged items={row.list} most={10}>
                            {(shown) => (
                              <DataTable
                                caption={t('pgcPagesOf', { host: row.host })}
                                rows={[...shown]}
                                columns={pages}
                                identify={(page) => page.url ?? ''}
                                empty={null}
                              />
                            )}
                          </Paged>
                        </section>
                      ),
                    }))}
                  />
                </div>
              ),
            },
            {
              key: 'sites',
              node: (
                <Paged items={rows} most={10}>
                  {(shown) => (
                    <div className="sc-sites">
                      <DataTable
                        caption={t('pgcTitle')}
                        rows={[...shown]}
                        columns={websites}
                        identify={({ host: name }) => name}
                        marked={(row) => row === chosen}
                        pick={({ host: name, total }) => {
                          if (!total) return
                          look(name)
                          show('pages')
                        }}
                        empty={null}
                      />
                    </div>
                  )}
                </Paged>
              ),
            },
          ]}
        />
        <p className="hint">{t('pgcKey')}</p>
      </div>
    </Dialog>
  )
}

// The broken rules of all its pages, errors first.
function Findings({ row }: { row: ComparedRow }) {
  const { t } = usePage()
  if (!row.read) return null
  if (!row.findings.length) return <p className="sub sc-findings">{t('pgcNoFindings')}</p>
  return (
    <ul className="sc-findings" aria-label={t('pgcFindings')}>
      {row.findings.map(({ rule, severity, pages }) => (
        <li key={rule}>
          <span className={'rv-figure ' + (severity === 'error' ? 'poor' : 'medium')}>
            <span className="sr">{t(severity === 'error' ? 'pgcError' : 'pgcWarning')}: </span>
            {t(rule)}
          </span>{' '}
          <span className="sub">{t('pgcOnPages', { count: pages })}</span>
        </li>
      ))}
    </ul>
  )
}
