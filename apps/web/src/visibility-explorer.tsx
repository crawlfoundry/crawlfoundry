import { useState, type ReactNode } from 'react'
import { Badge, Button, Field, Heading, Icon, Notice, Panel, Select } from '@crawlfoundry/ui'
import { Prompt } from '@crawlfoundry/contracts/documents'
import { usePage, useSessionPage } from './context.ts'
import { translator } from './messages.ts'
import { marketNames } from './keyword-dialogs.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { RequestError } from './api.ts'
import { summary } from './visibility-data.ts'
import { AddPrompt } from './visibility-editor.tsx'
import { useVisibility } from './visibility-query.ts'

type LocaleChoice = Pick<Prompt, 'market' | 'language'>
type Choose = (value: string, locale?: LocaleChoice) => void

function LocaleSelect({
  value,
  change,
}: {
  value: LocaleChoice
  change: (value: LocaleChoice) => void
}) {
  const { t, locale } = usePage()
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const options = marketNames(locale).flatMap(({ value: market, label }) =>
    Prompt.shape.language.options.map((language) => ({
      market,
      language,
      value: market + '-' + language,
      label: label + ' · ' + (languages.of(language) ?? language),
    })),
  )
  return (
    <Select
      label={t('visMarketAndLanguage')}
      value={value.market + '-' + value.language}
      options={options}
      change={(key) => {
        const match = options.find((o) => o.value === key)
        if (match) change({ market: match.market, language: match.language })
      }}
    />
  )
}

function Idea({
  text,
  choose,
  children,
  example = false,
}: {
  text: string
  choose: () => void
  children: ReactNode
  example?: boolean
}) {
  return (
    <Button variant="row" icon={example ? 'search' : undefined} onClick={choose}>
      <span>
        <bdi>{text}</bdi>
        <span className="sub">{children}</span>
      </span>
      <Icon name="next" />
    </Button>
  )
}
function Examples({ choose }: { choose: Choose }) {
  const { t } = useSessionPage()
  return (
    <Panel title={t('visTry')} tools={<span className="sub">{t('visExample')}</span>}>
      <div className="feature-list">
        <Idea example text={t('visBike')} choose={() => choose(t('visBike'))}>
          {t('visAdvice')}
        </Idea>
        <Idea example text={t('visShop')} choose={() => choose(t('visShop'))}>
          {t('visLocal')}
        </Idea>
        <Idea example text={t('visLease')} choose={() => choose(t('visLease'))}>
          {t('visTopic')}
        </Idea>
      </div>
    </Panel>
  )
}

function SampleSuggestions({ choose }: { choose: Choose }) {
  const { t } = useSessionPage()
  return (
    <Panel
      title={t('visWebsiteIdeas')}
      tools={
        <Badge icon="eye" tone="blue">
          {t('msExampleSite')}
        </Badge>
      }
    >
      <div className="feature-list">
        <Idea text={t('visTestBike')} choose={() => choose(t('visTestBike'))}>
          <Badge tone="teal">{t('visTop', { rank: 1 })}</Badge>
          {t('visRankings')}
        </Idea>
        <Idea text={t('visDealer')} choose={() => choose(t('visDealer'))}>
          <Badge tone="amber">{t('visCompetitor')}</Badge>
          {t('visDatabase')}
        </Idea>
        <Idea text={t('visGravel')} choose={() => choose(t('visGravel'))}>
          <Badge tone="teal">{t('visTestSource')}</Badge>
          {t('visMagazine')}
        </Idea>
      </div>
    </Panel>
  )
}

const ideas = { order: 'volume', desc: true, page: 1 } as const
function Suggestions({ choose }: { choose: Choose }) {
  const { t, client, site } = usePage()
  const prompts = useVisibility({ page: 1 })
  const terms = useSiteQuery(['library', ideas], async (signal) => {
    const report = await client.library(ideas, signal)
    if (report.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return report
  })
  return (
    <ResultPanel query={terms}>
      {(data) =>
        data.items.length ? (
          <Panel title={t('visWebsiteIdeas')}>
            <div className="feature-list">
              {data.items.slice(0, 3).map((row) => {
                const text = row.phrase.endsWith('?')
                  ? row.phrase
                  : translator(row.language)('visExampleFrom', { topic: row.phrase })
                const rank = row.position?.organic
                return (
                  <Idea
                    key={row.id}
                    text={text}
                    choose={() => choose(text, { market: row.market, language: row.language })}
                  >
                    {rank !== undefined && rank !== null && (
                      <Badge tone="teal">{t('visTop', { rank })}</Badge>
                    )}
                    {t(rank ? 'visRankings' : 'visDatabase')} · {row.market} ·{' '}
                    {row.language.toUpperCase()}
                  </Idea>
                )
              })}
            </div>
          </Panel>
        ) : (
          <ResultPanel query={prompts}>
            {(report) =>
              report.total || data.total ? (
                <Panel title={t('visWebsiteIdeas')}>
                  <Notice title={t('visEmptyIdeas')} icon="search" />
                </Panel>
              ) : (
                <SampleSuggestions choose={choose} />
              )
            }
          </ResultPanel>
        )
      }
    </ResultPanel>
  )
}

function MatchingPrompts({ text }: { text: string }) {
  const { t, site, openSite } = usePage()
  const query = useVisibility({ page: 1, text })
  return (
    <ResultPanel query={query}>
      {(report) =>
        report.questions.length ? (
          <Panel title={t('visStoredMatches')}>
            <div className="feature-list">
              {report.questions.slice(0, 5).map((q) => {
                const stats = summary(report.observations.filter((o) => o.prompt === q.id))
                return (
                  <Idea
                    key={q.id}
                    text={q.body.text}
                    choose={() => openSite(site, '/ki/prompts', { entry: q.id, origin: 'research' })}
                  >
                    {q.body.brand} · {q.body.market} · {q.body.language.toUpperCase()} ·{' '}
                    {stats.total
                      ? t('visHits', { shown: stats.mentions, total: stats.total })
                      : t('visEmptyAnswers')}
                  </Idea>
                )
              })}
            </div>
          </Panel>
        ) : null
      }
    </ResultPanel>
  )
}

function Explorer({ initial }: { initial?: LocaleChoice }) {
  const { site, t, data } = useSessionPage()
  const [choice, change] = useState<LocaleChoice | undefined>(initial)
  const [value, setValue] = useState('')
  const [adding, setAdding] = useState(false)
  const global = !initial
  const writable = global
    ? data.sites.some((target) => target.canStart && target.modules?.includes('visibility'))
    : site?.canStart
  const phrasing = choice ? translator(choice.language) : t
  const choose: Choose = (text, settings) => {
    setValue(text)
    if (settings && !global) change(settings)
  }
  const text = value.trim()
  const suggestions = !global && site?.modules?.includes('keywords')
  return (
    <div className="stack visibility-report">
      {!global && <Heading title={t('aiExplorer')} subtitle={t('visResearchIntro')} />}
      <div>
        <Panel className="vis-explorer">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (writable) setAdding(true)
            }}
          >
            <Field
              label={t('visInput')}
              placeholder={t('visInputHint')}
              maxLength={1200}
              value={value}
              change={setValue}
            />
            <div className="actions end">
              {choice && <LocaleSelect value={choice} change={change} />}
              {writable && (
                <Button variant={adding ? 'plain' : 'primary'} type="submit">
                  {t('visAdd')}
                </Button>
              )}
            </div>
          </form>
        </Panel>
        <p className="sub vis-hint">{t(global ? 'visPrivacy' : 'visNoCalls')}</p>
      </div>
      <div className={'vis-ideas' + (suggestions ? ' data-columns' : '')}>
        <Examples choose={choose} />
        {suggestions && <Suggestions choose={choose} />}
      </div>
      {text && !global && text.length <= 200 && <MatchingPrompts text={text} />}
      {text && text.length < 250 && !text.includes('?') && (
        <Panel title={t('visQuestionIdeas')} tools={<Badge>{t('visTemplate')}</Badge>}>
          <div className="feature-list">
            {(['visQuestionAdvice', 'visQuestionPrice', 'visQuestionCompare'] as const).map((key) => {
              const question = phrasing(key, { topic: text })
              return (
                <Button key={key} variant="row" icon="plus" onClick={() => setValue(question)}>
                  {question}
                </Button>
              )
            })}
          </div>
        </Panel>
      )}
      {adding && writable && (
        <AddPrompt global={global} text={text} preset={choice} close={() => setAdding(false)} />
      )}
    </div>
  )
}

function SiteExplorer() {
  const { site, t } = usePage()
  const query = useSiteOptions()
  return (
    <ResultPanel query={query}>
      {(settings) =>
        settings.workspaceId === site.workspaceId ? (
          <Explorer initial={{ market: settings.market, language: settings.language }} />
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}
export function PromptExplorer({ global = false }: { global?: boolean }) {
  return global ? <Explorer /> : <SiteExplorer />
}
