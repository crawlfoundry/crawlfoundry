import { useState } from 'react'
import { Button, Check, Field, FileField, Notice, Select, StepDialog, TextArea } from '@crawlfoundry/ui'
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
  // Reads the entry. Only a complete one leads to the last step.
  function preview(go: () => void) {
    warn(undefined)
    clear()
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
      go()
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
  const place = (
    <div>
      <strong>
        <bdi>{domain}</bdi>
      </strong>
      <div className="sub">
        {[market.market, market.language, market.device, market.location].filter(Boolean).join(' · ')}
      </div>
    </div>
  )
  const trouble = invalid && <Notice alert tone="amber" title={invalid} />
  const check = { label: t('mkPreview'), run: preview }
  return (
    <StepDialog
      title={t(domainFile ? 'mkImport' : 'mkImportLinks')}
      close={close}
      closeLabel={t('close')}
      busy={blocked}
      steps={[
        {
          id: 'data',
          label: t('mkStepData'),
          ready: !!text.trim(),
          content: (
            <div className="stack mk-import">
              {place}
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
              {!json && <span className="sub">{t(domainFile ? 'mkFormat' : 'mkLinkFormat')}</span>}
              {json && trouble}
            </div>
          ),
          ...(json && { next: check }),
        },
        ...(json
          ? []
          : [
              {
                id: 'details',
                label: t('mkStepDetails'),
                ready: !!date && !!source.trim(),
                content: (
                  <div className="stack mk-import">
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
                        <Field
                          type="text"
                          label={t('mkDepth')}
                          maxLength={3}
                          value={depth}
                          change={limit}
                        />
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
                    {trouble}
                  </div>
                ),
                next: check,
              },
            ]),
        {
          id: 'check',
          label: t('mkStepCheck'),
          content: body && (body.kind === 'domainSnapshot' || body.kind === 'marketLinks') && (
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
          ),
        },
      ]}
      finish={{
        label: t('mkStore'),
        icon: 'check',
        ready: !!draft && !retryable,
        quiet: true,
        run: () => {
          if (blocked || retryable || !draft) return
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
        },
      }}
    />
  )
}
