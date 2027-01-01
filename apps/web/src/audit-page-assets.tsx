import { useState } from 'react'
import { Badge, Icon, Panel, Segments, type Tone } from '@crawlfoundry/ui'
import { fileRules, type Observations } from '@crawlfoundry/contracts/evidence'
import {
  assetIssue,
  brokenAsset,
  restrictedAsset,
  type AssetProof,
} from '@crawlfoundry/contracts/page-relations'
import type { AuditId, UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { assetRequestLimit } from '@crawlfoundry/contracts/fetch'
import { auditImagePath } from '@crawlfoundry/contracts/audit-image'
import { usePage } from './context.ts'

type View = 'images' | 'resources' | 'hreflang'

function HttpBadge({ code }: { code: number | null | undefined }) {
  const { t } = usePage()
  // Absent: not chosen for this run. null: chosen without a usable response.
  if (code === undefined) return null
  if (restrictedAsset(code)) return <Badge>{t('faAssetRestricted')}</Badge>
  if (code === null || code === 429 || code === 503) return <Badge>{t('faAssetUnmeasured')}</Badge>
  return (
    <Badge tone={code >= 400 ? 'red' : code >= 300 ? 'amber' : 'teal'}>
      HTTP {code}
      {[301, 302, 303, 307, 308].includes(code) && ' · ' + t('faAssetRedirect')}
    </Badge>
  )
}

function FileResponse({ file }: { file: AssetProof }) {
  const { t, locale } = usePage()
  const { bytes, delivery } = file
  const values: string[] = []
  if (bytes !== undefined) values.push(bytes.toLocaleString(locale) + ' B')
  if (delivery) {
    if (bytes === undefined) values.push('– B')
    values.push(delivery.type ? t(`auFileType_${delivery.type}`) : t('auFileTypeUnknown'))
    values.push(delivery.ttfb === undefined ? '– ms' : t('auMilliseconds', { count: delivery.ttfb }))
    if (delivery.cache) values.push(t('auFileCache'))
  }
  const warnings = fileRules.filter((rule) => rule !== 'asset_broken' && assetIssue(rule, file))
  return (
    <>
      <HttpBadge code={file.httpStatus} />
      {values.length > 0 && <span className="sub">{values.join(' · ')}</span>}
      {warnings.length > 0 && <strong>{warnings.map((rule) => t(rule)).join(' · ')}</strong>}
    </>
  )
}

function OpenAsset({ address }: { address: string | null }) {
  const { t } = usePage()
  if (!address) return null
  return (
    <a className="btn plain ax-asset-open" href={address} target="_blank" rel="noopener noreferrer">
      <Icon name="next" />
      {t('axAssetOpen')}
    </a>
  )
}

// The server hands over a small stored image of the run (the app's CSP allows only
// img-src 'self'). Lazy loaded. Without an address or after a failed or refused
// preview the frame names the gap.
function Preview({ src }: { src: string | null }) {
  const { t } = usePage()
  const [failed, setFailed] = useState(false)
  if (!src || failed)
    return (
      <span className="ax-asset-preview empty">
        <span>{t('auImagePreviewUnavailable')}</span>
      </span>
    )
  return (
    <span className="ax-asset-preview" aria-hidden="true">
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    </span>
  )
}
export type PreviewTarget = { workspaceId: WorkspaceId; auditId: AuditId; urlId: UrlId }

const altTone: Record<'missing' | 'empty' | 'present', Tone> = {
  missing: 'red',
  empty: 'amber',
  present: 'teal',
}

const hreflangIssues = ({ technical, relations }: Observations) =>
  (technical?.invalidAlternates ?? 0) +
  (relations?.hreflang?.missing ?? 0) +
  (relations?.invalidTargets ?? 0)

// Images, resource references and language alternates of one URL. The run keeps
// page counters and a few examples per list, never the files themselves.
export function PageAssets({
  facts,
  origin,
  preview,
}: {
  facts: Observations
  origin: string | null
  preview?: PreviewTarget | undefined
}) {
  const { t, locale } = usePage()
  const { technical: tech, relations } = facts
  const assets = relations?.assets ?? []
  const images = assets.filter(
    (item): item is Extract<AssetProof, { kind: 'image' }> => item.kind === 'image',
  )
  const others = assets.filter((item) => item.kind !== 'image')
  const alternates = relations?.alternates ?? []
  const checked = assets.some((item) => item.httpStatus !== undefined)
  const errors = assets.filter(brokenAsset).length
  const [view, setView] = useState<View>('images')
  const address = (path: string) => (origin ? origin + path : null)
  // Only a public crawl names an origin, so only then can the server load a preview.
  const previewOf = (item: AssetProof) =>
    preview && origin && !item.variant
      ? auditImagePath({ ...preview, index: assets.indexOf(item) })
      : null
  const number = (value: number | undefined) =>
    value === undefined ? '–' : value.toLocaleString(locale)
  const cut = (key: string) => tech?.clipped?.some((item) => item === key)
  const counter = (
    key: 'images' | 'emptyAlt' | 'unsizedImages' | 'scripts' | 'stylesheets' | 'alternates',
  ) => (cut(key) ? '≥' : '') + number(tech?.[key])
  const resourcesClipped = cut('scripts') || cut('stylesheets')
  function assetFigures(): [string, string, Tone][] {
    return [
      [t('auImages'), counter('images'), 'neutral'],
      ...(tech?.fallbackImages
        ? [[t('auFallbackImages'), number(tech.fallbackImages), 'neutral'] as [string, string, Tone]]
        : []),
      [t('auAltMissing'), number(facts.missingAlt), facts.missingAlt ? 'red' : 'teal'],
      [t('auEmptyAlt'), counter('emptyAlt'), tech?.emptyAlt ? 'amber' : 'teal'],
      [t('auUnsized'), counter('unsizedImages'), tech?.unsizedImages ? 'amber' : 'teal'],
      [t('auScripts'), counter('scripts'), 'neutral'],
      [t('auStylesheets'), counter('stylesheets'), 'neutral'],
      ...(checked
        ? [[t('faAssetError'), number(errors), errors ? 'red' : 'teal'] as [string, string, Tone]]
        : []),
      ['hreflang', counter('alternates'), hreflangIssues(facts) ? 'amber' : 'neutral'],
    ]
  }
  const total = {
    images: tech?.images,
    resources: tech ? tech.scripts + tech.stylesheets : undefined,
    hreflang: tech?.alternates,
  }
  const clipped = {
    images: cut('images'),
    resources: resourcesClipped,
    hreflang: cut('alternates'),
  }
  const shown = { images: images.length, resources: others.length, hreflang: alternates.length }
  function statusSummary() {
    if (!checked || view === 'hreflang') return null
    const measured = assets.filter(
      (item) =>
        typeof item.httpStatus === 'number' &&
        !restrictedAsset(item.httpStatus) &&
        item.httpStatus !== 429 &&
        item.httpStatus !== 503,
    ).length
    return (
      <div className="audit-foot sub">
        <p>{t('auFileLimit', { limit: assetRequestLimit })}</p>
        <p>{t('auProofStatusCount', { measured, total: assets.length, errors })}</p>
        <p>{t(measured ? 'auProofSourceMeasured' : 'auProofStatusNone')}</p>
      </div>
    )
  }
  return (
    <div className="stack ax-assets">
      <div className="ax-figures">
        {assetFigures().map(([label, value, tone]) => (
          <div key={label} className={'ax-figure ' + tone}>
            <strong>{value}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <Panel
        className="ax-asset-panel"
        title={
          <Segments
            label={t('auResources')}
            value={view}
            options={[
              { value: 'images', label: t('axImageAssets') + ' · ' + counter('images') },
              {
                value: 'resources',
                label:
                  t('axOtherAssets') + ' · ' + (resourcesClipped ? '≥' : '') + number(total.resources),
              },
              { value: 'hreflang', label: 'Hreflang · ' + counter('alternates') },
            ]}
            change={setView}
          />
        }
        tools={
          shown[view] > 0 && shown[view] < (total[view] ?? 0) ? (
            <span className="sub">
              {t(clipped[view] ? 'axExamplesAtLeast' : 'axAssetExamples', {
                shown: shown[view],
                total: total[view] ?? 0,
              })}
            </span>
          ) : null
        }
      >
        {view === 'images' &&
          (images.length ? (
            <ul className="ax-asset-list">
              {images.map((item) => (
                <li key={item.path}>
                  <Preview src={previewOf(item)} />
                  <div className="ax-asset-main">
                    <bdi className="ax-asset-path">{item.path}</bdi>
                    <div className="audit-flags">
                      {item.candidate && <span className="audit-tag">{t('auImageCandidate')}</span>}
                      {item.variant && <span className="audit-tag">{t('auFileVariant')}</span>}
                      <Badge tone={altTone[item.alt]}>{t(`auProofAlt_${item.alt}`)}</Badge>
                      <span className="audit-tag">
                        {(item.width ?? '–') + ' × ' + (item.height ?? '–')}
                      </span>
                      {item.lazy && <span className="audit-tag">{t('auLazy')}</span>}
                    </div>
                    <FileResponse file={item} />
                  </div>
                  {!item.variant && <OpenAsset address={address(item.path)} />}
                </li>
              ))}
            </ul>
          ) : (
            <p className="audit-foot sub">{t(total[view] ? 'axAssetNotKept' : 'noHits')}</p>
          ))}
        {view === 'resources' &&
          (others.length ? (
            <ul className="ax-asset-list">
              {others.map((item) => (
                <li key={item.path}>
                  <span className="audit-tag">
                    {t(item.kind === 'style' ? 'auProofStyle' : 'auProofScript')}
                  </span>
                  <div className="ax-asset-main">
                    <bdi className="ax-asset-path">{item.path}</bdi>
                    {item.variant && <span className="audit-tag">{t('auFileVariant')}</span>}
                    <FileResponse file={item} />
                  </div>
                  {!item.variant && <OpenAsset address={address(item.path)} />}
                </li>
              ))}
            </ul>
          ) : (
            <p className="audit-foot sub">{t(total[view] ? 'axAssetNotKept' : 'noHits')}</p>
          ))}
        {tech?.assetsIncomplete && view !== 'hreflang' && (
          <p className="sub">{t('auFilesIncomplete')}</p>
        )}
        {statusSummary()}
        {view === 'hreflang' && (
          <>
            <dl className="ax-asset-facts">
              <div>
                <dt>lang</dt>
                <dd>{tech?.lang ?? (facts.language ? '–' : t('auMissing'))}</dd>
              </div>
              <div>
                <dt>x-default</dt>
                <dd>{tech ? t(tech.defaultAlternate ? 'yes' : 'no') : '–'}</dd>
              </div>
              <div>
                <dt>{t('auInvalidAlternates')}</dt>
                <dd>{number(tech?.invalidAlternates)}</dd>
              </div>
              <div>
                <dt>{t('auReturnLinks')}</dt>
                <dd>{number(facts.relations?.hreflang?.checked)}</dd>
              </div>
              <div>
                <dt>{t('auMissingReturns')}</dt>
                <dd>{number(facts.relations?.hreflang?.missing)}</dd>
              </div>
            </dl>
            {alternates.length > 0 && (
              <ul className="ax-asset-list">
                {alternates.map(({ path, lang, state, missingReturn }) => (
                  <li key={path + lang}>
                    <span className="audit-tag">{lang}</span>
                    <div className="ax-asset-main">
                      <bdi className="ax-asset-path">{path}</bdi>
                    </div>
                    <Badge
                      tone={
                        state === 'ok' || state === 'self'
                          ? 'teal'
                          : state === 'open'
                            ? 'neutral'
                            : 'amber'
                      }
                    >
                      {t(
                        state === 'missing'
                          ? 'auProofMissing'
                          : state === 'open'
                            ? 'auProofUnknown'
                            : `auTarget_${state}`,
                      )}
                    </Badge>
                    {missingReturn && <Badge tone="amber">{t('auMissingReturns')}</Badge>}
                    <OpenAsset address={address(path)} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Panel>
    </div>
  )
}
