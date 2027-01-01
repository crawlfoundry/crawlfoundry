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
  const counter = (key: 'scripts' | 'stylesheets') =>
    (tech?.clipped?.includes(key) ? '≥' : '') + number(tech?.[key])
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
    [
      t(f.content?.uncertainWords ? 'auWordsUncertain' : 'auWords'),
      number(f.content?.words),
      f.content?.uncertainWords ? 'tracked' : rate(f.content?.words, 'content_thin'),
    ],
    [t('auScripts'), counter('scripts'), tech ? 'tracked' : 'missing'],
    [t('auStylesheets'), counter('stylesheets'), tech ? 'tracked' : 'missing'],
  ]
  const http: Row[] = [
    [
      t('httpShort'),
      page.status === 204 ? t('auEmptyResponse') : (page.status ?? none),
      page.status === null ? 'missing' : page.status === 200 ? 'ok' : 'review',
    ],
    ...(f.soft404 ? [[t('auPossibleMissing'), '200', 'review'] as Row] : []),
    ...(f.failedRedirects
      ? [
          [
            t('auFailedRedirect'),
            f.failedRedirects.examples
              .map(
                ({ path, hops, status, listed }) =>
                  (listed ? 'Sitemap · ' : '') +
                  path +
                  ' · ' +
                  t('auProofHops', { count: hops }) +
                  ' → ' +
                  status,
              )
              .join(', ') || none,
            'review',
          ] as Row,
        ]
      : []),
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
          if (!present && ((bit === 0 && tech.response?.hsts) || (bit === 3 && tech.response?.frame)))
            return [name, t('auInactive'), 'review']
          const label = bit === 3 && tech.response?.frameAncestors ? 'frame-ancestors' : name
          return [label, t(present ? 'axPresent' : 'auMissing'), present ? 'ok' : 'missing']
        })),
  ]
  function canonicalMark(): Mark {
    if (!tech) return 'missing'
    if (issue('canonical_missing', 'canonical_multiple', 'canonical_target')) return 'review'
    if (tech.canonicalProblem === 'invalid') return 'review'
    if (tech.canonical === 'self' || f.relations?.canonical === 'ok') return 'ok'
    return tech.canonical === 'none' ? 'missing' : 'tracked'
  }
  function indexingRows(): Row[] {
    const sources = tech?.robots
    const rows: Row[] = []
    if (sources) {
      for (const bot of ['robots', 'googlebot', 'bingbot'] as const) {
        const labels = []
        for (const key of ['noindex', 'nofollow'] as const) {
          const applies = (s: typeof sources.meta) => s?.[key] || (bot !== 'robots' && s?.[bot]?.[key])
          if (applies(sources.meta)) labels.push('Meta · ' + key)
          if (applies(sources.header)) labels.push('X-Robots-Tag · ' + key)
        }
        if (labels.length) rows.push([bot, labels.join(', '), 'review'])
      }
    }
    return [
      ...(rows.length
        ? rows
        : [
            ['noindex', yesNo(f.noindex), f.noindex ? 'review' : 'ok'] as Row,
            [
              'nofollow',
              yesNo(tech?.nofollow),
              tech ? (tech.nofollow ? 'review' : 'ok') : 'missing',
            ] as Row,
          ]),
      [
        t('auCanonicalStatus'),
        tech
          ? t(`auCanonical_${f.relations?.canonicalChain ?? tech.canonicalProblem ?? tech.canonical}`)
          : none,
        canonicalMark(),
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
              canonicalMark(),
            ] as Row,
          ]
        : []),
      ...(f.sitemap ? [['Sitemap', t(`auSitemap_${f.sitemap}`), 'tracked'] as Row] : []),
      ...(f.listing?.otherScheme
        ? [[t('auMapScheme'), number(f.listing.otherScheme), 'tracked'] as Row]
        : []),
      ...(f.listing?.unknownPolicy
        ? [[t('auMapPolicy'), number(f.listing.unknownPolicy), 'tracked'] as Row]
        : []),
      ...(f.listing?.transport
        ? [[t('auMapTransport'), number(f.listing.transport), 'tracked'] as Row]
        : []),
      [
        t('auViewport'),
        tech?.viewportWidth
          ? t(tech.viewportWidth === 'missing' ? 'auNoWidth' : 'auBadWidth')
          : yesNo(tech?.viewport),
        tech?.viewportWidth ? 'tracked' : tech?.viewport ? rate(true, 'viewport_fixed') : 'missing',
      ],
      // Older rule sets did not look for a meta refresh.
      ...(tech && version && version >= 4
        ? [
            [
              t('auRefresh'),
              tech.invalidRefresh && !tech.refresh ? t('auBadRefresh') : yesNo(!!tech.refresh),
              tech.refresh ? 'review' : tech.invalidRefresh ? 'tracked' : 'ok',
            ] as Row,
          ]
        : []),
    ]
  }
  const markup = f.structured
  function securityRows(): Row[] {
    return [
      ...(tech?.clickLinks ? [[t('auClickOnly'), number(tech.clickLinks), 'review'] as Row] : []),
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
      ...(tech?.misplacedTitles
        ? [[t('auOutsideTitle'), number(tech.misplacedTitles), 'review'] as Row]
        : []),
      [t('auTitleChars'), number(tech?.titleChars), tech ? 'tracked' : 'missing'],
      [
        t('auMeta'),
        f.description ?? (f.descriptions === 0 ? t('auMissing') : none),
        f.descriptions === 0
          ? 'missing'
          : rate(f.description, 'description_long', 'description_short', 'description_duplicate'),
      ],
      ...(tech?.misplacedDescriptions
        ? [[t('auOutsideDescription'), number(tech.misplacedDescriptions), 'review'] as Row]
        : []),
      [t('auMetaChars'), number(tech?.descriptionChars), tech ? 'tracked' : 'missing'],
      [
        'H1',
        number(f.headings),
        f.headings === 0 ? 'missing' : rate(f.headings, 'heading_multiple', 'heading_duplicate'),
      ],
      [
        t('auLanguage'),
        tech?.invalidLanguage
          ? t('auInvalidLanguage')
          : (tech?.lang ?? (f.language ? none : t('auMissing'))),
        tech?.invalidLanguage ? 'review' : tech?.lang ? 'ok' : 'missing',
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
      {f.relations?.content && !f.content?.main && <p className="sub">{t('auWithoutMain')}</p>}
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
