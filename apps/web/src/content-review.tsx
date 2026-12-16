import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { AuditDetails, Finding } from '@crawlfoundry/contracts/evidence'
import { Badge, Button, Panel, Tabs } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { assessPage, minimumWords } from './content-data.ts'
import { PageKnowledge } from './content-knowledge.tsx'
import { InternalLinks } from './content-links.tsx'
import { History } from './content-related.tsx'
import { SearchPerformance } from './content-search.tsx'
import { contentKind, recommendation, structureChecks } from './content-signals.ts'
import { Sources, useSearchData, verifyRun } from './content-source.tsx'
import { usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { FindingCards } from './findings.tsx'

function Technical({
  page,
  auditId,
  passed,
  issues,
}: {
  page: PageInsight
  auditId: AuditId
  passed: number | null
  issues: Finding[]
}) {
  const { t, site, openSite } = usePage()
  const open = (url: UrlId) =>
    openSite(site, '/audit', { ansicht: 'urls', report: auditId, url, auditDetail: 'findings' })
  const { facts } = page
  const source = issues.find((issue) => issue.fromUrlId)?.fromUrlId
  return (
    <Panel title={t('ctTechnical')}>
      <div className="feature-pad stack compact">
        {passed !== null && <strong>{t('ctPassed', { passed })}</strong>}
        {facts ? (
          <dl>
            <dt>{t('auTitle')}</dt>
            <dd>{facts.title ?? (facts.titles ? t('ctUnavailable') : t('ctMissing'))}</dd>
            <dt>{t('ctDescription')}</dt>
            <dd>{facts.description ?? (facts.descriptions ? t('ctUnavailable') : t('ctMissing'))}</dd>
            <dt>{t('observedHeadings')}</dt>
            <dd>{facts.headings}</dd>
            <dt>{t('observedLang')}</dt>
            <dd>{t(facts.language ? 'yes' : 'no')}</dd>
            <dt>{t('observedCanonicals')}</dt>
            <dd>{facts.canonicals}</dd>
            <dt>{t('observedNoindex')}</dt>
            <dd>{t(facts.noindex ? 'yes' : 'no')}</dd>
            <dt>{t('observedAlt')}</dt>
            <dd>{facts.missingAlt}</dd>
          </dl>
        ) : (
          <p>{t('ctNoHTML')}</p>
        )}
        {passed !== null && <p className="sub">{t('ctBasis')}</p>}
        <div className="actions">
          <Button icon="audit" onClick={() => open(page.urlId)}>
            {t('ctEvidence')}
          </Button>
          {site.latest?.auditId === auditId &&
            site.latest.source !== 'sample' &&
            site.modules?.includes('knowledge') && <PageKnowledge path={page.path} />}
          {source && (
            <Button icon="link" onClick={() => open(source)}>
              {t('ctLinkSource')}
            </Button>
          )}
        </div>
      </div>
    </Panel>
  )
}

function Readability({ page }: { page: PageInsight }) {
  const { t, locale } = usePage()
  const data = page.facts?.content
  const checks = structureChecks(data)
  const next = checks.find((check) => !check.pass)
  const passed = checks.filter((check) => check.pass).length
  return (
    <Panel title={t('ctReadability')}>
      <div className="feature-pad stack compact">
        {data ? (
          <>
            {checks.length ? (
              <>
                <div className="feature-row">
                  <Badge tone={next ? 'amber' : 'teal'}>
                    {Math.round((passed / checks.length) * 100)} / 100
                  </Badge>
                  <strong>{t('ctResult', { passed, total: checks.length })}</strong>
                </div>
                <p>{t(next?.fix ?? 'ctReadNext')}</p>
              </>
            ) : (
              <p>
                {data.words < minimumWords ? t('ctTooShort', { minimum: minimumWords }) : t('ctNoScore')}
              </p>
            )}
            <dl>
              <dt>{t('auWords')}</dt>
              <dd>{data.words.toLocaleString(locale)}</dd>
              <dt>{t('ctSentences')}</dt>
              <dd>{data.sentences.toLocaleString(locale)}</dd>
              <dt>{t('ctParagraphs')}</dt>
              <dd>{data.paragraphs.toLocaleString(locale)}</dd>
              <dt>{t('ctLongest')}</dt>
              <dd>{data.paragraphs ? t('ctLength', { count: data.longestParagraph }) : '–'}</dd>
              <dt>{t('ctSubheadings')}</dt>
              <dd>{data.subheadings}</dd>
              <dt>{t('ctLists')}</dt>
              <dd>{data.lists}</dd>
            </dl>
            {checks.length > 0 && (
              <ul className="ct-checks">
                {checks.map((check) => (
                  <li key={check.label}>
                    <div className="feature-row split">
                      <span>
                        {t(check.label)} ·{' '}
                        {check.value.toLocaleString(locale, { maximumFractionDigits: 1 })}
                      </span>
                      <Badge tone={check.pass ? 'teal' : 'amber'}>
                        {t(check.pass ? 'ctMet' : 'ctReview')}
                      </Badge>
                    </div>
                    {!check.pass && check !== next && <p className="sub">{t(check.fix)}</p>}
                  </li>
                ))}
              </ul>
            )}
            <p className="sub">{t('ctStructureScale')}</p>
          </>
        ) : (
          <p>{t('ctNoStructure')}</p>
        )}
        <p className="sub">{t('ctLimits')}</p>
      </div>
    </Panel>
  )
}

function Assessment({
  page,
  findings,
  auditId,
  version,
}: {
  page: PageInsight
  findings: Finding[]
  auditId: AuditId
  version: number | null
}) {
  const { ordered, passed } = assessPage(findings, version)
  return (
    <>
      <div className="ct-pair">
        <Technical auditId={auditId} page={page} passed={passed} issues={ordered} />
        <Readability page={page} />
      </div>
      {!!ordered.length && <FindingCards issues={ordered} auditId={auditId} version={version} />}
    </>
  )
}

function matchingPage(page: PageInsight, checked: AuditDetails['pages'][number]) {
  return (
    page.urlId === checked.urlId &&
    page.path === checked.path &&
    page.status === checked.status &&
    page.issues.length === checked.findings.length &&
    checked.findings.every(
      (item) => item.urlId === page.urlId && item.path === page.path && page.issues.includes(item.rule),
    )
  )
}

export function PageReview({ auditId, urlId }: { auditId: AuditId; urlId: UrlId }) {
  const { t, site, locale, client, search, openSite } = usePage()
  const query = useSiteQuery(['content-page', auditId, urlId], async (signal) => {
    const [evidence, insight] = await Promise.all([
      client.url(auditId, urlId, signal),
      client.insights(auditId, { part: 'page', focus: urlId }, signal),
    ])
    const expiresAt = verifyRun(evidence.run, auditId, site)
    if (
      insight.part !== 'page' ||
      insight.workspaceId !== site.workspaceId ||
      insight.auditId !== auditId ||
      insight.page.urlId !== urlId ||
      !matchingPage(insight.page, evidence.page)
    )
      throw new RequestError('not_found')
    return {
      page: insight.page,
      findings: evidence.page.findings,
      summary: evidence.run.summary,
      version: evidence.run.ruleVersion,
      expiresAt: Math.min(expiresAt, insight.expiresAt),
    }
  })
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  const data = useSearchData(query.data?.summary)
  const active =
    search.ansicht === 'leistung' || search.ansicht === 'links' || search.ansicht === 'history'
      ? search.ansicht
      : 'daten'
  const show = (ansicht: typeof active) =>
    openSite(site, '/content', { ...search, report: auditId, url: urlId, ansicht })
  if (expired) return <LoadProblem error={new RequestError('detail_expired')} />
  return (
    <ResultPanel query={query}>
      {({ page, findings, version, summary }) => {
        const reading = data.values(page.path)
        const next = recommendation(page, reading)
        return (
          <>
            <Panel
              className="ct-path"
              title={<bdi>{page.path}</bdi>}
              tools={<Badge>{t(contentKind(page))}</Badge>}
            >
              <div className="ct-advice">
                <Badge tone={next.action === 'ctLeave' ? 'neutral' : 'amber'}>{t(next.action)}</Badge>
                <span>
                  {t(next.reason)}
                  {active !== 'leistung' &&
                    (reading.declining || reading.losingPosition || next.action === 'ctRedirect') && (
                      <Button className="ct-overlap" variant="link" onClick={() => show('leistung')}>
                        {reading.overlap
                          ? t('msQueryOne') + ' · ' + reading.overlap.query.name
                          : t('ctPerformance')}
                      </Button>
                    )}
                  {active !== 'links' &&
                    (next.reason === 'ctIsolated' || next.action === 'ctRemove') && (
                      <Button
                        className="ct-overlap"
                        variant="link"
                        onClick={() =>
                          openSite(site, '/content', {
                            ...search,
                            report: auditId,
                            url: urlId,
                            ansicht: 'links',
                            auditSide: 'in',
                          })
                        }
                      >
                        {t('auIncoming')}
                      </Button>
                    )}
                </span>
              </div>
              <div className="ct-stats">
                <div>
                  {page.status === null && page.facts?.content ? (
                    <>
                      {t('auWords')}
                      <strong>{page.facts.content.words.toLocaleString(locale)}</strong>
                    </>
                  ) : (
                    <>
                      {t('statusHttp')}
                      <strong>{page.status ?? t('notMeasured')}</strong>
                    </>
                  )}
                </div>
                <div>
                  {t('incoming')}
                  <strong>{page.incoming.toLocaleString(locale)}</strong>
                </div>
                <div>
                  {t('outgoing')}
                  <strong>{page.outgoing.toLocaleString(locale)}</strong>
                </div>
                <div>
                  {t('ctClicks')}
                  <strong>{reading.row?.clicks.toLocaleString(locale) ?? '–'}</strong>
                </div>
              </div>
              <Sources summary={summary} data={data} />
            </Panel>
            <Tabs
              label={t('ctPageReview')}
              selected={active}
              change={show}
              items={[
                { id: 'daten', label: t('ctAssessment') },
                { id: 'leistung', label: t('ctPerformance') },
                { id: 'links', label: t('ctInternal') },
                { id: 'history', label: t('ctHistory') },
              ]}
            />
            {active === 'leistung' ? (
              <SearchPerformance page={page} summary={summary} data={data} />
            ) : active === 'links' ? (
              <InternalLinks page={page} summary={summary} />
            ) : active === 'history' ? (
              <History page={page} summary={summary} />
            ) : (
              <Assessment page={page} auditId={auditId} findings={findings} version={version} />
            )}
          </>
        )
      }}
    </ResultPanel>
  )
}
