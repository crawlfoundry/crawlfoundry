import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Prompt } from '@crawlfoundry/contracts/documents'
import type { BrandReport } from '@crawlfoundry/contracts/visibility-export'
import { Badge, Button, Field, Icon, Notice, Panel, Select } from '@crawlfoundry/ui'
import { RequestError, workspaceApi } from './api.ts'
import { brandOfDomain } from './brand-input.ts'
import { displayDate, useSessionPage } from './context.ts'
import { SelectedWebsite } from './destination.tsx'
import { ResultPanel } from './feature-state.tsx'
import { AddPrompt } from './visibility-editor.tsx'

function Measurements({ report, site }: { report: BrandReport; site: WorkspaceOverview }) {
  const { t, locale, openSite } = useSessionPage()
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
      {report.models.length ? (
        <>
          {report.models.map((row) => (
            <details key={row.model}>
              <summary>
                <bdi>{row.model}</bdi>
                <meter min={0} max={row.answers} value={row.mentioned} aria-hidden="true" />
                <span>{t('bcRatio', { shown: row.mentioned, total: row.answers })}</span>
                <strong>
                  {(row.mentioned / row.answers).toLocaleString(locale, {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  })}
                </strong>
              </summary>
              <div className="feature-list">
                {row.answers > row.evidence.length && (
                  <Notice
                    tone="amber"
                    title={t('visLimited', { shown: row.evidence.length, total: row.answers })}
                  />
                )}
                {row.evidence.map(({ question, ...answer }) => (
                  <div className="bc-answer" key={answer.id}>
                    <div className="stack compact">
                      <strong>
                        <bdi>{question.text}</bdi>
                      </strong>
                      <div className="sub">
                        {question.market} · {question.language.toUpperCase()} ·{' '}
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
                      onClick={() => openSite(site, '/ki/prompts', { entry: answer.prompt })}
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
        <Notice
          icon="bot"
          title={t('bcNone')}
          description={t(report.waiting ? 'ztCounting' : 'bcMissing')}
          action={
            <Button variant="link" onClick={() => openSite(site, '/ki/prompts')}>
              {t('bcExisting')}
            </Button>
          }
        />
      )}
    </Panel>
  )
}

function Answers({ brand, site, asked }: { brand: string; site: WorkspaceOverview; asked: number }) {
  const { generation, data } = useSessionPage()
  const query = useQuery({
    queryKey: [
      'brand-check',
      generation,
      site.workspaceId,
      site.accessRevision,
      site.revision,
      brand,
      asked,
    ],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const report = await workspaceApi(data.identity.session, site).brandReport(brand, signal)
      if (report.workspaceId !== site.workspaceId || report.brand !== brand)
        throw new RequestError('proxy')
      return report
    },
    refetchInterval: ({ state }) => (state.data?.waiting ? 5000 : false),
  })
  return (
    <ResultPanel query={query}>{(report) => <Measurements site={site} report={report} />}</ResultPanel>
  )
}

// Free of charge and without a purchase dialog: the answers a website has already
// stored, counted for one brand. Only for websites whose AI visibility the person sees.
export function SavedAnswers() {
  const { t, data } = useSessionPage()
  const sites = data.sites.filter((site) => site.modules?.includes('visibility'))
  const [choice, choose] = useState<Pick<WorkspaceOverview, 'workspaceId' | 'accessRevision'>>()
  const [typed, type] = useState<string>()
  // Counts the requests. Zero hides the result of an earlier brand or website.
  const [asked, ask] = useState(0)
  const [drafting, draft] = useState(false)
  if (!sites.length) return null
  const only = sites.length === 1 ? sites[0] : undefined
  const selected = choice
    ? sites.find(
        (site) =>
          site.workspaceId === choice.workspaceId && site.accessRevision === choice.accessRevision,
      )
    : only
  const value = typed ?? (selected ? (selected.displayName ?? brandOfDomain(selected.domain)) : '')
  const brand = Prompt.shape.brand.safeParse(value).data
  return (
    <div className="stack brand-check">
      <Panel title={t('bcOwn')}>
        <form
          className="bc-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (selected && brand) ask(asked + 1)
          }}
        >
          <p className="sub">{t('bcLocal')}</p>
          <div className="dc-options">
            <div className="dc-label">
              <span aria-hidden="true">{t('site')}</span>
              <Select
                label={t('bcChoose')}
                value={selected?.workspaceId ?? ''}
                options={[
                  ...(only ? [] : [{ value: '', label: t('bcChoose') }]),
                  ...sites.map((site) => ({
                    value: site.workspaceId,
                    label: site.organization + ' · ' + site.domain,
                  })),
                ]}
                change={(id) => {
                  const site = sites.find((item) => item.workspaceId === id)
                  choose(site && { workspaceId: site.workspaceId, accessRevision: site.accessRevision })
                  ask(0)
                }}
              />
            </div>
            <Field
              type="text"
              label={t('bcBrand')}
              maxLength={120}
              value={value}
              change={(text) => {
                type(text)
                ask(0)
              }}
            />
          </div>
          {choice && !selected && <Notice title={t('notAvailable')} icon="shield" />}
          <div className="feature-row bc-options">
            <Button type="submit" icon="checked" disabled={!selected || !brand}>
              {t('bcSaved')}
            </Button>
            {selected?.canStart && brand && (
              <Button icon="plus" onClick={() => draft(true)}>
                {t('bcDraft')}
              </Button>
            )}
          </div>
        </form>
      </Panel>
      {asked > 0 && selected && brand && (
        <Answers
          key={[selected.workspaceId, selected.accessRevision, brand].join('/')}
          {...{ brand, asked }}
          site={selected}
        />
      )}
      {drafting && selected?.canStart && brand && (
        <SelectedWebsite site={selected}>
          <AddPrompt preset={{ brand }} close={() => draft(false)} />
        </SelectedWebsite>
      )}
    </div>
  )
}
