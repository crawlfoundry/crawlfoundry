import type { ReactNode } from 'react'
import { Button, Panel } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { Observations, Rule } from '@crawlfoundry/contracts/evidence'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { PagePerformance } from './audit-performance-lab.tsx'
import { RenderComparison } from './audit-page-render.tsx'
import { DeviceComparison } from './audit-devices.tsx'
import { type Mark, StatusMark } from './audit-status-mark.tsx'

type Row = [label: string, value: ReactNode, mark: Mark]

function worst(rows: Row[]): Mark {
  return rows.some((row) => row[2] === 'review')
    ? 'review'
    : rows.some((row) => row[2] === 'missing')
      ? 'missing'
      : 'ok'
}

function Block({ title, rows }: { title: Label; rows: Row[] }) {
  const { t } = usePage()
  return (
    <Panel className="ax-tech" title={t(title)} tools={<StatusMark mark={worst(rows)} />}>
      <dl>
        {rows.map(([label, value, mark]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            <dd>
              <StatusMark mark={mark} />
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

// Security headers recorded by the crawl log, in bit order.
const headers = [
  'Strict-Transport-Security',
  'Content-Security-Policy',
  'X-Content-Type-Options',
  'X-Frame-Options',
  'Referrer-Policy',
] as const

// Technical facts of one URL as rated blocks. Only fields the run stores appear.
export function PageTechnical({
  facts: f,
  page,
  auditId,
  version,
}: {
  facts: Observations
  page: PageInsight
  auditId: AuditId
  version: number | null
}) {
  const { t, locale, site, openSite } = usePage()
  const tech = f.technical
  const issue = (...rules: Rule[]) => rules.some((rule) => page.issues.includes(rule))
  const rate = (value: unknown, ...rules: Rule[]): Mark =>
    value === undefined || value === null ? 'missing' : issue(...rules) ? 'review' : 'ok'
  const none = t('axNotRecorded')
  const number = (value: number | undefined | null, unit = '') =>
    value == null ? none : value.toLocaleString(locale) + unit
  const yesNo = (value: boolean | undefined) => (value === undefined ? none : t(value ? 'yes' : 'no'))
  const target = tech?.canonicalPath
  // Response time, size and headers exist only for runs whose crawler recorded them.
  const performance: Row[] = [
    ...(tech?.elapsed === undefined
      ? []
      : [[t('auResponse'), number(tech.elapsed, ' ms'), 'tracked'] as Row]),
    ...(tech?.bytes === undefined
      ? []
      : [
          [
            t('axHtmlSize'),
            (tech.bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 1 }) + ' KB',
            rate(tech.bytes, 'html_large'),
          ] as Row,
        ]),
    [t('auWords'), number(f.content?.words), rate(f.content?.words, 'content_thin')],
    [t('auScripts'), number(tech?.scripts), tech ? 'tracked' : 'missing'],
    [t('auStylesheets'), number(tech?.stylesheets), tech ? 'tracked' : 'missing'],
  ]
  const http: Row[] = [
    [
      t('httpShort'),
      page.status ?? none,
      page.status === null ? 'missing' : page.status >= 300 ? 'review' : 'ok',
    ],
    ...(f.renderFailure
      ? [[t('renderFallbackSource'), t(`auRender_${f.renderFailure}`), 'review'] as Row]
      : []),
    ...(f.relations?.redirects
      ? [
          [
            t('auProofRedirects'),
            f.relations.redirects
              .map(({ path, hops }) => path + ' · ' + t('auProofHops', { count: hops }))
              .join(', '),
            issue('redirect_chain') ? 'review' : 'tracked',
          ] as Row,
        ]
      : []),
    ...(tech?.headers === undefined
      ? []
      : headers.map((name, bit): Row => {
          const present = ((tech.headers ?? 0) & (1 << bit)) !== 0
          return [name, t(present ? 'axPresent' : 'auMissing'), present ? 'ok' : 'missing']
        })),
  ]
  function indexingRows(): Row[] {
    return [
      ['noindex', yesNo(f.noindex), f.noindex ? 'review' : 'ok'],
      ['nofollow', yesNo(tech?.nofollow), tech ? (tech.nofollow ? 'review' : 'ok') : 'missing'],
      [
        t('auCanonicalStatus'),
        tech ? t(`auCanonical_${tech.canonical}`) : none,
        tech
          ? issue('canonical_missing', 'canonical_multiple', 'canonical_target')
            ? 'review'
            : tech.canonical === 'none'
              ? 'missing'
              : 'ok'
          : 'missing',
      ],
      ...(target
        ? [
            [
              t('auCanonicalTarget'),
              <Button
                variant="link"
                className="audit-url"
                aria-label={t('auCanonicalLookup') + ' · ' + target}
                onClick={() =>
                  openSite(site, '/audit', { ansicht: 'urls', report: auditId, term: target })
                }
              >
                <bdi>{target}</bdi>
              </Button>,
              f.relations?.canonical && f.relations.canonical !== 'ok' ? 'review' : 'tracked',
            ] as Row,
          ]
        : []),
      ...(f.sitemap ? [['Sitemap', t(`auSitemap_${f.sitemap}`), 'tracked'] as Row] : []),
      [t('auViewport'), yesNo(tech?.viewport), tech ? (tech.viewport ? 'ok' : 'missing') : 'missing'],
      // Older rule sets did not look for a meta refresh.
      ...(tech && version && version >= 4
        ? [[t('auRefresh'), yesNo(!!tech.refresh), tech.refresh ? 'review' : 'ok'] as Row]
        : []),
    ]
  }
  const markup = f.structured
  function securityRows(): Row[] {
    return [
      [t('auBlocks'), number(markup?.blocks), markup ? (markup.blocks ? 'ok' : 'missing') : 'missing'],
      ...(markup?.types.length ? [[t('auTypes'), markup.types.join(', '), 'tracked'] as Row] : []),
      ...(markup
        ? [[t('auFaulty'), number(markup.malformed), markup.malformed ? 'review' : 'ok'] as Row]
        : []),
      ...(tech?.bytes !== undefined
        ? ([
            [t('mixed_content'), number(tech.mixed ?? 0), tech.mixed ? 'review' : 'ok'],
            [t('form_insecure'), number(tech.forms ?? 0), tech.forms ? 'review' : 'ok'],
            [t('link_script'), number(tech.scriptLinks ?? 0), tech.scriptLinks ? 'review' : 'ok'],
          ] as Row[])
        : []),
    ]
  }
  function contentRows(): Row[] {
    return [
      [
        t('auTitle'),
        f.title ?? (f.titles === 0 ? t('auMissing') : none),
        f.titles === 0
          ? 'missing'
          : rate(f.title, 'title_long', 'title_short', 'title_duplicate', 'title_multiple'),
      ],
      [t('auTitleChars'), number(tech?.titleChars), tech ? 'tracked' : 'missing'],
      [
        t('auMeta'),
        f.description ?? (f.descriptions === 0 ? t('auMissing') : none),
        f.descriptions === 0
          ? 'missing'
          : rate(f.description, 'description_long', 'description_short', 'description_duplicate'),
      ],
      [t('auMetaChars'), number(tech?.descriptionChars), tech ? 'tracked' : 'missing'],
      [
        'H1',
        number(f.headings),
        f.headings === 0 ? 'missing' : rate(f.headings, 'heading_multiple', 'heading_duplicate'),
      ],
      [
        t('auLanguage'),
        tech?.lang ?? (f.language ? none : t('auMissing')),
        tech?.lang ? 'ok' : 'missing',
      ],
      [
        'hreflang',
        number(tech?.alternates),
        tech
          ? issue('hreflang_invalid', 'hreflang_return', 'hreflang_target', 'hreflang_self')
            ? 'review'
            : 'tracked'
          : 'missing',
      ],
    ]
  }
  return (
    <>
      <PagePerformance auditId={auditId} urlId={page.urlId} />
      <RenderComparison facts={f} />
      <DeviceComparison auditId={auditId} urlId={page.urlId} facts={f} />
      <div className="ax-tech-grid">
        {/* Without recorded headers the HTTP facts join the performance block. */}
        {tech?.headers === undefined ? (
          <Block title="axTechPerformance" rows={[...http, ...performance]} />
        ) : (
          <>
            <Block title="axTechPerformance" rows={performance} />
            <Block title="axTechHttp" rows={http} />
          </>
        )}
        <Block title="axTechIndex" rows={indexingRows()} />
        <Block title="axTechSecurity" rows={securityRows()} />
        <Block title="axTechContent" rows={contentRows()} />
      </div>
    </>
  )
}
