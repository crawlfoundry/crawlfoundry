import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Prompt } from '@crawlfoundry/contracts/documents'
import { Badge, Button, Field, Icon, Notice, Panel, Select } from '@crawlfoundry/ui'
import { RequestError, workspaceApi } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { SelectedWebsite } from './destination.tsx'
import { ResultPanel } from './feature-state.tsx'
import { AddPrompt } from './visibility-editor.tsx'
import { brandReport, type BrandReport } from './brand-check-data.ts'

const canCheck = (site: WorkspaceOverview) => site.modules?.includes('visibility')

// Brand names of the user's own websites, so the first check needs no typing.
function Ideas({ choose }: { choose: (value: string) => void }) {
  const { t, data } = useSessionPage()
  const sites = data.sites.filter(canCheck)
  const brands = [
    ...new Map(
      sites.map((site) => {
        const name = site.displayName ?? site.organization
        return [name.toLowerCase(), { name, domain: site.domain }] as const
      }),
    ).values(),
  ].slice(0, 3)
  const hint = (
    <Notice
      title={t('bcDifferent')}
      icon="bot"
      description={t(sites.length ? 'bcSelectHint' : 'bcNoSite')}
    />
  )
  if (!brands.length) return <Panel title={t('bcSource')}>{hint}</Panel>
  return (
    <div className="vis-ideas data-columns bc-ideas">
      <Panel title={t('bcSites')}>
        <div className="feature-list">
          {brands.map(({ name, domain }) => (
            <Button key={name} icon="search" variant="row" onClick={() => choose(name)}>
              <span>
                <bdi>{name}</bdi>
                <span className="sub">
                  <bdi>{domain}</bdi>
                </span>
              </span>
              <Icon name="next" />
            </Button>
          ))}
        </div>
      </Panel>
      <Panel title={t('bcSource')}>{hint}</Panel>
    </div>
  )
}

function Measurements({ report, site }: { report: BrandReport; site: WorkspaceOverview }) {
  const { t, locale, openSite } = useSessionPage()
  const partial = report.promptTotal > report.prompts || report.rowTotal > report.rows
  return (
    <Panel
      className="bc-report"
      title={t('bcModelMentions')}
      tools={
        <span className="sub">
          {t('visStored')} · <bdi>{site.domain}</bdi>
        </span>
      }
    >
      {report.promptTotal > report.prompts && (
        <Notice
          tone="amber"
          title={t('visPage', { shown: report.prompts, total: report.promptTotal })}
        />
      )}
      {report.rowTotal > report.rows && (
        <Notice tone="amber" title={t('visLimited', { shown: report.rows, total: report.rowTotal })} />
      )}
      {report.models.length ? (
        <>
          {report.models.map((row) => (
            <details key={row.name}>
              <summary>
                <bdi>{row.name}</bdi>
                <meter min={0} max={row.total} value={row.mentions} aria-hidden="true" />
                <span>{t('bcRatio', { shown: row.mentions, total: row.total })}</span>
                <strong>
                  {(row.mentions / row.total).toLocaleString(locale, {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  })}
                </strong>
              </summary>
              <div className="feature-list">
                {row.evidence.map(({ prompt, answer }) => (
                  <div className="bc-answer" key={answer.id}>
                    <div className="stack compact">
                      <strong>
                        <bdi>{prompt.body.text}</bdi>
                      </strong>
                      <div className="sub">
                        {prompt.body.market} · {prompt.body.language.toUpperCase()} ·{' '}
                        {displayDate(answer.observedAt, locale)}
                      </div>
                      <div className="feature-row">
                        <Badge tone={answer.mentioned ? 'teal' : 'neutral'}>
                          {t(answer.mentioned ? 'visYes' : 'visNo')}
                        </Badge>
                        <Badge tone={answer.cited ? 'teal' : 'neutral'}>
                          {t(answer.cited ? 'visCited' : 'visNotCited')}
                        </Badge>
                        <span className="sub">
                          {t('visCitations')} {answer.citations} · {t('visSources')} {answer.sources}
                        </span>
                      </div>
                    </div>
                    <Button
                      variant="link"
                      onClick={() => openSite(site, '/ki/prompts', { entry: prompt.id })}
                    >
                      {t('bcEvidence')}
                      <Icon name="next" />
                    </Button>
                  </div>
                ))}
              </div>
            </details>
          ))}
          <p className="sub bc-note">{t('bcBasis')}</p>
        </>
      ) : (
        <Notice icon="bot" title={t('bcNone')} description={t(partial ? 'bcExcerpt' : 'bcMissing')} />
      )}
    </Panel>
  )
}

// The check of one chosen website. Its actions stand in the selection card, so
// no button row floats between the cards.
function SiteCheck({
  brand,
  site,
  selection,
}: {
  brand: string
  site: WorkspaceOverview
  selection: ReactNode
}) {
  const { t, generation, data, openSite } = useSessionPage()
  const [draft, setDraft] = useState(false)
  const query = useQuery({
    queryKey: ['brand-check', generation, site.workspaceId, site.accessRevision, site.revision, brand],
    enabled: false,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const stored = await workspaceApi(data.identity.session, site).visibility(
        { page: 1, brand },
        signal,
      )
      const result = brandReport(stored, site.workspaceId, brand)
      if (!result) throw new RequestError('proxy')
      return result
    },
  })
  return (
    <>
      <Panel className="bc-selection">
        {selection}
        <div className="feature-row bc-options">
          <Button
            variant={draft ? 'plain' : 'primary'}
            icon={query.isFetching ? 'loading' : 'checked'}
            disabled={query.isFetching}
            onClick={() => {
              query.refetch().catch(() => undefined)
            }}
          >
            {t('bcSaved')}
          </Button>
          {site.canStart && (
            <Button icon="plus" onClick={() => setDraft(true)}>
              {t('bcDraft')}
            </Button>
          )}
          <Button variant="link" onClick={() => openSite(site, '/ki/prompts')}>
            {t('bcExisting')}
          </Button>
        </div>
      </Panel>
      {(query.isFetching || query.isFetchedAfterMount) && (
        <ResultPanel query={query}>
          {(report) => <Measurements site={site} report={report} />}
        </ResultPanel>
      )}
      {site.canStart && draft && (
        <SelectedWebsite site={site}>
          <AddPrompt preset={{ brand }} close={() => setDraft(false)} />
        </SelectedWebsite>
      )}
    </>
  )
}

function Sources({ brand }: { brand: string }) {
  const { data, t, generation, go } = useSessionPage()
  const sites = data.sites.filter(canCheck)
  const [choice, choose] = useState<Pick<WorkspaceOverview, 'workspaceId' | 'accessRevision'>>()
  const selected = sites.find(
    (site) => site.workspaceId === choice?.workspaceId && site.accessRevision === choice.accessRevision,
  )
  const selection = (
    <>
      <div className="feature-row split">
        <h2>
          <bdi>{brand}</bdi>
        </h2>
        {sites.length > 0 && <span className="sub">{t(selected ? 'bcLocal' : 'bcSelectHint')}</span>}
      </div>
      {sites.length ? (
        <div className="feature-row">
          <strong>{t('bcSource')}</strong>
          <Select
            label={t('bcChoose')}
            value={selected?.workspaceId ?? ''}
            options={[
              { value: '', label: t('bcChoose') },
              ...sites.map((site) => ({
                value: site.workspaceId,
                label: site.organization + ' · ' + site.domain,
              })),
            ]}
            change={(id) => {
              const target = sites.find((site) => site.workspaceId === id)
              choose(
                target
                  ? { workspaceId: target.workspaceId, accessRevision: target.accessRevision }
                  : undefined,
              )
            }}
          />
        </div>
      ) : (
        <div className="feature-row split">
          <p className="sub">{t('bcNoSite')}</p>
          <Button variant="link" onClick={() => go('/dashboard')}>
            {t('bcBack')}
          </Button>
        </div>
      )}
      {choice && !selected && <Notice title={t('notAvailable')} icon="shield" />}
    </>
  )
  return selected ? (
    <SiteCheck
      key={[generation, selected.workspaceId, selected.accessRevision].join('/')}
      site={selected}
      brand={brand}
      selection={selection}
    />
  ) : (
    <Panel className="bc-selection">{selection}</Panel>
  )
}

export function BrandCheck() {
  const { t, generation } = useSessionPage()
  const [value, setValue] = useState('')
  const [confirmed, confirm] = useState('')
  const [invalid, warn] = useState(false)
  function change(text: string) {
    setValue(text)
    confirm('')
    warn(false)
  }
  return (
    <div className="stack brand-check">
      <div>
        <Panel className="query-box vis-explorer">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (confirmed) return change('')
              const parsed = Prompt.shape.brand.safeParse(value)
              if (parsed.success) confirm(parsed.data)
              else warn(true)
            }}
          >
            <Field label={t('bcBrand')} maxLength={120} value={value} change={change} />
            <div className="actions end">
              <p className="vis-hint sub">{t('bcIntro')}</p>
              <Button type="submit" variant={confirmed ? 'plain' : 'primary'}>
                {t(confirmed ? 'bcReset' : 'bcCheck')}
              </Button>
            </div>
          </form>
        </Panel>
      </div>
      {invalid && <Notice title={t('bcInvalid')} tone="amber" alert />}
      {confirmed ? <Sources key={generation} brand={confirmed} /> : <Ideas choose={change} />}
    </div>
  )
}
