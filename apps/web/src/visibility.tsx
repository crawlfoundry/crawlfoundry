import { useState } from 'react'
import { Badge, Button, Dialog, Field, Heading, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  promptLimit,
  type Question,
  type Visibility as Data,
  type VisibilityQuery,
} from '@crawlfoundry/contracts/visibility'
import { usePage } from './context.ts'
import { Pages, RemoveDocument, useSave } from './documents.tsx'
import { ResultPanel } from './feature-state.tsx'
import { AddPrompt } from './visibility-editor.tsx'
import { PromptExplorer } from './visibility-explorer.tsx'
import { campaignKey, sameModel, type Campaign } from './visibility-data.ts'
import { History } from './visibility-history.tsx'
import { useVisibility } from './visibility-query.ts'
import { VisibilityRuns } from './visibility-runs.tsx'
import { ModelTable, PromptTable, TableTools, VisibilityOverview } from './visibility-tables.tsx'

export { PromptExplorer }

function label(value: Campaign) {
  return [value.brand, value.market, value.language.toUpperCase()].join(' · ')
}
function Limit({ data }: { data: Data }) {
  const { t } = usePage()
  return (
    <>
      {data.total > data.questions.length && (
        <span className="sub">{t('visPage', { shown: data.questions.length, total: data.total })}</span>
      )}
      {data.observationsTotal > data.observations.length && (
        <Notice
          tone="amber"
          title={t('visLimited', { shown: data.observations.length, total: data.observationsTotal })}
        />
      )}
    </>
  )
}

function Notes({ tracking = false }: { tracking?: boolean }) {
  const { t } = usePage()
  return (
    <details className="panel vis-notes">
      <summary>{t('visNotes')}</summary>
      <div className="stack compact sub">
        <p>{t('visLogic')}</p>
        <p>{t('visPromptHelp')}</p>
        <p>{t('visPlaceHelp')}</p>
        {tracking && <p>{t('visWeekHelp')}</p>}
        <p>{t('visTrackingHint')}</p>
      </div>
    </details>
  )
}

function PromptDetail({
  question,
  data,
  query,
}: {
  question: Question
  data: Data
  query: VisibilityQuery
}) {
  const { t, site, openSite, search } = usePage()
  const { save, problem, pending } = useSave()
  const [edit, setEdit] = useState(false)
  const [model, select] = useState('')
  const prompt = question.body
  const back = () =>
    openSite(
      site,
      search.origin === 'tracking'
        ? '/ki/tracking'
        : search.origin === 'research'
          ? '/ki/explorer'
          : '/ki/prompts',
    )
  return (
    <div className="stack visibility-report">
      <Heading
        title={t('visQuestion')}
        subtitle={site.domain}
        actions={
          <Button variant="link" icon="left" onClick={back}>
            {t('docBack')}
          </Button>
        }
      />
      <Panel title={<bdi>{prompt.text}</bdi>}>
        <div className="feature-pad stack compact">
          <div className="feature-row split">
            <div className="feature-row">
              <bdi>{label(prompt)}</bdi>
              {prompt.tracked && <Badge tone="teal">{t('visTracked')}</Badge>}
            </div>
            <div className="feature-row">
              {site.canStart && (
                <Button
                  icon="eye"
                  disabled={pending}
                  onClick={() =>
                    save(
                      question.title,
                      { ...prompt, tracked: !prompt.tracked },
                      () => undefined,
                      question,
                    )
                  }
                >
                  {t(prompt.tracked ? 'visStop' : 'visTrack')}
                </Button>
              )}
              {!data.observationsTotal && site.canStart && (
                <Button icon="edit" disabled={pending} onClick={() => setEdit(true)}>
                  {t('visEdit')}
                </Button>
              )}
              {!data.observationsTotal && <RemoveDocument record={question} done={back} />}
            </div>
          </div>
          {problem}
          <span className="sub">{t('visTrackingHint')}</span>
        </div>
      </Panel>
      <VisibilityRuns question={question} />
      <Limit data={data} />
      <History data={data} query={query} model={model} select={select} />
      {!!data.observationsTotal && <span className="sub">{t('visDelete')}</span>}
      {edit && site.canStart && !data.observationsTotal && (
        <AddPrompt question={question} close={() => setEdit(false)} />
      )}
    </div>
  )
}
function Detail({ id }: { id: DocumentId }) {
  const { t } = usePage()
  const query = { prompt: id, page: 1, includeSources: true }
  const result = useVisibility(query)
  return (
    <ResultPanel query={result}>
      {(data) =>
        data.questions[0] ? (
          <PromptDetail question={data.questions[0]} data={data} query={query} />
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}

function CampaignEditor({ close, create }: { close: () => void; create: () => void }) {
  const { t } = usePage()
  const [filter, search] = useState('')
  const [page, go] = useState(1)
  const { save, problem, pending, retryable } = useSave()
  const query = useVisibility({ page, ...(filter.trim() ? { text: filter.trim() } : {}) })
  return (
    <Dialog
      title={t('visManage')}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="stack">
        <p className="sub">{t('visCampaignInfo')}</p>
        <Button variant="primary" icon="plus" onClick={create} disabled={pending || retryable}>
          {t('visAdd')}
        </Button>
        <div className="stack compact">
          <strong>{t('visAddExisting')}</strong>
          <Field
            label={t('visSearch')}
            maxLength={200}
            value={filter}
            disabled={pending || retryable}
            change={(value) => {
              search(value)
              go(1)
            }}
          />
        </div>
        {problem}
        <ResultPanel query={query}>
          {(data) => (
            <>
              <div className="feature-list vis-choices">
                {data.questions.map((q) => (
                  <Button
                    variant="row"
                    key={q.id}
                    disabled={pending || retryable}
                    icon={q.body.tracked ? 'check' : 'plus'}
                    aria-pressed={q.body.tracked}
                    onClick={() =>
                      save(q.title, { ...q.body, tracked: !q.body.tracked }, () => undefined, q)
                    }
                  >
                    <span>
                      <bdi>{q.body.text}</bdi>
                      <span className="sub">{label(q.body)}</span>
                    </span>
                    <span>{t(q.body.tracked ? 'visStop' : 'visTrack')}</span>
                  </Button>
                ))}
                {!data.questions.length && (
                  <Notice title={t(filter ? 'docEmptyFilter' : 'visNone')} icon="bot" />
                )}
              </div>
              <Pages page={page} change={go} limit={promptLimit} total={data.total} />
            </>
          )}
        </ResultPanel>
        <p className="sub">{t('visTrackingHint')}</p>
      </div>
    </Dialog>
  )
}

function EmptyPreview({ tracking, overview }: { tracking: boolean; overview: boolean }) {
  if (overview) return <VisibilityOverview />
  return tracking ? <ModelTable /> : <PromptTable />
}
function NoTracking({ overview, manage }: { overview: boolean; manage: () => void }) {
  const { t, site } = usePage()
  const all = useVisibility({ page: 1 })
  return (
    <ResultPanel query={all}>
      {(data) =>
        data.total ? (
          <Panel>
            <Notice
              title={t('visNoTracking')}
              description={t('visTrackingHint')}
              icon="bot"
              action={
                site.canStart && (
                  <Button icon="eye" onClick={manage}>
                    {t('visStartTracking')}
                  </Button>
                )
              }
            />
          </Panel>
        ) : (
          <EmptyPreview tracking overview={overview} />
        )
      }
    </ResultPanel>
  )
}

function campaignData(data: Data, key: string): Data {
  if (!key) return data
  const questions = data.questions.filter((q) => campaignKey(q.body) === key)
  const ids = new Set(questions.map((q) => q.id))
  const observations = data.observations.filter((o) => ids.has(o.prompt))
  return {
    ...data,
    questions,
    observations,
    total: questions.length,
    observationsTotal:
      data.observations.length < data.observationsTotal ? data.observationsTotal : observations.length,
  }
}

function Entries({
  data,
  query,
  tracking,
  overview,
  choose,
  selected,
  changePage,
}: {
  data: Data
  query: VisibilityQuery
  tracking: boolean
  overview: boolean
  choose: (value: string) => void
  selected: string
  changePage: (n: number) => void
}) {
  const { t } = usePage()
  const [model, select] = useState('')
  const campaigns = new Map(data.questions.map((q) => [campaignKey(q.body), q.body]))
  const key = campaigns.has(selected) ? selected : ''
  const view = campaignData(data, key)
  const pages = <Pages page={query.page} change={changePage} limit={promptLimit} total={data.total} />
  if (overview)
    return (
      <>
        <Limit data={data} />
        <VisibilityOverview data={data} />
        {pages}
        <Notes tracking />
      </>
    )
  return (
    <>
      {!!campaigns.size && (
        <div className="feature-row split vis-campaign">
          <div className="feature-row">
            <strong>{t('visCampaign')}</strong>
            {campaigns.size === 1 && view.questions[0] ? (
              <bdi>{label(view.questions[0].body)}</bdi>
            ) : (
              <Select
                label={t('visCampaign')}
                options={[
                  { value: '', label: t('visCampaigns') },
                  ...[...campaigns].map(([value, body]) => ({ value, label: label(body) })),
                ]}
                value={key}
                change={(value) => {
                  choose(value)
                  select('')
                }}
              />
            )}
          </div>
          <span className="sub">{t('visNoCalls')}</span>
        </div>
      )}
      <Limit data={data} />
      {tracking && !!view.observations.length && (
        <ModelTable data={view} selected={model} choose={(name) => select(name === model ? '' : name)} />
      )}
      <PromptTable
        data={
          model
            ? { ...view, observations: view.observations.filter((o) => sameModel(model, o.model)) }
            : view
        }
        footer={pages}
        tools={
          <TableTools count={view.questions.length}>
            <span className="sub">{model || t('visByPrompt')}</span>
          </TableTools>
        }
      />
      {tracking && !!view.questions.length && (
        <History key={key} data={view} query={query} model={model} select={select} />
      )}
      <Notes tracking={tracking} />
    </>
  )
}

export function VisibilityList({ overview = false }: { overview?: boolean }) {
  const { site, t, path } = usePage()
  const tracking = path === '/ki/tracking'
  const [mode, setMode] = useState<'all' | 'tracked'>(tracking ? 'tracked' : 'all')
  const [page, setPage] = useState(1)
  const [filter, search] = useState('')
  const [campaign, choose] = useState('')
  const [dialog, setDialog] = useState<'create' | 'manage'>()
  const query = {
    page,
    includeSources: true,
    ...(filter.trim() ? { text: filter.trim() } : {}),
    ...(mode === 'tracked' ? { tracked: true } : {}),
  }
  const result = useVisibility(query)
  const questions = result.data?.questions ?? []
  const first = questions[0]?.body
  const single = tracking && first && questions.every((q) => campaignKey(q.body) === campaignKey(first))
  const preset = single ? first : questions.find((q) => campaignKey(q.body) === campaign)?.body
  const empty = !filter.trim() && page === 1 && !result.data?.total
  const reset = (page = 1) => {
    setPage(page)
    choose('')
  }
  const manage = () => setDialog('manage')
  const create = () => setDialog('create')
  const close = () => setDialog(undefined)
  return (
    <div className="stack visibility-report">
      {!overview && (
        <Heading
          title={t(tracking ? 'aiTracking' : 'aiPrompts')}
          subtitle={t(tracking ? 'visTrackerIntro' : 'visPromptIntro')}
          actions={
            site.canStart && (
              <Button
                variant={dialog ? 'plain' : 'primary'}
                icon="plus"
                onClick={tracking ? manage : create}
              >
                {t(tracking ? 'visAddTracking' : 'visAdd')}
              </Button>
            )
          }
        />
      )}
      {!overview && (!empty || (!tracking && mode === 'tracked')) && (
        <div className="feature-row split vis-filters">
          {tracking ? (
            <span className="sub">{t('visTrackInfo')}</span>
          ) : (
            <Segments
              label={t('aiPrompts')}
              value={mode}
              options={[
                { value: 'all', label: t('visFilterAll') },
                { value: 'tracked', label: t('visTracked') },
              ]}
              change={(value) => {
                setMode(value)
                reset()
              }}
            />
          )}
          <Field
            label={t('visSearch')}
            value={filter}
            maxLength={200}
            change={(text) => {
              search(text)
              reset()
            }}
          />
        </div>
      )}
      <ResultPanel query={result}>
        {(data) =>
          empty ? (
            mode === 'tracked' ? (
              <NoTracking overview={overview} manage={manage} />
            ) : (
              <EmptyPreview tracking={tracking} overview={overview} />
            )
          ) : (
            <Entries
              key={JSON.stringify([mode, filter, page])}
              data={data}
              query={query}
              tracking={tracking}
              overview={overview}
              selected={campaign}
              choose={choose}
              changePage={reset}
            />
          )
        }
      </ResultPanel>
      {site.canStart && dialog === 'manage' && <CampaignEditor close={close} create={create} />}
      {site.canStart && dialog === 'create' && (
        <AddPrompt tracked={mode === 'tracked'} preset={preset} close={close} />
      )}
    </div>
  )
}

export function Visibility() {
  const { t, path, search } = usePage()
  if (path === '/ki/explorer') return <PromptExplorer />
  if (path === '/ki/prompts' && search.entry) {
    const id = DocumentId.safeParse(search.entry)
    return id.success ? <Detail id={id.data} /> : <Notice title={t('notAvailable')} />
  }
  return <VisibilityList />
}
