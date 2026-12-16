import { useState } from 'react'
import { Button, Check, Dialog, Field, FileField, Notice, Select, TextArea } from '@crawlfoundry/ui'
import { SaveDocument } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { csvTemplate, importSize, RowError } from './delimited.ts'
import { useCommand } from './feature-state.tsx'
import { parseMarket, marketLimit, marketColumns, type MarketTarget } from './market-data.ts'
import { RequestError } from './api.ts'

type Props = {
  target: MarketTarget
  from: string
  to: string
  close: () => void
  saved: (id: string) => void
}

export function MarketImport({ target, from, to, close, saved }: Props) {
  const { t, site, client } = usePage()
  const { kind, domain, market } = target
  const domainFile = kind === 'domainSnapshot'
  const [text, change] = useState('')
  const [loading, reading] = useState(false)
  const [date, stamp] = useState(to)
  const [depth, limit] = useState('100')
  const [source, label] = useState('')
  const [partial, mark] = useState(true)
  const [origin, select] = useState<'snapshot' | 'history'>('snapshot')
  const [invalid, warn] = useState<string>()
  const [draft, review] = useState<SaveDocument>()
  const { pending, run, problem, retryable, clear } = useCommand()
  const json = text.trimStart().startsWith('{')
  const blocked = pending || loading
  function preview() {
    warn(undefined)
    try {
      const body = parseMarket(text, target, {
        date,
        source,
        origin,
        partial,
        ...(domainFile ? { depth: Number(depth) } : {}),
      })
      if (!body) return warn(t('mkMismatch'))
      if (body.date < from || body.date > to) return warn(t('mkDates', { from, to }))
      const title = body.date + ' · ' + body.source
      const input = SaveDocument.parse({
        id: crypto.randomUUID(),
        title,
        version: null,
        body,
        maximumCents: 0,
      })
      if (new TextEncoder().encode(JSON.stringify(input)).length > marketLimit) return warn(t('mkLarge'))
      review(input)
    } catch (error) {
      warn(error instanceof RowError && error.row > 1 ? t('mkRow', { row: error.row }) : t('mkInvalid'))
    }
  }
  async function file(input: File) {
    warn(undefined)
    change('')
    if (input.size > marketLimit) return warn(t('mkLarge'))
    reading(true)
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer())
      if (!content.trimStart().startsWith('{') && content.length > importSize) warn(t('mkLarge'))
      else change(content)
    } finally {
      reading(false)
    }
  }
  const body = draft?.body
  return (
    <Dialog
      title={t(domainFile ? 'mkImport' : 'mkImportLinks')}
      close={() => {
        if (!blocked) close()
      }}
      closeLabel={t('close')}
      dismissible={!blocked}
    >
      <form
        className="stack mk-import"
        onSubmit={(event) => {
          event.preventDefault()
          if (blocked || retryable) return
          if (!draft) return preview()
          run(
            async () => {
              const result = await client.save(draft)
              if (
                result.workspaceId !== site.workspaceId ||
                result.id !== draft.id ||
                result.kind !== kind
              )
                throw new RequestError('proxy')
              return result
            },
            (value) => saved(value.id),
          )
        }}
      >
        <div>
          <strong>
            <bdi>{domain}</bdi>
          </strong>
          <div className="sub">
            {[market.market, market.language, market.device, market.location]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        {body && (body.kind === 'domainSnapshot' || body.kind === 'marketLinks') ? (
          <div className="stack">
            <strong>
              {body.date} · {body.source} · {t(body.origin === 'history' ? 'mkHistory' : 'mkSnapshot')}
            </strong>
            <span>
              {t(body.kind === 'domainSnapshot' ? 'mkTerms' : 'mkLinkCount', {
                count: body.kind === 'domainSnapshot' ? body.rows.length : body.links.length,
              })}{' '}
              · {t(body.partial ? 'mkPartial' : 'mkComplete')}
            </span>
            <p>{t('mkConfirm', { site: site.domain })}</p>
            {problem}
          </div>
        ) : (
          <>
            <div className="feature-row split">
              <FileField
                label={t('mkFile')}
                accept=".json,.csv,.tsv"
                disabled={blocked}
                change={([f]) => {
                  if (f) file(f).catch(() => warn(t('mkInvalid')))
                }}
              />
              <Button variant="link" onClick={() => csvTemplate(marketColumns[kind], kind)}>
                {t('mkTemplate')}
              </Button>
            </div>
            <TextArea
              rows={4}
              label={t('mkPaste')}
              placeholder={marketColumns[kind].join(',')}
              maxLength={marketLimit}
              value={text}
              change={(v) => {
                warn(undefined)
                change(v)
              }}
              disabled={blocked}
            />
            {!json && (
              <>
                <span className="sub">{t(domainFile ? 'mkFormat' : 'mkLinkFormat')}</span>
                <div className="mk-fields">
                  <Field
                    type="text"
                    label={t('mkSource')}
                    maxLength={64}
                    value={source}
                    change={label}
                  />
                  <Field type="date" label={t('mkDate')} value={date} change={stamp} />
                  {domainFile && (
                    <Field type="text" label={t('mkDepth')} maxLength={3} value={depth} change={limit} />
                  )}
                  <Select
                    label={t('mkOrigin')}
                    value={origin}
                    change={select}
                    options={[
                      { value: 'snapshot', label: t('mkSnapshot') },
                      { value: 'history', label: t('mkHistory') },
                    ]}
                  />
                </div>
                <Check label={t('mkIncomplete')} checked={partial} change={mark} />
              </>
            )}
            {invalid && <Notice alert tone="amber" title={invalid} />}
          </>
        )}
        <div className="feature-row split">
          {draft ? (
            <Button
              disabled={blocked}
              onClick={() => {
                clear()
                review(undefined)
              }}
            >
              {t('mkBack')}
            </Button>
          ) : (
            <Button variant="ghost" disabled={blocked} onClick={close}>
              {t('cancel')}
            </Button>
          )}
          {!retryable && (
            <Button
              type="submit"
              variant="plain"
              icon="check"
              disabled={blocked || !text.trim() || (!json && (!date || !source.trim()))}
            >
              {t(draft ? 'mkStore' : 'mkPreview')}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
