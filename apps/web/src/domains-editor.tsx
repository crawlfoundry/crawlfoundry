import { useState } from 'react'
import { Button, Dialog, Field, Notice, Select, TextArea } from '@crawlfoundry/ui'
import { documentPage, type Competitor, type Stored } from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { Pages, useDocument, useDocuments, useSave } from './documents.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import { DomainField } from './domain-field.tsx'
import { brandField, competitorBody } from './competitor-brand.ts'
import { competitorPoolApi } from './competitor-pool-api.ts'
import { candidate, overlaps } from './domains-data.ts'

export type Entry = Stored & { body: Competitor }
export type Draft = { domain: string; market: Competitor['market']; record?: Entry }

export function DomainPicker({
  targets,
  market,
  add,
  close,
}: {
  targets: string[]
  market: Competitor['market']
  add: (domain: string) => void
  close: () => void
}) {
  const { site, t } = usePage()
  const [page, go] = useState(1)
  const [filter, set] = useState('')
  const [id, select] = useState('')
  const index = useDocuments('competitor', page, filter)
  const chosen = useDocument('competitor', id || undefined)
  function preview(record: Stored, version: number) {
    if (
      record.workspaceId !== site.workspaceId ||
      record.id !== id ||
      record.body.kind !== 'competitor' ||
      record.version !== version
    )
      return <Notice tone="amber" title={t('wrongTarget')} />
    const { body } = record
    const duplicate = overlaps(body.domain, targets)
    return (
      <>
        <strong>
          <bdi>{body.domain}</bdi> · {body.market}
        </strong>
        {body.note && <p>{body.note}</p>}
        {duplicate ? (
          <Notice tone="amber" title={t('dmDuplicate')} />
        ) : (
          market !== body.market && <p className="sub">{t('dmOtherMarket', { market })}</p>
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          {!duplicate && (
            <Button
              variant="primary"
              icon="plus"
              onClick={() => {
                add(body.domain)
                close()
              }}
            >
              {t('dmAdd')}
            </Button>
          )}
        </div>
      </>
    )
  }
  return (
    <Dialog title={t('dmPick')} closeLabel={t('close')} close={close}>
      <div className="stack dm-evidence">
        <Field
          label={t('docName')}
          value={filter}
          maxLength={200}
          change={(value) => {
            set(value)
            select('')
            go(1)
          }}
        />
        <ResultPanel query={index}>
          {({ workspaceId, items, total }) => {
            if (
              workspaceId !== site.workspaceId ||
              items.some((item) => item.workspaceId !== site.workspaceId || item.kind !== 'competitor')
            )
              return <Notice tone="amber" title={t('wrongTarget')} />
            const selected = items.find((item) => item.id === id)
            return (
              <>
                {items.length ? (
                  <Select
                    label={t('dmStored')}
                    value={id}
                    change={select}
                    options={[
                      { value: '', label: t('dmStored') },
                      ...items.map((item) => ({ value: item.id, label: item.title })),
                    ]}
                  />
                ) : (
                  <Notice title={t('docEmptyFilter')} />
                )}
                <Pages
                  page={page}
                  total={total}
                  limit={documentPage}
                  change={(value) => {
                    select('')
                    go(value)
                  }}
                />
                {selected && (
                  <ResultPanel query={chosen}>
                    {(record) => preview(record, selected.version)}
                  </ResultPanel>
                )}
              </>
            )
          }}
        </ResultPanel>
      </div>
    </Dialog>
  )
}

export function DomainEditor({
  draft,
  close,
  saved: finished,
}: {
  draft: Draft
  close: () => void
  // Without it the saved competitor opens in the competitor analysis.
  saved?: (() => void) | undefined
}) {
  const { site, t, locale, openSite, client, data } = usePage()
  const { record } = draft
  const [text, setText] = useState(draft.domain)
  const [market, setMarket] = useState(draft.market)
  const [note, setNote] = useState(record?.body.note ?? '')
  const [typed, setBrand] = useState<string>()
  const { save, pending, retryable, problem } = useSave()
  const disabled = pending || retryable
  const { domain, error } = candidate(text, [site.domain])
  // A DNS name may exceed the document title limit. Keep the complete host in the body.
  const title = domain
    ? (domain.length > 195 ? domain.slice(0, 94) + '…' + domain.slice(-100) : domain) + ' · ' + market
    : ''
  const matching = useSiteQuery(
    ['competitor', domain, market, record?.id],
    async (signal) => {
      const index = await client.browse({ kind: 'competitor', text: title, page: 1 }, signal)
      if (index.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const match = index.items.find((v) => v.title === title && v.id !== record?.id)
      if (!match) return null
      if (match.workspaceId !== site.workspaceId || match.kind !== 'competitor')
        throw new RequestError('proxy')
      // A user-defined or abbreviated title alone does not establish a duplicate.
      const saved = await client.document('competitor', match.id, signal)
      if (
        saved.id !== match.id ||
        saved.workspaceId !== site.workspaceId ||
        saved.version !== match.version ||
        saved.kind !== 'competitor'
      )
        throw new RequestError('proxy')
      const { body } = saved
      return body.kind === 'competitor' && body.market === market && body.domain === domain
        ? match.id
        : null
    },
    !!domain,
  )
  // Only an offer: without the keyword module or a known name the field stays empty.
  const known = useSiteQuery(
    ['competitor-brand', domain],
    (signal) => competitorPoolApi(data.identity.session, site).brand(domain ?? '', signal),
    !!domain,
  )
  const offer = known.data?.domain === domain ? known.data?.name : null
  const brand = brandField(typed, record?.body, domain, offer)
  const maySave = !!domain && !disabled && matching.isSuccess && matching.data === null
  function show(entry: string) {
    close()
    openSite(site, '/domains', { entry })
  }
  const cancel = () => {
    if (!pending) close()
  }
  return (
    <Dialog title={t(record ? 'dmEdit' : 'dmSave')} close={cancel} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (!maySave) return
          const unchanged = record?.body.domain === domain && record.body.market === market
          save(
            unchanged ? record.title : title,
            competitorBody(domain, brand, market, note, record?.body),
            (saved) => (finished ? finished() : show(saved.id)),
            record,
          )
        }}
      >
        <DomainField t={t} label={t('docDomain')} value={text} change={setText} disabled={disabled} />
        {error === 'dmDuplicate' && <Notice tone="amber" title={t(error)} />}
        <div className="stack compact">
          <Field
            type="text"
            label={t('dmBrand')}
            value={brand}
            change={setBrand}
            maxLength={120}
            autoComplete="off"
            optional
            disabled={disabled}
          />
          <p className="sub">
            {t(typed === undefined && offer && brand === offer ? 'dmBrandKnown' : 'dmBrandHelp')}
          </p>
        </div>
        <div className="stack compact">
          <span className="sub">{t('kwMarket')}</span>
          <Select
            label={t('kwMarket')}
            options={marketNames(locale)}
            value={market}
            change={setMarket}
            disabled={disabled}
          />
        </div>
        <TextArea
          label={t('docNotes')}
          value={note}
          change={setNote}
          maxLength={600}
          rows={3}
          disabled={disabled}
        />
        <p className="sub">{t('dmMarketSaved')}</p>
        {domain && (
          <ResultPanel query={matching}>
            {(duplicate) =>
              duplicate ? (
                <Notice
                  icon="bookmark"
                  title={t('dmExisting')}
                  action={<Button onClick={() => show(duplicate)}>{t('docView')}</Button>}
                />
              ) : null
            }
          </ResultPanel>
        )}
        {problem}
        <div className="actions">
          <Button onClick={cancel} disabled={pending}>
            {t('cancel')}
          </Button>
          <Button type="submit" variant="primary" icon="bookmark" disabled={!maySave}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
