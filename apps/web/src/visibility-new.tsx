import { useRef, useState } from 'react'
import { Button, Dialog, Field, Loading, Segments, Select, StepDialog, TextArea } from '@crawlfoundry/ui'
import { DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import { useSiteOptions } from './site-options.ts'
import { AssistantList, useAssistants, type Assistants } from './visibility-assistants.tsx'
import { BuyButton, measureOrder, PriceLabel, useBuy, type Order } from './visibility-buy.tsx'
import type { Campaign } from './visibility-data.ts'
import { useDefaults, useSchedulePage } from './visibility-measured.ts'
import { nameOf } from './visibility-parts.tsx'
import './visibility-area.css'
import './visibility-work.css'

export type Asked = { text?: string | undefined; preset?: Partial<Campaign> | undefined }

// One question for each line, every one once.
export const questionLines = (text: string) => {
  const seen = new Set<string>()
  return text.split('\n').flatMap((line) => {
    const words = line.trim()
    const key = words.toLowerCase()
    if (!words || seen.has(key)) return []
    seen.add(key)
    return [words]
  })
}

// Which brand in which market the questions are about: as the website is called and set up.
export function useAudience(preset?: Partial<Campaign>) {
  const { client, site } = usePage()
  const options = useSiteOptions()
  const own = useSiteQuery(['visibility-brand'], (signal) => client.ownBrand(signal))
  const [changed, change] = useState<Partial<Campaign>>({})
  const settings = options.data
  const known = own.data?.names[0] ?? own.data?.brands[0]?.brand ?? site.displayName ?? site.domain
  // Field by field, because the place of an exploration carries more than a question may.
  const value: Campaign | undefined =
    settings && (own.data || own.isError)
      ? {
          brand: changed.brand ?? preset?.brand ?? known,
          market: changed.market ?? preset?.market ?? settings.market,
          language: changed.language ?? preset?.language ?? settings.language,
        }
      : undefined
  return {
    value,
    change: (part: Partial<Campaign>) => change({ ...changed, ...part }),
    failed: options.isError ? options : undefined,
  }
}

// The questions as they are ordered or stored. The same line keeps its id, so a repeated send
// stores it once.
export function useDrafts(text: string, audience: Campaign | undefined) {
  const ids = useRef(new Map<string, DocumentId>())
  const lines = questionLines(text)
  const idOf = (line: string) => {
    const known = ids.current.get(line)
    if (known) return known
    const id = DocumentId.parse(crypto.randomUUID())
    ids.current.set(line, id)
    return id
  }
  const drafts = audience
    ? lines.map((line) => ({
        prompt: idOf(line),
        draft: { ...audience, brand: audience.brand.trim(), text: line, tracked: true },
      }))
    : []
  const valid = drafts.every(({ draft }) => Prompt.safeParse({ kind: 'prompt', ...draft }).success)
  return { lines, drafts, valid: valid && lines.length > 0 }
}

// Until something is typed the price is that of one question.
export function useDraftOrder(
  page: VisibilitySchedulePage,
  assistants: Assistants,
  { drafts, valid }: ReturnType<typeof useDrafts>,
  audience: Campaign | undefined,
  example: string,
  done: () => void,
) {
  const placeholder = useRef(DocumentId.parse(crypto.randomUUID()))
  const prompts: Order['prompts'] = valid
    ? drafts
    : audience?.brand.trim()
      ? [{ prompt: placeholder.current, draft: { ...audience, text: example, tracked: true } }]
      : []
  const { providers } = measureOrder(page, assistants.chosen)
  return useBuy(page, [{ prompts, providers }], done)
}

export function useSaveQuestions(done: (first: DocumentId) => void) {
  const { client } = usePage()
  const command = useCommand('visibility-save')
  return {
    ...command,
    save: (drafts: ReturnType<typeof useDrafts>['drafts']) =>
      command.run(
        () =>
          client.changeQuestions({
            action: 'add',
            questions: drafts.map(({ prompt, draft }) => ({ id: prompt, ...draft })),
          }),
        ({ done: stored, same, refused }) => {
          const first = stored[0] ?? same[0] ?? refused[0]?.twin
          if (first) done(first)
        },
      ),
  }
}

export function AudienceFields({
  value,
  change,
}: {
  value: Campaign
  change: (part: Partial<Campaign>) => void
}) {
  const { t, locale } = usePage()
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  return (
    <div className="kv-fields">
      <Field
        label={t('visBrand')}
        type="text"
        maxLength={120}
        value={value.brand}
        change={(brand) => change({ brand })}
      />
      <Select
        label={t('kwMarket')}
        value={value.market}
        options={marketNames(locale)}
        change={(market) => change({ market })}
      />
      <Select
        label={t('kwLanguage')}
        value={value.language}
        options={Prompt.shape.language.options.map((id) => ({
          value: id,
          label: languages.of(id) ?? id,
        }))}
        change={(language) => change({ language })}
      />
    </div>
  )
}

// New questions in two steps: what is asked, and who answers it. One click stores and measures.
export function NewQuestions({
  asked,
  page,
  assistants,
  close,
  done,
}: {
  asked: Asked
  page: VisibilitySchedulePage
  assistants: Assistants
  close: () => void
  done: (first: DocumentId, measured: boolean) => void
}) {
  const { t } = usePage()
  const [text, write] = useState(asked.text ?? '')
  const buys = page.canBuy && page.offers.length > 0
  const [now, choose] = useState(buys)
  const audience = useAudience(asked.preset)
  const drafts = useDrafts(text, audience.value)
  const room = promptLimit - page.questions.length
  const many = drafts.lines.length
  const first = drafts.drafts[0]?.prompt
  const buying = useDraftOrder(page, assistants, drafts, audience.value, t('kvAskExample'), () => {
    if (first) done(first, true)
  })
  const saving = useSaveQuestions((id) => done(id, false))
  const busy = buying.pending || saving.pending
  const measure = now && buys
  return (
    <StepDialog
      title={t('kvNew')}
      closeLabel={t('close')}
      close={close}
      busy={busy}
      settled={!text.trim()}
      wide
      steps={[
        {
          id: 'ask',
          label: t('kvTabQuestions'),
          ready: drafts.valid && many <= room,
          content: (
            <>
              <TextArea
                label={t('kvAsk')}
                placeholder={t('kvAskPlaceholder')}
                value={text}
                rows={6}
                maxLength={60_000}
                required
                invalid={many > room}
                describedBy="kv-ask-note"
                change={write}
              />
              <p id="kv-ask-note" className={many > room ? 'kv-bad' : 'sub'}>
                {many > room
                  ? t('kvAskRoom', { count: room, limit: promptLimit })
                  : many > 1
                    ? t('kvAskCount', { count: many })
                    : t('kvAskLines')}
              </p>
              {audience.failed ? (
                <LoadProblem query={audience.failed} />
              ) : audience.value ? (
                <AudienceFields value={audience.value} change={audience.change} />
              ) : (
                <Loading label={t('loading')} />
              )}
            </>
          ),
        },
        {
          id: 'who',
          label: t('kvAssistants'),
          content: (
            <>
              {buys && (
                <Segments<'now' | 'later'>
                  label={t('kvWhen')}
                  value={now ? 'now' : 'later'}
                  options={[
                    { value: 'now', label: t('kvWhenNow') },
                    { value: 'later', label: t('kvWhenLater') },
                  ]}
                  change={(value) => choose(value === 'now')}
                />
              )}
              <div className="kv-who" data-off={!measure} inert={!measure}>
                <AssistantList page={page} assistants={assistants} />
              </div>
              <p className="sub kv-cost">
                {measure ? (
                  <>
                    {buying.tip && (
                      <>
                        <strong>{buying.tip.title}</strong> {buying.tip.note}{' '}
                      </>
                    )}
                    {t('kvAssistantsNote')}
                  </>
                ) : (
                  t('kvSaveNote')
                )}
              </p>
              {buying.inline ?? saving.problem}
              {measure && buying.refusal && <p className="kv-bad">{buying.refusal}</p>}
            </>
          ),
        },
      ]}
      finish={
        measure
          ? {
              label: (
                <>
                  {t('kvMeasure')}
                  <PriceLabel buying={buying} />
                </>
              ),
              icon: 'refresh',
              ready: drafts.valid && buying.ready,
              run: buying.buy,
            }
          : {
              label: t('save'),
              icon: 'check',
              ready: drafts.valid && !saving.retryable,
              run: () => saving.save(drafts.drafts),
            }
      }
    />
  )
}

// The same window for pages that hold nothing of AI visibility yet.
export function AddQuestions({ asked, close }: { asked: Asked; close: () => void }) {
  const { t, site, openSite } = usePage()
  const page = useSchedulePage()
  const defaults = useDefaults()
  const assistants = useAssistants(defaults)
  if (page.data && defaults.data)
    return (
      <NewQuestions
        asked={asked}
        page={page.data}
        assistants={assistants}
        close={close}
        done={(entry) => {
          close()
          openSite(site, '/ki/prompts', { entry })
        }}
      />
    )
  const failed = [page, defaults].find((query) => query.isError)
  return (
    <Dialog title={t('kvNew')} closeLabel={t('close')} close={close} settled>
      {failed ? <LoadProblem query={failed} /> : <Loading label={t('loading')} />}
    </Dialog>
  )
}

// The card of the empty page: type, and the first measurement is one click away.
export function Composer({
  page,
  assistants,
  open,
}: {
  page: VisibilitySchedulePage
  assistants: Assistants
  // The window with everything else, with what was typed so far.
  open: (asked: Asked) => void
}) {
  const { t, locale, site } = usePage()
  const [text, write] = useState('')
  const audience = useAudience()
  const drafts = useDrafts(text, audience.value)
  const again = () => write('')
  const buying = useDraftOrder(page, assistants, drafts, audience.value, t('kvAskExample'), again)
  const saving = useSaveQuestions(again)
  const buys = page.canBuy && page.offers.length > 0
  const usable = page.offers.filter((offer) => !page.locked.some((app) => app === offer.provider))
  const shown = [
    ...usable.filter((offer) => assistants.chosen.includes(offer.provider)),
    ...usable.filter((offer) => !assistants.chosen.includes(offer.provider)),
  ].slice(0, 4)
  const { value } = audience
  const region = value && new Intl.DisplayNames(locale, { type: 'region' }).of(value.market)
  return (
    <form
      className="kv-composer"
      onSubmit={(event) => {
        event.preventDefault()
        if (!drafts.valid) return
        if (!buys) saving.save(drafts.drafts)
        else if (buying.ready) buying.buy()
      }}
    >
      <TextArea
        label={t('kvAsk')}
        placeholder={t('kvAskPlaceholder')}
        value={text}
        rows={3}
        maxLength={60_000}
        change={write}
      />
      {value && (
        <p className="kv-composer-for">
          <span>
            {t('kvAskFor', { name: value.brand })} · {region}
          </span>
          <Button variant="link" onClick={() => open({ text })}>
            {t('kvChange')}
          </Button>
        </p>
      )}
      <div className="kv-composer-foot">
        <div className="kv-composer-who" role="group" aria-label={t('kvAssistants')}>
          {buys &&
            shown.map(({ provider }) => {
              const on = assistants.chosen.includes(provider)
              return (
                <Button
                  key={provider}
                  variant="ghost"
                  icon={on ? 'check' : 'plus'}
                  aria-pressed={on}
                  className={on ? 'on' : ''}
                  onClick={() => assistants.toggle(provider)}
                >
                  {nameShort(provider)}
                </Button>
              )
            })}
          {buys && usable.length > shown.length && (
            <Button
              variant="ghost"
              icon="more"
              className="icon-only"
              aria-label={t('kvAssistantsMore')}
              title={t('kvAssistantsMore')}
              onClick={() => open({ text })}
            />
          )}
          {!buys && <span className="sub">{t(page.canBuy ? 'vsNoOffers' : 'kvNoBuy')}</span>}
        </div>
        {buys ? (
          <BuyButton buying={buying} label={t('kvMeasure')} submit disabled={!drafts.valid} />
        ) : (
          <Button
            type="submit"
            variant="primary"
            icon={saving.pending ? 'loading' : 'check'}
            disabled={!drafts.valid || saving.pending || saving.retryable || !site.canStart}
          >
            {t('save')}
          </Button>
        )}
      </div>
      {buying.refusal && <p className="kv-bad">{buying.refusal}</p>}
      {audience.failed && <LoadProblem query={audience.failed} />}
      {assistants.problem}
      {saving.problem}
      {buying.trouble}
    </form>
  )
}

const nameShort = (provider: Parameters<typeof nameOf>[0]) =>
  nameOf(provider).replace(/^Google (?=AI )/, '')
