import { useState } from 'react'
import { consentWording } from '@crawlfoundry/contracts/provider-settings'
import {
  Button,
  Check,
  GuideAmount,
  GuideAmounts,
  GuideNote,
  GuideResult,
  LinkPicture,
  Sketch,
  SketchBox,
  SketchGroup,
  SketchHead,
  SketchPush,
} from '@crawlfoundry/ui'
import { marketCommands } from './market-commands.ts'
import { useGuideFields, type GuideAnswer } from './guide-fields.tsx'
import type { GuidePage, GuideStep } from './guide-flow.tsx'
import { Sheet } from './guide-pictures.tsx'
import { Give, say } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import {
  keyPageOf,
  ProviderGuide,
  type ProviderFact,
  type ProviderGuideProps,
} from './provider-guide.tsx'
import { validRate } from './provider-guide-models.tsx'
import type { ProviderAccess } from './provider-setup.tsx'
import {
  cents,
  draftOf,
  providerNames,
  storedDraft,
  wholeEuro,
  type ProviderDraft,
} from './provider-store.ts'

const app = 'Crawl Foundry'
type Edit = Partial<ProviderDraft>

// Changes of one page, stored when it is left.
function usePageEdit({ t, item, kind, save }: ProviderAccess) {
  const [edit, setEdit] = useState<Edit>({})
  const [answer, setAnswer] = useState<GuideAnswer>()
  const entered = Object.keys(edit).length > 0
  return {
    edit,
    draft: { ...storedDraft(kind, item), ...edit },
    entered,
    answer,
    change: (next: Edit) => {
      setEdit({ ...edit, ...next })
      setAnswer(undefined)
    },
    refuse: (label: Label) => {
      setAnswer({ state: 'bad', say: <strong>{t(label)}</strong> })
      return false
    },
    keep: async (all: Edit) => {
      const result = await save(all)
      // Stored is stored, also while the account itself still lacks something.
      const done = result.state !== 'bad' || !!result.reason
      setAnswer(done ? undefined : result)
      if (done) setEdit({})
      return done
    },
    result: answer && <GuideResult state={answer.state}>{answer.say}</GuideResult>,
  }
}

const areas = [
  ['keywords', 'gvAreaKeywords', 'gvShowKeywords'],
  ['domains', 'gvAreaDomains', 'gvShowDomains'],
  ['links', 'gvAreaLinks', 'gvShowLinks'],
  ['aiSearch', 'gvAreaAi', 'gvShowAi'],
] as const satisfies readonly (readonly [keyof ProviderDraft, Label, Label])[]
const rowCount = (value: string) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 1000

// Which data may be bought at all.
function useAreas(access: ProviderAccess) {
  const { t, on } = access
  const { draft, entered, change, keep, refuse, result } = usePageEdit(access)
  const [details, setDetails] = useState(false)
  const used = areas.filter(([area]) => draft[area])
  const names = used.map(([, label]) => t(label)).join(', ')
  async function run() {
    if (!used.length) return refuse('gvAreasNone')
    if ((draft.domains && !rowCount(draft.domainRows)) || (draft.links && !rowCount(draft.linkRows))) {
      setDetails(true)
      return refuse('gvRowsWrong')
    }
    const { keywords, domains, links, aiSearch, domainRows, linkRows } = draft
    return entered ? keep({ keywords, domains, links, aiSearch, domainRows, linkRows }) : true
  }
  const page: GuidePage = {
    title: t('gvAreasTitle'),
    why: t('gvAreasWhy'),
    changed: t('gvAreasWhy'),
    entered,
    before: { run },
    picture: () => (
      <Sheet title={t('gvAreasSheet')}>
        <ul className="guide-shows">
          {areas.map(([area, label, shows]) => (
            <li key={area} data-off={!draft[area] || undefined}>
              <strong>{t(label)}</strong>
              <span>{t(shows)}</span>
            </li>
          ))}
        </ul>
      </Sheet>
    ),
    body: () => (
      <>
        <div className="guide-switches">
          {areas.map(([area, label]) => (
            <Check
              key={area}
              label={t(label)}
              checked={draft[area]}
              change={(checked) => change({ [area]: checked })}
            />
          ))}
        </div>
        {details ? (
          <GuideAmounts>
            <GuideAmount
              label={t('gvRows')}
              before={t('gvRows')}
              inputMode="numeric"
              maxLength={4}
              value={draft.domainRows}
              invalid={draft.domains && !rowCount(draft.domainRows)}
              onChange={(event) => change({ domainRows: event.target.value })}
            />
            <GuideAmount
              label={t('gvLinkRows')}
              before={t('gvLinkRows')}
              inputMode="numeric"
              maxLength={4}
              value={draft.linkRows}
              invalid={draft.links && !rowCount(draft.linkRows)}
              onChange={(event) => change({ linkRows: event.target.value })}
            />
          </GuideAmounts>
        ) : (
          <Button className="guide-more" variant="ghost" onClick={() => setDetails(true)}>
            {t('gvDetails')}
          </Button>
        )}
        {result}
      </>
    ),
  }
  return {
    step: (changing: boolean): GuideStep => ({
      id: 'areas',
      label: t('gvAreas'),
      done: on && !changing,
      pages: [page],
    }),
    fact: { id: 'areas', label: t('gvAreas'), value: names, act: true },
  }
}

// Whether connected programs may read and buy here. The sentence is what the agreement keeps.
function usePrograms({ t, locale, kind, on, allowed, allow }: ProviderAccess) {
  const [choice, setChoice] = useState<boolean>()
  const [answer, setAnswer] = useState<GuideAnswer>()
  const wanted = choice ?? allowed === true
  const wording = consentWording(locale, kind === 'seranking' ? kind : undefined)
  const page: GuidePage = {
    title: t('gvProgramsTitle'),
    why: t('gvProgramsWhy'),
    changed: t('gvProgramsWhy'),
    entered: wanted !== (allowed === true),
    before: {
      run: async () => {
        if (wanted === allowed) return true
        const result = await allow(wanted)
        setAnswer(result.state === 'bad' ? result : undefined)
        if (result.state !== 'bad') setChoice(undefined)
        return result.state !== 'bad'
      },
    },
    picture: () => <LinkPicture icon="bot" state={wanted ? 'ok' : 'open'} />,
    body: () => (
      <>
        <div className="guide-consent">
          <Check
            label={wording.allow}
            note={wording.confirm}
            checked={wanted}
            change={(next) => {
              setChoice(next)
              setAnswer(undefined)
            }}
          />
        </div>
        {answer && <GuideResult state={answer.state}>{answer.say}</GuideResult>}
      </>
    ),
  }
  return {
    // Connect and Cloud have an agreement of their own.
    asked: allowed !== undefined,
    step: (changing: boolean): GuideStep => ({
      id: 'programs',
      label: t('gvPrograms'),
      done: (allowed === true || on) && !changing,
      pages: [page],
    }),
    fact: {
      id: 'programs',
      label: t('gvPrograms'),
      value: t(allowed ? 'gvProgramsYes' : 'gvProgramsNo'),
      act: true,
    },
  }
}

// How much may be bought. Above zero the account is switched on.
function useLimits(access: ProviderAccess) {
  const { t, locale, kind, name, item, on } = access
  const { edit, draft, entered, answer, change, keep, refuse, result } = usePageEdit(access)
  const [details, setDetails] = useState(false)
  const second = kind === 'seranking'
  // Switched off or new, sensible limits stand there.
  const usual = draftOf(kind, item)
  const values = {
    day: edit.day ?? usual.day,
    month: edit.month ?? usual.month,
  }
  async function run() {
    if (cents(values.day) <= 0 || cents(values.month) <= 0) return refuse('gvAmountWrong')
    if (!validRate(draft.rate)) {
      setDetails(true)
      return refuse(second ? 'gvUnitWrong' : 'gvRateWrong')
    }
    return keep({ ...values, rate: draft.rate })
  }
  const wrong = answer?.state === 'bad'
  const usage = [
    ['gvLimitsToday', item?.usage.dayCents ?? 0, values.day],
    ['gvLimitsMonth', item?.usage.monthCents ?? 0, values.month],
  ] as const
  const page = (changing: boolean): GuidePage => ({
    title: t('gvLimitsTitle'),
    why: t('gvLimitsWhy'),
    changed: t('gvLimitsWhy'),
    entered,
    before: { label: t(changing ? 'gvApply' : 'gdSwitchOn'), run },
    picture: () => (
      <Sheet title={t('gvLimitsSheet', { name })}>
        {usage.map(([label, used, limit]) => (
          <div key={label} className="guide-usage">
            <span>{t(label)}</span>
            <span>{t('gvLimitsOf', { used: euro(used, locale), limit: wholeEuro(limit, locale) })}</span>
            <progress
              value={Math.min(used, Math.max(cents(limit), 1))}
              max={Math.max(cents(limit), 1)}
            />
          </div>
        ))}
      </Sheet>
    ),
    body: () => (
      <>
        <GuideAmounts>
          <GuideAmount
            label={t('gvDayField')}
            before={t('gvLimitDay')}
            unit="€"
            value={values.day}
            invalid={wrong && cents(values.day) <= 0}
            onChange={(event) => change({ day: event.target.value })}
          />
          <GuideAmount
            label={t('gvMonthField')}
            before={t('gvLimitMonth')}
            unit="€"
            value={values.month}
            invalid={wrong && cents(values.month) <= 0}
            onChange={(event) => change({ month: event.target.value })}
          />
          {details && (
            <GuideAmount
              label={t(second ? 'prvUnitPrice' : 'prvRate')}
              before={t(second ? 'gvUnitPrice' : 'gvDollar')}
              unit="€"
              value={locale === 'de' ? draft.rate.replace('.', ',') : draft.rate}
              invalid={wrong && !validRate(draft.rate)}
              onChange={(event) => change({ rate: event.target.value })}
            />
          )}
        </GuideAmounts>
        {!details && (
          <Button className="guide-more" variant="ghost" onClick={() => setDetails(true)}>
            {t('gvDetails')}
          </Button>
        )}
        {result}
      </>
    ),
  })
  return {
    step: (changing: boolean): GuideStep => ({
      id: 'limits',
      label: t('gvLimits'),
      done: on && !changing,
      pages: [page(changing)],
    }),
    fact: {
      id: 'limits',
      label: t('gvLimits'),
      value: on
        ? t('gvLimitsFact', {
            day: wholeEuro(usual.day, locale),
            month: wholeEuro(usual.month, locale),
          })
        : t('gvNotOn'),
      act: true,
    },
  }
}

// The two suppliers of SEO data: access, what may be bought, whether programs may and how much.
export function MarketGuide(props: ProviderGuideProps) {
  const { access } = props
  const { t, kind, name, host, address, item, settings, save, test, keyed, keyFact } = access
  const second = kind === 'seranking'
  const title = t(providerNames[kind])
  const part = {
    areas: useAreas(access),
    programs: usePrograms(access),
    limits: useLimits(access),
  }
  const fields = useGuideFields(
    second
      ? [{ id: 'key', label: t('gdKeyHere'), stored: item?.hint }]
      : [
          {
            id: 'login',
            label: t('prvLogin'),
            secret: false,
            keep: true,
            stored: storedDraft(kind, item).login || undefined,
          },
          { id: 'key', label: t('prvPassword'), stored: item?.hint },
        ],
    ({ login, key }) => (key ? save(login ? { login } : {}, key) : test()),
  )
  const pagesOf = (changing: boolean, remove: () => void): GuidePage[] => [
    {
      title: t(second ? 'gvKeyAt' : 'gvForseoTitle', { name }),
      why: t(second ? 'gvPaysDirect' : 'gvForseoWhy', { name }),
      todo: [
        { open: t('gvOpen', { name }), href: address },
        ...(second
          ? [
              say(t('gvRankingCreate'), { name: <Give key="name" value={app} /> }),
              say(t('gvRankingTable')),
            ]
          : [say(t('gvForseoLogin')), say(t('gvForseoSend'))]),
      ],
      picture: (first) => (
        <Sketch host={host} first={first}>
          {second ? (
            <>
              <SketchHead title="API">
                <SketchPush n={first + 1} icon="plus">
                  API key
                </SketchPush>
              </SketchHead>
              <SketchGroup n={first + 2}>
                <strong>API Keys</strong>
                <SketchBox label={app} value="••••••••••••" copy />
              </SketchGroup>
            </>
          ) : (
            <>
              <SketchHead title="API Access" />
              <SketchGroup n={first + 1}>
                <SketchBox label="API login" value="name@example.com" copy />
              </SketchGroup>
              <SketchGroup n={first + 2}>
                <SketchBox label="API password" value="••••••••••••" />
                <span className="guide-mail">Send by e-mail</span>
              </SketchGroup>
            </>
          )}
        </Sketch>
      ),
    },
    {
      ...keyPageOf(access, fields, { changing, remove, hint: t('gvFree') }),
      title: t(second ? 'gvKeyPaste' : 'gvForseoPaste'),
      why: t('gvPaysDirect', { name }),
      todo: [t(second ? 'gdKeyCopy' : 'gvForseoCopy')],
      picture: (first) => (
        <Sketch host={host}>
          <SketchHead title={second ? 'API Keys' : 'API Access'} />
          <SketchGroup n={first}>
            {second ? (
              <SketchBox label={app} value="••••••••••••" copy />
            ) : (
              <>
                <SketchBox label="API login" value="name@example.com" copy />
                <SketchBox label="API password" value="••••••••••••" copy />
              </>
            )}
          </SketchGroup>
        </Sketch>
      ),
    },
  ]
  // The supplier may be ready while the service that buys from it is not running.
  const market = second || settings.market === 'ready' ? undefined : settings.market
  const facts: ProviderFact[] = [
    { ...keyFact, act: true },
    ...(second ? [] : [part.areas.fact]),
    ...(part.programs.asked ? [part.programs.fact] : []),
    part.limits.fact,
  ]
  return (
    <ProviderGuide
      {...props}
      icon="trend"
      title={title}
      steps={(changing, remove) => [
        {
          id: 'key',
          label: t(second ? 'payKey' : 'prvKey'),
          done: keyed && changing !== 'key',
          pages: pagesOf(changing === 'key', remove),
        },
        ...(second ? [] : [part.areas.step(changing === 'areas')]),
        ...(part.programs.asked ? [part.programs.step(changing === 'programs')] : []),
        part.limits.step(changing === 'limits'),
      ]}
      facts={facts}
      done={{ title: t('gvDataDone', { name }), why: t('gvDataDoneWhy') }}
      off={{ why: 'gvOffData', rests: true }}
      notice={
        market && (
          <GuideNote action={<Give value={marketCommands[market]} words={t('gvCommand')} />}>
            {t('adMarketDown')}
          </GuideNote>
        )
      }
    />
  )
}
