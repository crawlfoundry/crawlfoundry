import { useState } from 'react'
import { Button, Dialog, FileField, Notice, TextArea } from '@crawlfoundry/ui'
import {
  areaBytes,
  areaInfo,
  AreaMeasurement,
  areaStats,
  SaveDocument,
} from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { areaTime } from './area-data.ts'
import { RequestError } from './api.ts'
import { useCommand } from './feature-state.tsx'

type Props = { close: () => void; saved: (id: string) => void }

export function AreaImport({ close, saved }: Props) {
  const { site, client, t, locale } = usePage()
  const [text, setText] = useState('')
  const [reading, loading] = useState(false)
  const [warning, warn] = useState<string>()
  const [draft, review] = useState<SaveDocument>()
  const [example, showExample] = useState(false)
  const { pending, run, problem, clear, retryable } = useCommand()
  const blocked = reading || pending
  const body = draft?.body.kind === 'areaMeasurement' ? draft.body : undefined
  const counts = body && areaStats(areaInfo(body), body.domain, 'all')
  const template = {
    kind: 'areaMeasurement',
    domain: site.domain,
    rivals: [],
    market: { engine: 'google', market: 'DE', language: 'de', device: 'mobile', location: '…' },
    phrase: '…',
    observedAt: null,
    source: '…',
    sourceVersion: '…',
    center: { lat: null, lon: null },
    radiusM: null,
    depth: 10,
    points: [
      { lat: null, lon: null, urls: ['…'] },
      { lat: null, lon: null, urls: null },
    ],
  }
  // Each point and the market on one line, so the example fits the window.
  const sample = JSON.stringify(template, null, 2).replace(/\{[^{}[\]]*\}|\[[^{}[\]]*\]/g, (part) =>
    part.replace(/\s+/g, ' '),
  )
  async function load(file: File) {
    setText('')
    warn(undefined)
    if (file.size > areaBytes) return warn(t('arSize'))
    loading(true)
    try {
      setText(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
    } finally {
      loading(false)
    }
  }
  function preview() {
    if (new TextEncoder().encode(text).length > areaBytes) return warn(t('arSize'))
    try {
      const parsed = AreaMeasurement.safeParse(JSON.parse(text))
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path.join('.')
        return warn((field ? t('arField', { field }) + ' ' : '') + t('arInvalid'))
      }
      const data = parsed.data
      if (data.domain !== site.domain || data.observedAt > Date.now())
        return warn(t('arWrongSite', { site: site.domain }))
      const date = new Date(data.observedAt).toISOString().slice(0, 10)
      const title =
        date + ' · ' + data.market.location + ' · ' + Array.from(data.phrase).slice(0, 56).join('')
      review(
        SaveDocument.parse({
          title,
          body: data,
          id: crypto.randomUUID(),
          maximumCents: 0,
          version: null,
        }),
      )
    } catch {
      warn(t('arInvalid'))
    }
  }
  return (
    <Dialog
      title={t('arImport')}
      closeLabel={t('close')}
      close={() => {
        if (!blocked) close()
      }}
      dismissible={!blocked}
    >
      <form
        className="stack ar-import"
        onSubmit={(event) => {
          event.preventDefault()
          if (blocked || retryable) return
          if (!draft) return preview()
          run(async () => {
            const result = await client.save(draft)
            if (
              result.workspaceId !== site.workspaceId ||
              result.id !== draft.id ||
              result.kind !== 'areaMeasurement' ||
              JSON.stringify(result.body) !== JSON.stringify(draft.body)
            )
              throw new RequestError('proxy')
            return result.id
          }, saved)
        }}
      >
        {body && counts ? (
          <>
            <strong>
              <bdi>{body.phrase}</bdi> · <bdi>{body.market.location}</bdi> · {body.radiusM} m
            </strong>
            <div>
              {areaTime(body.observedAt, locale)} · {body.market.market} · {body.market.language} ·{' '}
              {t(body.market.device === 'desktop' ? 'kwDesktop' : 'kwMobile')}
            </div>
            <div>
              {body.source} · {body.sourceVersion} · {t('arDepth', { n: body.depth })}
            </div>
            <div>
              {t('arPlanned', { n: counts.planned })} ·{' '}
              {t('arStatus', {
                done: counts.complete,
                partial: counts.partial,
                missing: counts.missing,
              })}
            </div>
            <p>{t('mkConfirm', { site: site.domain })}</p>
            {problem}
          </>
        ) : example ? (
          <>
            <p className="sub">{t('arTemplateHelp')}</p>
            <pre>{sample}</pre>
          </>
        ) : (
          <>
            <p>
              {t('arFormat')}{' '}
              <Button variant="link" disabled={blocked} onClick={() => showExample(true)}>
                {t('arTemplate')}
              </Button>
            </p>
            <FileField
              label={t('arFile')}
              accept=".json,application/json"
              disabled={blocked}
              change={([file]) => {
                if (file) load(file).catch(() => warn(t('arInvalid')))
              }}
            />
            <TextArea
              rows={6}
              label={t('mkPaste')}
              placeholder="JSON"
              disabled={blocked}
              maxLength={areaBytes + 1}
              value={text}
              change={(value) => {
                setText(value)
                warn(undefined)
              }}
            />
            {warning && <Notice alert tone="amber" title={warning} />}
          </>
        )}
        <div className="feature-row split">
          {draft || example ? (
            <Button
              disabled={blocked}
              onClick={() => {
                clear()
                review(undefined)
                showExample(false)
              }}
            >
              {t('mkBack')}
            </Button>
          ) : (
            <Button variant="ghost" disabled={blocked} onClick={close}>
              {t('cancel')}
            </Button>
          )}
          {!retryable && !example && (
            <Button icon="check" type="submit" disabled={blocked || !text.trim()}>
              {t(draft ? 'mkStore' : 'mkPreview')}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
