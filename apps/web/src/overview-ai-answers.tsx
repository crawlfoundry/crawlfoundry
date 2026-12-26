import { useState } from 'react'
import { BarValue, Button, CardEmpty, Icon, Panel, ShareList, TimeChart } from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { AnswerOrigin, VisibilitySummary } from '@crawlfoundry/contracts/visibility-summary'
import { pointLabel } from './analytics-labels.ts'
import { OriginPicker, useRivalStep } from './citations-parts.tsx'
import { usePage, type Search } from './context.ts'
import { useDocument } from './documents.tsx'
import { DomainEditor } from './domains-editor.tsx'
import { assistantName, brandRows, samplePoints, sourceRows, type Measured } from './overview-ai-data.ts'
import { Delta, Explain, Figure } from './overview-ai-parts.tsx'

export function AnswersPanel({
  data,
  choose,
}: {
  data: VisibilitySummary
  choose: (origin: AnswerOrigin) => void
}) {
  const { t, locale, site, search, openSite, href } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const { total, running, waiting, share } = data
  // The next page shows the same answers: origin and period go along.
  const scope: Search = { zeit: search.zeit, ztOrigin: data.origin ?? undefined }
  const tracking = {
    href: href('/ki/tracking', { ...scope, site: site.workspaceId }),
    onClick: () => openSite(site, '/ki/tracking', scope),
  }
  return (
    <Panel
      className="oa-panel"
      title={t('ovaAnswers')}
      tools={
        <div className="feature-row">
          <OriginPicker data={data} change={choose} />
          <Explain title="ovaHelpAnswers">
            <p>{t('ovaHelpAnswers1')}</p>
            <p>{t('ovaHelpAnswers2', { domain: site.domain })}</p>
            <p>{t('ovaHelpAnswers3')}</p>
            <h3>{t('ovaHelpShare')}</h3>
            <p>{t('ovaHelpShare1')}</p>
            <p>{t('ovaHelpShare2', { count: share.brandQuestions })}</p>
          </Explain>
          <Button variant="ghost" {...tracking}>
            {t('ovaTracking')} <Icon name="next" />
          </Button>
        </div>
      }
    >
      {total ? (
        <Answers data={data} total={total} scope={scope} />
      ) : running ? (
        <CardEmpty
          shape="line"
          text={t('ztRunning')}
          note={t('ztProgress', { answers: n(running.answers), expected: n(running.expected) })}
        />
      ) : waiting ? (
        <CardEmpty shape="line" text={t('ztCounting')} note={t('ztCountingNote', { count: waiting })} />
      ) : (
        <CardEmpty
          shape="line"
          text={t('ovaNoRun')}
          action={<Button {...tracking}>{t('ovaToTracking')}</Button>}
        />
      )}
    </Panel>
  )
}

function Answers({ data, total, scope }: { data: VisibilitySummary; total: Measured; scope: Search }) {
  const { t, locale } = usePage()
  const { change, comparison } = data
  const pairs =
    comparison.state === 'ready' ? t('ovaSincePairs', { pairs: comparison.pairs }) : undefined
  return (
    <>
      <div className="oa-head">
        <div className="oa-answer">
          <Figure
            value={total.mentioned.toLocaleString(locale)}
            label={t('ovaMentioned', { total: total.answers })}
          >
            {change && (
              <>
                <Delta value={change.mentioned} unit={t('ovaPointsShort')} title={pairs} />
                <span className="sub">{t('ovaBefore')}</span>
              </>
            )}
          </Figure>
          <Figure
            value={total.cited.toLocaleString(locale)}
            label={t('ovaCited', { count: total.cited })}
          >
            {change && <Delta value={change.cited} unit={t('ovaPointsShort')} title={pairs} />}
          </Figure>
          <p className="sub">
            {t('ovaSample', { questions: total.questions, assistants: total.assistants.length })}
            {comparison.state === 'partial' && ' ' + t('ztNoCompare', { coverage: comparison.coverage })}
            {data.running && ' ' + t('ovaRunning')}
            {!data.running && data.waiting > 0 && ' ' + t('ztCountingNote', { count: data.waiting })}
          </p>
        </div>
        <Course points={data.points} zone={data.zone} />
      </div>
      <div className="oa-lists">
        <div>
          <Assistants total={total} />
        </div>
        <Brands data={data} />
        <Sources total={total} scope={scope} />
      </div>
    </>
  )
}

function Course({ points, zone }: Pick<VisibilitySummary, 'points' | 'zone'>) {
  const { t, locale } = usePage()
  if (points.length < 2)
    return <CardEmpty shape="line" text={t(points.length ? 'ovaOneRun' : 'ovaNoCourse')} />
  const { mentioned, cited } = samplePoints(points)
  return (
    <div className="oa-course">
      <TimeChart
        title={t('ovaLineShare')}
        source="ai"
        height={190}
        legend={false}
        series={{ label: t('ovaNamed'), points: mentioned }}
        others={[{ label: t('ovaLinked'), points: cited }]}
        display={(value) =>
          Math.round(value).toLocaleString(locale) + (locale === 'de' ? '\u00a0%' : '%')
        }
        tick={(key) => pointLabel(key, locale, zone, false)}
        date={(key) => pointLabel(key, locale, zone)}
      />
      <div className="oa-legend">
        <span>{t('ovaNamed')}</span>
        <span>{t('ovaLinked')}</span>
      </div>
    </div>
  )
}

function Assistants({ total }: { total: Measured }) {
  const { t } = usePage()
  return (
    <ShareList
      className="oa-list oa-ai"
      caption={t('ovaWho')}
      showCaption
      showHead
      head={[t('ovaAssistant'), t('ovaNamed'), t('ovaLinked')]}
      rows={total.assistants.map((row) => ({
        id: (row.provider ?? '') + row.model,
        title: row.model,
        name: <bdi>{assistantName(row)}</bdi>,
        cells: [
          <BarValue
            key="named"
            value={row.mentioned}
            max={row.answers}
            label={row.mentioned + ' / ' + row.answers}
          />,
          row.cited + ' / ' + row.answers,
        ],
      }))}
    />
  )
}

function Name({ text, own }: { text: string; own: boolean }) {
  const { t } = usePage()
  return (
    <>
      <bdi>{text}</bdi>
      {own && <span className="oa-you"> {t('ovaYou')}</span>}
    </>
  )
}

// The share of voice, or the one step that is missing for it.
export function Brands({ data }: { data: VisibilitySummary }) {
  const { t, locale, site } = usePage()
  const [naming, name] = useState<DocumentId>()
  const { share } = data
  const step = useRivalStep(share)
  if (step.kind)
    return (
      <div>
        <p className="oa-caption">{t('ovaOthers')}</p>
        <CardEmpty
          text={
            step.kind === 'adopt'
              ? t('ztAdopt', { count: step.domains.length })
              : t(step.kind === 'module' ? 'ovaNoModule' : 'ovaNoRival')
          }
          note={
            step.kind === 'adopt'
              ? step.domains.join(', ')
              : t(step.kind === 'module' ? 'ovaNoModuleNote' : 'ovaNoRivalNote')
          }
          action={step.action}
        />
        {step.problem}
        {step.dialog}
      </div>
    )
  const rows = brandRows(share.brands)
  const nobody = rows.every((row) => !row.mentioned)
  return (
    <div>
      <ShareList
        className="oa-list oa-ai"
        caption={t('ovaOthers')}
        showCaption
        showHead
        head={[t('ovaBrand'), t('visObservations'), t('ovaShare')]}
        rows={rows.map((row) => ({
          id: row.domain,
          title: row.domain,
          name: <Name text={row.name} own={row.own} />,
          cells: [
            row.mentioned === null ? '–' : row.mentioned.toLocaleString(locale),
            row.mentioned === null && row.id && site.canStart ? (
              <Button variant="link" title={t('ovaNameTitle')} onClick={() => name(row.id ?? undefined)}>
                {t('ovaNameHint')}
              </Button>
            ) : row.share === null ? (
              <span className="sub">–</span>
            ) : (
              <BarValue
                key="share"
                value={row.share}
                max={100}
                label={
                  <>
                    {(row.share / 100).toLocaleString(locale, { style: 'percent' })}
                    {row.own && share.change !== null && (
                      <Delta value={share.change} title={t('ztPoints')} />
                    )}
                  </>
                }
              />
            ),
          ],
        }))}
      />
      {nobody && <p className="oa-more sub">{t('ovaNobody')}</p>}
      {step.dialog}
      {naming && <NameRival id={naming} close={() => name(undefined)} />}
    </div>
  )
}

// Adds the missing name right here. The stored competitor is read first, so nothing else changes.
function NameRival({ id, close }: { id: DocumentId; close: () => void }) {
  const { data } = useDocument('competitor', id)
  if (!data || data.body.kind !== 'competitor') return null
  const { body } = data
  return (
    <DomainEditor
      draft={{ domain: body.domain, market: body.market, record: { ...data, body } }}
      close={close}
      saved={close}
    />
  )
}

export function Sources({
  total,
  scope,
  open,
}: {
  total: Measured
  scope: Search
  open?: (domain: string) => void
}) {
  const { t, site, openSite, href } = usePage()
  if (!total.sources.length)
    return (
      <div>
        <p className="oa-caption">{t('ovaSources')}</p>
        <CardEmpty text={t('ovaNoSources')} />
      </div>
    )
  return (
    <div>
      <ShareList
        className="oa-list oa-ai"
        caption={t('ovaSources')}
        showCaption
        showHead
        head={[t('ovaDomain'), t('visObservations')]}
        rows={sourceRows(total.sources).map((row) => ({
          id: row.domain,
          title: row.domain,
          name: open ? (
            <Button variant="link" onClick={() => open(row.domain)}>
              <Name text={row.domain} own={row.own} />
            </Button>
          ) : (
            <Name text={row.domain} own={row.own} />
          ),
          cells: [<BarValue key="named" value={row.answers} max={total.answers} label={row.answers} />],
        }))}
      />
      <p className="oa-more">
        <Button
          variant="link"
          href={href('/ki/zitate', { ...scope, site: site.workspaceId })}
          onClick={() => openSite(site, '/ki/zitate', scope)}
        >
          {t('ovaAllSources')}
        </Button>
      </p>
    </div>
  )
}
