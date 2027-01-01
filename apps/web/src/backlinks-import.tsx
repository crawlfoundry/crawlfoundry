import { useEffect, useMemo, useState } from 'react'
import {
  searchImportRows,
  type SearchLinkImport,
  type SearchLinkReceipt,
} from '@crawlfoundry/contracts/backlinks'
import { Button, Field, FileField, Icon, Loading, StepDialog, Table } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { Mark, OriginMarks } from './backlinks-charts.tsx'
import { readSearchFiles, type SearchFile, type SearchFileKind } from './backlinks-import-read.ts'
import { longDay, number, useBacklinks } from './backlinks-state.ts'
import { Paged } from './paged.tsx'

// Import of the Search Console link report (E1). Its interface has no link lists,
// so a person exports three files and drops them here. Free, no supplier call.

const slots: { kind: SearchFileKind; name: string; hint: string; columns: string }[] = [
  { kind: 'sites', name: 'b3FileSites', hint: 'b3FileSitesHint', columns: 'b3FileSitesColumns' },
  { kind: 'links', name: 'b3FileLinks', hint: 'b3FileLinksHint', columns: 'b3FileLinksColumns' },
  { kind: 'pages', name: 'b3FilePages', hint: 'b3FilePagesHint', columns: 'b3FilePagesColumns' },
]
const today = () => new Date().toISOString().slice(0, 10)

function payload(files: Partial<Record<SearchFileKind, SearchFile>>, date: string, preview: boolean) {
  const rows = <K extends SearchFileKind>(kind: K) => {
    const file = files[kind]
    return file && file.kind === kind ? (file.rows as Extract<SearchFile, { kind: K }>['rows']) : []
  }
  return {
    date,
    preview,
    sites: rows('sites'),
    links: rows('links').map((l) => ({ from: l.from, seen: l.seen && l.seen <= date ? l.seen : null })),
    pages: rows('pages'),
  } satisfies SearchLinkImport
}

export function SearchImport({ close, done }: { close: () => void; done: () => void }) {
  const { t, locale, site } = usePage()
  const api = useBacklinks()
  const command = useCommand('backlinks-import')
  const [files, setFiles] = useState<Partial<Record<SearchFileKind, SearchFile>>>({})
  const [oversized, setOversized] = useState<string[]>([])
  const [unknown, setUnknown] = useState<string[]>([])
  const [date, setDate] = useState(today())
  const [touched, setTouched] = useState(false)
  const [preview, setPreview] = useState<SearchLinkReceipt | 'loading' | 'failed' | 'trashed'>()
  const [over, setOver] = useState(false)
  const chosen = Object.values(files)
  const mismatch = chosen.some((f) => f.site === 'mismatch')
  const matched = chosen.some((f) => f.site === 'match')
  const validDay = /^\d{4}-\d{2}-\d{2}$/u.test(date) && date <= today()
  const body = useMemo(() => payload(files, date, true), [files, date])
  const ready = chosen.length > 0 && chosen.every((f) => f.rows.length > 0) && validDay && !mismatch
  useEffect(() => {
    if (!ready) return setPreview(undefined)
    let live = true
    setPreview('loading')
    api
      .importSearch(body)
      .then((value) => live && setPreview(value))
      .catch(
        (error) =>
          live &&
          setPreview(error instanceof RequestError && error.code === 'conflict' ? 'trashed' : 'failed'),
      )
    return () => {
      live = false
    }
  }, [ready, body, api])
  async function take(list: File[]) {
    const { found, unknown: rest, oversized } = await readSearchFiles(list, site.domain)
    setOversized(oversized)
    setUnknown(rest)
    if (!found.length) return
    const next = { ...files }
    for (const file of found) next[file.kind] = file
    setFiles(next)
    const day = found.map((f) => f.date).find(Boolean)
    if (day && !touched && day <= today()) setDate(day)
  }
  const pick = (list: File[]) => {
    take(list).catch(() => setUnknown(list.map((f) => f.name)))
  }
  const result = preview && typeof preview === 'object' ? preview : undefined
  const help = 'https://search.google.com/search-console/links?resource_id=sc-domain%3A' + site.domain
  return (
    <StepDialog
      title={t('b3ImportTitle')}
      close={close}
      closeLabel={t('close')}
      busy={command.pending}
      wide
      steps={[
        {
          id: 'files',
          label: t('b3StepFiles'),
          ready: chosen.length > 0 && chosen.every((f) => f.rows.length > 0),
          content: (
            <div
              className={'bl3-import' + (over ? ' over' : '')}
              onDragOver={(e) => {
                e.preventDefault()
                setOver(true)
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setOver(false)
                pick(Array.from(e.dataTransfer.files))
              }}
            >
              <ol className="bl3-steps">
                <li>
                  <a href={help} target="_blank" rel="noreferrer noopener">
                    <b>1</b> {t('b3StepOpen')} <Icon name="external" />
                  </a>
                </li>
                <li>
                  <b>2</b> {t('b3StepReport')}
                </li>
                <li>
                  <b>3</b> {t('b3StepExport')}
                </li>
                <li>
                  <b>4</b> {t('b3StepDrop')}
                </li>
              </ol>
              <div className="bl3-slots">
                {slots.map((slot) => {
                  const file = files[slot.kind]
                  return (
                    <div key={slot.kind} className={'bl3-slot' + (file ? ' filled' : '')}>
                      <strong>{t(slot.name as 'b3FileSites')}</strong>
                      <span className="bl3-slot-state">
                        {file ? (
                          <span className="bl2-state new">
                            <Mark kind="active" />
                            {t('b3Rows', { count: number(file.rows.length, locale) })}
                            {t('b3Skipped', { count: number(file.skipped, locale) })}
                            {file.overLimit &&
                              t('b3OverLimit', {
                                count: number(file.overLimit, locale),
                                limit: number(searchImportRows, locale),
                              })}
                          </span>
                        ) : (
                          <span className="bl2-state active">{t('b3Missing')}</span>
                        )}
                        <span className="sub">{t(slot.hint as 'b3FileSitesHint')}</span>
                      </span>
                      <code className="bl3-columns">{t(slot.columns as 'b3FileSitesColumns')}</code>
                      {file?.invalidCounts && <span className="bl3-warn">{t('b3CheckCounts')}</span>}
                      {file ? (
                        <span className="bl3-file">
                          <Icon name="document" />
                          <span className="bl2-clip">{file.name}</span>
                          <Button
                            variant="ghost"
                            icon="close"
                            aria-label={t('b3RemoveFile', { name: file.name })}
                            onClick={() => {
                              const next = { ...files }
                              delete next[slot.kind]
                              setFiles(next)
                            }}
                          />
                        </span>
                      ) : (
                        <span className="bl3-drop">
                          <FileField
                            label={t('b3ChooseFile')}
                            accept=".csv,.zip,text/csv,application/zip"
                            change={pick}
                          />
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
              {oversized.length > 0 && (
                <p className="bl3-warn" role="alert">
                  <Mark kind="lost" /> {t('b3Oversized', { names: oversized.join(', ') })}
                </p>
              )}
              {unknown.length > 0 && (
                <p className="bl3-warn" role="alert">
                  <Mark kind="lost" /> {t('b3UnknownFiles', { names: unknown.join(', ') })}
                </p>
              )}
            </div>
          ),
        },
        {
          id: 'check',
          label: t('b3StepCheck'),
          content: (
            <div className="bl3-check">
              <div className="bl3-facts">
                <div>
                  <span className="sub">{t('b3Website')}</span>
                  {mismatch ? (
                    <span className="bl2-state lost">
                      <Mark kind="lost" />
                      {t('b3SiteWrong')}
                    </span>
                  ) : matched ? (
                    <span className="bl2-state new">
                      <Mark kind="active" />
                      {t('b3SiteOk')}
                    </span>
                  ) : (
                    <span className="bl2-state active">{t('b3SiteUnknown')}</span>
                  )}
                  <span className="sub">
                    <bdi>{site.domain}</bdi>
                  </span>
                </div>
                <div>
                  <Field
                    type="date"
                    label={t('b3Day')}
                    value={date}
                    change={(value) => {
                      setTouched(true)
                      setDate(value)
                    }}
                  />
                </div>
                <div>
                  <span className="sub">{t('b3Found')}</span>
                  <strong>{result ? t('b3FoundDomains', { count: result.domains }) : '–'}</strong>
                  <span className="sub">
                    {result?.links === undefined ? '–' : t('b3FoundLinks', { count: result.links })}
                  </span>
                </div>
                <div>
                  <span className="sub">{t('b3AfterMerge')}</span>
                  {preview === 'loading' ? (
                    <Loading label={t('loading')} />
                  ) : result ? (
                    <>
                      <strong className="bl3-up">
                        <Mark kind="new" /> {t('b3NewDomains', { count: result.added })}
                      </strong>
                      <span className="sub">
                        {t('b3KnownDomains', { count: number(result.known, locale) })}
                      </span>
                    </>
                  ) : (
                    <strong className="bl2-nil">–</strong>
                  )}
                </div>
              </div>
              {result && result.sample.length > 0 && (
                <Paged items={result.sample} most={5}>
                  {(sample) => (
                    <div className="bl3-table">
                      <Table caption={t('b3PreviewTable')}>
                        <thead>
                          <tr>
                            <th>{t('b3FileSite')}</th>
                            <th className="num">{t('b3LinkingPages')}</th>
                            <th className="num">{t('b3TargetPages')}</th>
                            <th>{t('b3KnownFrom')}</th>
                            <th>{t('b3Result')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sample.map((row) => (
                            <tr key={row.domain}>
                              <td>
                                <bdi>{row.domain}</bdi>
                              </td>
                              <td className="num">
                                {row.pages === null ? '–' : number(row.pages, locale)}
                              </td>
                              <td className="num">
                                {row.targets === null ? '–' : number(row.targets, locale)}
                              </td>
                              <td>{row.known.length ? <OriginMarks origins={row.known} /> : '–'}</td>
                              <td>
                                {!row.known.length ? (
                                  <span className="bl2-state new">
                                    <Mark kind="new" />
                                    {t('b3NewDomain')}
                                  </span>
                                ) : row.known.includes('search') ? (
                                  <span className="bl2-state active">
                                    <Mark kind="active" />
                                    {t('b3Renewed')}
                                  </span>
                                ) : (
                                  <span className="bl2-state info">
                                    <Mark kind="active" />
                                    {t('b3MarkAdded')}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </div>
                  )}
                </Paged>
              )}
              {preview === 'trashed' && <p className="bl3-warn">{t('b3Trashed')}</p>}
              {preview === 'failed' && <p className="bl3-warn">{t('b3PreviewFailed')}</p>}
              <p className="sub">{t('b3ImportNote', { day: validDay ? longDay(date, locale) : '–' })}</p>
              {command.problem}
            </div>
          ),
        },
      ]}
      finish={{
        label: t('b3ImportFree'),
        icon: 'check',
        ready: ready && !!result,
        run: () => command.run(() => api.importSearch(payload(files, date, false)), done),
      }}
    />
  )
}
