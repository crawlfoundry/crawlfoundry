import { useEffect, useRef, useState, type ReactNode } from 'react'
import { briefDocument, briefLength } from '@crawlfoundry/contracts/company'
import { firstChars } from '@crawlfoundry/contracts/whitespace'
import type { ModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  Button,
  Field,
  FileField,
  Icon,
  Notice,
  Segments,
  TextArea,
  useReviewed,
} from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { AgentProblem } from './agent-problem.tsx'
import type { SetupDraft } from './agents-draft.ts'
import { GooglePrice } from './order-money.tsx'
import { personalPrice } from './ai-payer-api.ts'
import { AiTextRow, useAiText } from './ai-text.tsx'
import { connectTextPrice, euro, textConsent } from './agents-labels.ts'
import { sourceTypes } from './knowledge-source.ts'
import { BriefFiles, useBriefFile } from './agents-setup-parts.tsx'
import { useCompanyBrief, type BriefPaid, type BriefText } from './company-profile-api.ts'
import type { Label } from './messages.ts'

type Change = (patch: Partial<SetupDraft>) => void
type Way = 'address' | 'file' | 'text'
// A slow model never keeps the person from writing.
const patience = 45_000
const trouble = {
  little: 'abNothing',
  unreachable: 'abUnreachable',
  failed: 'abFailed',
  model_price: 'aiModelPrice',
} as const satisfies Record<Exclude<BriefText['status'], 'ready' | 'open'>, Label>

// The text a person sees, wherever it comes from. Their own words win.
export function useBrief({
  enabled,
  held,
  selection,
  draft,
  change,
}: {
  enabled: boolean
  // Confirmed already. The server has nothing more to offer.
  held: boolean
  selection: ModelSelection | null
  draft: SetupDraft
  change: Change
}) {
  const [busy, work] = useState(false)
  const reread = useRef<() => unknown>(() => {})
  const ai = useAiText({ enabled: enabled && !held, busy, changed: () => reread.current() })
  const server = useCompanyBrief(enabled && !held, selection, ai.payWith)
  useEffect(() => {
    reread.current = server.refresh
  })
  const [slow, giveUp] = useState(false)
  const waiting = server.loading
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => giveUp(true), patience)
    return () => clearTimeout(timer)
  }, [waiting])
  const [id] = useState(() => crypto.randomUUID() as string)
  const own = enabled ? draft.brief : undefined
  const text = own?.text ?? server.text ?? ''
  return {
    ...server,
    ...{ ai, busy, work },
    // While the own AI cannot write, an offer of anything else is not used by itself.
    offer: ai.stuck ? undefined : server.offer,
    loading: waiting && !slow && !own,
    // There is something to read, so the field stays although it is emptied.
    filled: server.text !== undefined || own?.found === true,
    id: own?.id ?? id,
    text,
    edited: !!own,
    change: (next: string, found?: boolean) =>
      change({
        brief: {
          id: own?.id ?? id,
          text: next,
          ...((found || own?.found) && { found: true as const }),
        },
      }),
  }
}
export type Brief = ReturnType<typeof useBrief>

export function CompanyBrief({
  brief,
  draft,
  change,
  disabled,
}: {
  brief: Brief
  draft: SetupDraft
  change: Change
  disabled: boolean
}) {
  const page = usePage()
  const { t, locale, site } = page
  const { offer, text, filled, ai } = brief
  const [more, showMore] = useState(false)
  const [problem, setProblem] = useState<Label>()
  const [now, setPaid] = useState<BriefPaid>()
  const paid = now ?? brief.paid
  const [key, setKey] = useState(() => crypto.randomUUID() as string)
  const command = useCommand('company-brief')
  // Somebody may write on while a page or file is summarized. Both texts stay.
  const words = useRef(text)
  useEffect(() => {
    words.current = text
  })
  const most = offer?.planStamp
    ? personalPrice(page, offer)
    : offer?.connect
      ? connectTextPrice(t, locale, offer.connect)
      : offer && t('abMaximum', { price: euro(locale, offer.maximumCents) })
  const short = offer?.balance === 'short'
  const price = short ? most + '. ' + t('abShort') : most
  const shown = <GooglePrice invoice={offer?.google}>{price}</GooglePrice>
  const name = { site: site.domain }
  const reload = () => void brief.refresh().catch(() => undefined)
  function fetchText(source: Parameters<Brief['write']>[0]['source']) {
    if (!offer) return
    setProblem(undefined)
    const { maximumCents } = offer
    ai.begin()
    command.run(
      () =>
        brief
          .write({
            automatic: false,
            maximumCents,
            way: offer.way,
            planStamp: offer.planStamp,
            ...(ai.payWith && { payWith: ai.payWith }),
            request: key,
            source,
            ...(offer.connect && textConsent(offer.connect)),
          })
          .finally(() => {
            if (offer.connect) reload()
            return ai.ended()
          }),
      (result) => {
        setKey(crypto.randomUUID())
        if (result.status === 'open') return setPaid(undefined)
        setPaid(result.paid)
        if (result.status === 'model_price' && !offer.connect) reload()
        if (result.status !== 'ready') return setProblem(trouble[result.status])
        const both = [words.current.trim(), result.text].filter(Boolean).join('\n\n')
        brief.change(firstChars(both, briefLength), true)
        showMore(false)
      },
    )
  }
  const writing = command.busy || brief.paid?.open === true
  const { work } = brief
  useEffect(() => work(writing), [writing])
  const cost = paid && (
    <span className="sub">
      {t(paid.exact ? 'abPaid' : 'abPaidMost', { price: euro(locale, paid.cents) })}
    </span>
  )
  const source = (
    <>
      <BriefSource
        brief={brief}
        price={price}
        short={short}
        busy={command.busy}
        disabled={disabled}
        draft={draft}
        change={change}
        fetchText={fetchText}
      />
      {cost}
    </>
  )
  const sources = more ? (
    source
  ) : (
    <div className="ab-get">
      <Button variant="link" disabled={disabled} onClick={() => showMore(true)}>
        {t('abMore')}
      </Button>
      {cost}
    </div>
  )
  let body: ReactNode
  if (brief.loading)
    body = (
      <div className="ab-load" role="status">
        <Icon name="loading" />
        <div>
          <strong>{t('abReading', name)}</strong>
          <span className="sub">{t('abReadingHint')}</span>
          {price && <span className="sub">{shown}</span>}
        </div>
      </div>
    )
  else if (brief.paid?.open && !filled) body = cost
  else if (filled)
    body = (
      <>
        <TextArea
          label={t('abText')}
          rows={5}
          maxLength={briefLength}
          disabled={disabled || command.busy}
          value={text}
          change={brief.change}
        />
        <BriefFiles draft={draft} change={change} disabled={disabled} />
        {sources}
      </>
    )
  else {
    // The website was not read yet, because that costs more than a small amount.
    const waits = offer?.stored && !offer.automatic
    const lead = waits
      ? 'abOffer'
      : !site.latest
        ? 'abAudit'
        : offer || brief.tried
          ? 'abLittle'
          : 'abLater'
    body = (
      <>
        <p>{t(lead, name)}</p>
        {waits && (
          <div className="ab-get">
            <Button
              review={price}
              icon={command.busy ? 'loading' : 'search'}
              disabled={disabled || command.busy || short}
              onClick={() => fetchText({ kind: 'stored' })}
            >
              {t(brief.offer?.connect ? 'abBuy' : 'abFetch')}
            </Button>
            <span className="sub">{shown}</span>
          </div>
        )}
        <BriefFiles draft={draft} change={change} disabled={disabled} />
        {waits ? sources : source}
      </>
    )
  }
  return (
    <section className="stack compact ab-brief">
      <h3 className="as-title">{t('abTitle')}</h3>
      <AiTextRow ai={ai} busy={writing} failed={problem === 'abFailed'} />
      {brief.paid?.open && <p role="status">{t('abOpen')}</p>}
      {body}
      {problem && (problem === 'aiModelPrice' || !ai.failed) && (
        <Notice alert tone="amber" title={t(problem)} />
      )}
      <AgentProblem error={brief.error} retry={reload} />
      <AgentProblem error={command.error} />
    </section>
  )
}

function BriefSource({
  brief,
  price,
  short,
  busy,
  disabled,
  draft,
  change,
  fetchText,
}: {
  brief: Brief
  price: string | undefined
  short: boolean
  busy: boolean
  disabled: boolean
  draft: SetupDraft
  change: Change
  fetchText: (source: Parameters<Brief['write']>[0]['source']) => void
}) {
  const { t } = usePage()
  const order = t(brief.offer?.connect ? 'abBuy' : 'abFetch')
  const shown = <GooglePrice invoice={brief.offer?.google}>{price}</GooglePrice>
  const address = brief.offer?.address === true
  const [way, choose] = useState<Way>(brief.edited || !address ? 'text' : 'address')
  const [url, setUrl] = useState('')
  const reviewed = useReviewed(way === 'address' && !short ? price : undefined)
  const file = useBriefFile(draft, change)
  // The document is kept in any case. Without a text it also fills the field.
  const fills = brief.offer && !brief.text.trim()
  // Reading a PDF or Word file never orders a summary.
  const automatic = fills && brief.offer?.automatic && !brief.offer.balance
  const last = draft.files.at(-1)
  const waits = fills && (!automatic || /\.(pdf|docx)$/i.test(last?.origin ?? '')) ? last : undefined
  const read = (content: string) =>
    fetchText({ kind: 'document', text: firstChars(content, briefDocument) })
  const options: { value: Way; label: string }[] = [
    ...(address ? [{ value: 'address' as const, label: t('abPage') }] : []),
    { value: 'file', label: t('abFile') },
    { value: 'text', label: t('abOwn') },
  ]
  return (
    <div className="ab-source">
      <Segments label={t('abSource')} value={way} change={choose} options={options} />
      {way === 'address' && address && (
        <form
          className="ab-address"
          onSubmit={(event) => {
            event.preventDefault()
            if (reviewed) fetchText({ kind: 'address', url: url.trim() })
          }}
        >
          <Field
            label={t('abAddress')}
            type="text"
            maxLength={900}
            placeholder="https://"
            disabled={disabled || busy}
            value={url}
            change={setUrl}
          />
          <Button
            review={price}
            type="submit"
            icon={busy ? 'loading' : 'search'}
            disabled={disabled || busy || short || !url.trim()}
          >
            {order}
          </Button>
          <span className="sub">{shown}</span>
        </form>
      )}
      {way === 'file' && (
        <div className="as-upload">
          <FileField
            label={t('abChoose')}
            accept={sourceTypes}
            disabled={disabled || busy || file.busy}
            change={([chosen]) => {
              if (chosen)
                file.load(chosen, automatic && /\.(txt|md)$/i.test(chosen.name) ? read : undefined)
            }}
          />
          <span className="sub">
            {t('agFileHint')}
            {automatic && !waits && <> {shown}.</>}
          </span>
          {waits && !file.busy && !file.problem && (
            <div className="ab-get">
              <Button
                review={price}
                icon={busy ? 'loading' : 'search'}
                disabled={disabled || busy || short}
                onClick={() => read(waits.content)}
              >
                {order}
              </Button>
              <span className="sub">{shown}</span>
            </div>
          )}
        </div>
      )}
      {file.problem}
      {way === 'text' &&
        (brief.filled ? (
          <p className="sub">{t('abWrite')}</p>
        ) : (
          <TextArea
            label={t('abAsk')}
            rows={4}
            maxLength={briefLength}
            disabled={disabled}
            value={brief.text}
            change={brief.change}
            placeholder={t('abAskHint')}
          />
        ))}
    </div>
  )
}
