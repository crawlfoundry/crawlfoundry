import { Badge, Panel } from '@crawlfoundry/ui'
import type { Observations } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'

const stateTone = {
  broken: 'red',
  redirect: 'amber',
  insecure: 'amber',
  environment: 'amber',
  unverified: 'neutral',
} as const

// Rule set 10. The stored external targets behind a link finding and, on the
// homepage, the sitemap entries that failed, are blocked or could not be read.
export function ExternalTargets({ facts }: { facts: Observations | null | undefined }) {
  const { t, locale } = usePage()
  const external = facts?.external
  const listing = facts?.listing
  const proof = external?.proof ?? []
  const entries: [string, 'errors' | 'blocked' | 'files'][] = [
    ...(listing?.errorPaths ?? []).map((path) => [path, 'errors'] as [string, 'errors']),
    ...(listing?.blockedPaths ?? []).map((path) => [path, 'blocked'] as [string, 'blocked']),
    ...(listing?.filePaths ?? []).map((path) => [path, 'files'] as [string, 'files']),
  ]
  if (!proof.length && !entries.length && !external?.unverified && !external?.oldestMeasurement)
    return null
  const time = (at: number) => new Date(at).toLocaleString(locale)
  return (
    <>
      {(proof.length > 0 || !!external?.unverified || !!external?.oldestMeasurement) && (
        <Panel className="ax-findings audit-repeated-links" title={t('auExternalTitle')}>
          {external?.oldestMeasurement !== undefined && (
            <p className="sub">
              {t('auExternalOldest')} · {time(external.oldestMeasurement)}
            </p>
          )}
          {proof.map((item, index) => (
            <div className="ax-finding amber" key={item.url + item.state + index}>
              <div className="ax-finding-main">
                <strong>
                  <bdi>{item.url}</bdi>
                </strong>
                {item.reason && <span className="sub">{t(`auExternalReason_${item.reason}`)}</span>}
                {item.measuredAt !== undefined && <span className="sub">{time(item.measuredAt)}</span>}
                {item.status !== undefined && <span className="sub">HTTP {item.status}</span>}
              </div>
              <span className="audit-flags">
                <Badge tone={stateTone[item.state]}>{t(`auExternal_${item.state}`)}</Badge>
              </span>
            </div>
          ))}
          {!!external?.unverified && (
            <p className="sub">
              {t('auExternalUnverified', {
                count: external.unverified,
                targets: external.unverified.toLocaleString(locale),
              })}
            </p>
          )}
        </Panel>
      )}
      {entries.length > 0 && (
        <Panel className="ax-findings audit-repeated-links" title={t('auListingTitle')}>
          {entries.map(([path, kind]) => (
            <div className="ax-finding amber" key={kind + path}>
              <div className="ax-finding-main">
                <strong>
                  <bdi>{path}</bdi>
                </strong>
              </div>
              <span className="audit-flags">
                <Badge tone={kind === 'errors' ? 'red' : 'amber'}>{t(`auListing_${kind}`)}</Badge>
              </span>
            </div>
          ))}
        </Panel>
      )}
    </>
  )
}
