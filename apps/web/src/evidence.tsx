import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, useCallback } from 'react'
import { Badge, Button, Notice, Panel, type Tone } from '@crawlfoundry/ui'
import type { Finding, Rule, ActionPackage, Observations } from '@crawlfoundry/contracts/evidence'
import { RequestError, errorLabel, retryOf } from './api.ts'
import { shortReference } from '@crawlfoundry/contracts/errors'
import { refusedState } from './agent-reasons.ts'
import { usePage, useSessionPage } from './context.ts'
import { reloadPage } from './draft.ts'
import type { Label, Translate } from './messages.ts'

export const observation = {
  title_missing: 'observedTitles',
  title_multiple: 'observedTitles',
  heading_missing: 'observedHeadings',
  heading_multiple: 'observedHeadings',
  description_missing: 'observedDescriptions',
  description_multiple: 'observedDescriptions',
  language_missing: 'observedLang',
  noindex: 'observedNoindex',
  alt_missing: 'observedAlt',
  canonical_multiple: 'observedCanonicals',
  jsonld_malformed: 'observedJsonLd',
  http_error: 'statusHttp',
  canonical_target: 'observedCanonicalTarget',
  hreflang_target: 'observedInvalidAlternates',
  hreflang_return: 'observedMissingReturns',
  title_duplicate: 'auOtherTitles',
  description_duplicate: 'auOtherMeta',
  heading_duplicate: 'auOtherH1',
  content_duplicate: 'auOtherContent',
  redirect_chain: 'observedRedirectHops',
  meta_refresh: 'observedRefresh',
  content_thin: 'observedMainWords',
  title_long: 'auObsTitleChars',
  title_short: 'auObsTitleChars',
  description_long: 'auObsDescriptionChars',
  description_short: 'auObsDescriptionChars',
  title_heading_same: 'auObsTitleHeading',
  text_encoding: 'auObsEncoding',
  robots_nofollow: 'auObsNofollow',
  canonical_missing: 'auObsCanonicalMissing',
  hreflang_invalid: 'auObsInvalidCodes',
  hreflang_self: 'auObsLanguages',
  sitemap_noindex: 'observedNoindex',
  sitemap_canonical: 'auObsCanonicalOther',
  html_large: 'auObsBytes',
  link_broken: 'auObsLinkBroken',
  link_redirect: 'auObsLinkRedirect',
  link_noindex: 'auObsLinkNoindex',
  link_canonical: 'auObsLinkCanonical',
  link_nofollow: 'auObsLinkNofollow',
  anchor_empty: 'auObsAnchorEmpty',
  anchor_generic: 'auObsAnchorGeneric',
  anchor_conflict: 'auObsAnchorConflict',
  link_body_missing: 'auObsBodyLinks',
  links_orphan: 'auObsIncoming',
  links_weak: 'auObsIncoming',
  image_unsized: 'auObsUnsized',
  mixed_content: 'auObsMixed',
  form_insecure: 'auObsForms',
  link_script: 'auObsScriptLinks',
  structured_fields: 'auObsProfileFields',
  structured_untyped: 'auObsUntyped',
  hsts_missing: 'auObsHstsMissing',
  security_headers: 'auObsHeadersMissing',
  response_slow: 'auObsTtfb',
  response_very_slow: 'auObsTtfb',
  viewport_missing: 'auObsViewportMissing',
  sitemap_missing: 'auObsSitemapMissing',
  links_dead_end: 'axCheckOutgoingFail',
  content_short: 'observedMainWords',
  content_script_only: 'observedMainWords',
  external_link_broken: 'auObsExternalBroken',
  external_link_redirect: 'auObsExternalRedirect',
  external_link_insecure: 'auObsExternalInsecure',
  external_anchor_empty: 'auObsExternalEmpty',
  link_environment: 'auObsEnvironment',
  link_redirect_broken: 'auObsLoops',
  link_self: 'auObsSelf',
  links_navigation_only: 'auObsIncoming',
  depth_high: 'auObsDepth',
  sitemap_redirect: 'auObsListedRedirects',
  sitemap_error: 'auObsListingErrors',
  sitemap_blocked: 'auObsListingBlocked',
  sitemap_unreadable: 'auObsListingFiles',
  hreflang_duplicate: 'auObsDuplicateAlternates',
  hreflang_default: 'auObsLanguages',
  hreflang_canonical: 'auObsCanonicalTargets',
  dom_large: 'auObsElements',
  rendered_content_delta: 'auObsRenderWords',
  rendered_metadata_delta: 'auObsRenderMeta',
  rendered_links_delta: 'auObsRenderLinks',
  render_script_error: 'auObsRenderErrors',
  render_resource_blocked: 'auObsRenderBlocked',
  http_redirect_missing: 'auObsHttpServed',
  http_redirect_temporary: 'auObsHttpTemporary',
  link_http_internal: 'auObsHttpLinks',
  device_content_delta: 'auObsDeviceWords',
  device_metadata_delta: 'auObsDeviceMeta',
  device_structured_missing: 'auObsDeviceStructured',
  device_links_missing: 'auObsDeviceLinks',
  mobile_alternate_invalid: 'auObsMobileAlternate',
  soft_404: 'auPossibleMissing',
  asset_broken: 'auObsBrokenFiles',
  asset_empty: 'auObsEmptyFiles',
  asset_type: 'auObsWrongTypes',
  asset_cache: 'auObsMissingCache',
  asset_slow: 'auObsSlowFiles',
  asset_large: 'auObsLargeFiles',
  viewport_fixed: 'auObsViewportFixed',
} as const satisfies Record<Rule, Label>
export const advice = (rule: Rule) => `fix_${rule}` as const
const yesNo = new Set<Rule>([
  'noindex',
  'language_missing',
  'canonical_target',
  'meta_refresh',
  'title_heading_same',
  'text_encoding',
  'robots_nofollow',
  'canonical_missing',
  'sitemap_noindex',
  'sitemap_canonical',
  'hsts_missing',
  'viewport_missing',
  'sitemap_missing',
  'links_dead_end',
  'rendered_metadata_delta',
  'http_redirect_missing',
  'http_redirect_temporary',
  'device_content_delta',
  'device_metadata_delta',
  'mobile_alternate_invalid',
  'viewport_fixed',
  'soft_404',
])
// The page has none of what the rule looks for. A zero would read like a measurement.
const absent = new Set<Rule>(['title_missing', 'heading_missing', 'description_missing'])
// Rule set 9 stores the time to the first byte as the count of a slow answer.
const milliseconds = new Set<Rule>(['response_slow', 'response_very_slow'])
export function measured({ rule, status, count }: Finding, t: Translate) {
  if (rule !== 'http_error' && status !== null && status !== 200) return '–'
  if (
    !count &&
    (rule === 'rendered_content_delta' ||
      rule === 'rendered_links_delta' ||
      rule === 'device_structured_missing')
  )
    return '–'
  if (!count && absent.has(rule)) return t('fdAbsent')
  if (milliseconds.has(rule)) return t('auMilliseconds', { count })
  return yesNo.has(rule) ? t(count ? 'yes' : 'no') : String(count)
}
// Browser protections besides HSTS that security_headers checks. The crawl log
// stores them as bits: 2 CSP, 4 nosniff, 8 X-Frame-Options, 16 Referrer-Policy.
// A CSP frame-ancestors directive also protects against framing.
export function missingSecurityHeaders(technical: Observations['technical']) {
  if (technical?.headers === undefined) return []
  const bits = technical.headers
  const framed =
    !!(bits & 8) ||
    (technical.response?.frameAncestors ??
      /(?:^|;)\s*frame-ancestors\s/i.test(technical.response?.csp ?? ''))
  return [
    !(bits & 2) && 'Content-Security-Policy',
    !framed && 'X-Frame-Options',
    !(bits & 4) && 'X-Content-Type-Options',
    !(bits & 16) && 'Referrer-Policy',
  ].filter((name) => name !== false)
}
// The compared page and the requested target carry a rule-specific meaning.
const peerLabel: Partial<Record<Rule, Label>> = {
  title_duplicate: 'auProofPeer',
  description_duplicate: 'auProofPeer',
  heading_duplicate: 'auProofPeer',
  content_duplicate: 'auProofPeer',
  hreflang_return: 'auProofReturnPeer',
}
const targetLabel: Partial<Record<Rule, Label>> = {
  http_error: 'requestedPath',
  canonical_target: 'auCanonicalTarget',
  sitemap_canonical: 'auCanonicalTarget',
  hreflang_target: 'auProofAlternate',
  redirect_chain: 'auProofRedirectStart',
}
function proofLines(item: Finding, t: Translate) {
  const lines: [string, string][] = []
  const target = targetLabel[item.rule]
  if (item.requested && target && item.requested !== item.path) lines.push([t(target), item.requested])
  const peer = peerLabel[item.rule]
  if (item.from && peer) lines.push([t(peer), item.from])
  else if (item.from && item.placement)
    lines.push([t('linkedFrom'), item.from + ' · ' + t(`place_${item.placement}`)])
  return lines
}
export function instructions(
  item: Finding & { domain: string; host?: string | undefined },
  t: Translate,
) {
  return [
    (item.host ?? item.domain) + item.path,
    t(item.rule),
    t(observation[item.rule]) + ' · ' + measured(item, t),
    item.status === null ? t('exportSource') : item.rule !== 'http_error' && 'HTTP ' + item.status,
    ...proofLines(item, t).map(([label, value]) => label + ' ' + value),
    t(advice(item.rule)),
    t(
      item.status === null
        ? 'auVerifyExport'
        : item.rule === 'http_error' && item.from
          ? 'verifyLink'
          : 'verifyChange',
    ),
  ]
    .filter(Boolean)
    .join('\n')
}
export function Measurement({
  value,
  technical,
}: {
  value: Finding
  technical?: Observations['technical']
}) {
  const { t } = usePage()
  const { rule, path, excerpt, status } = value
  const headers = rule === 'security_headers' ? missingSecurityHeaders(technical) : []
  return (
    <div className="measure">
      <div className="actions">
        <bdi className="url-path">{path}</bdi>
        <span>
          {t(observation[rule])} · <strong>{measured(value, t)}</strong>
        </span>
        {rule !== 'http_error' && status !== null && <span className="sub">HTTP {status}</span>}
      </div>
      {excerpt && <bdi className="excerpt">{excerpt}</bdi>}
      {headers.length > 0 && <div className="sub">{headers.join(', ')}</div>}
      {proofLines(value, t).map(([label, detail]) => (
        <div className="sub" key={label}>
          {label} <bdi>{detail}</bdi>
        </div>
      ))}
    </div>
  )
}
type State = ActionPackage['state']
export const tones = {
  open: 'blue',
  waiting: 'purple',
  declined: 'neutral',
  expired: 'neutral',
  fixed: 'teal',
  improved: 'teal',
  unchanged: 'neutral',
  worse: 'amber',
  not_comparable: 'amber',
  not_checked: 'amber',
  still_present: 'red',
} as const satisfies Record<State, Tone>
export function WorkState({ state }: { state: State }) {
  const { t } = usePage()
  return (
    <Badge
      tone={tones[state]}
      icon={
        state === 'fixed'
          ? 'done'
          : state === 'waiting'
            ? 'clock'
            : state === 'still_present'
              ? 'error'
              : 'list'
      }
    >
      {t(state === 'unchanged' ? 'acSameSearch' : state)}
    </Badge>
  )
}
// Expiry is time-based even if the workspace has no new activity.
export function useDeadlines(deadlines: readonly number[]) {
  const subscribe = useCallback(
    (notify: () => void) => {
      let timer: number | undefined
      const check = () => {
        const now = Date.now()
        const next = Math.min(...deadlines.filter((time) => time > now))
        if (Number.isFinite(next))
          timer = window.setTimeout(
            () => {
              notify()
              check()
            },
            Math.min(next - now, 3600000),
          )
      }
      check()
      return () => window.clearTimeout(timer)
    },
    [deadlines],
  )
  return useSyncExternalStore(subscribe, () => {
    const now = Date.now()
    return Math.max(0, ...deadlines.filter((time) => time <= now))
  })
}
export function useExpired(expiresAt: number) {
  const deadlines = useMemo(() => [expiresAt], [expiresAt])
  return useDeadlines(deadlines) >= expiresAt
}
// Works on every page, with or without a website (the tools under /tools too).
export function useCommand(scope?: string) {
  const { feed, generation, path, site, search } = useSessionPage()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const current = useRef(0)
  const retry = useRef<(() => void) | undefined>(undefined)
  function dismiss() {
    retry.current = undefined
    setError(undefined)
  }
  useLayoutEffect(() => {
    // Drop a retry and unlock controls even when the caller stays mounted across scopes.
    retry.current = undefined
    setError(undefined)
    setBusy(false)
    return () => {
      current.current++
    }
  }, [path, site?.workspaceId, search.task, search.term, search.entry, search.tab, scope])
  function run<T>(send: () => Promise<T>, finished?: (v: T) => void) {
    if (busy) return
    const ref = ++current.current
    const active = () => current.current === ref && feed.getSnapshot().generation === generation
    setBusy(true)
    dismiss()
    send()
      .then((value) => {
        if (!active()) return
        finished?.(value)
        feed.refresh()
      })
      .catch((failure: unknown) => {
        if (!active()) return
        if (
          failure instanceof RequestError &&
          ['unauthorized', 'forbidden', 'not_found'].includes(failure.code) &&
          // A refused start says why. The page shows it instead of loading anew.
          !refusedState(failure)
        )
          feed.restart()
        else {
          if (repeatable(failure)) retry.current = () => run(send, finished)
          setError(failure)
        }
      })
      .finally(() => {
        if (active()) setBusy(false)
      })
  }
  return {
    run,
    error,
    busy,
    dismiss,
    retry: () => retry.current?.(),
    retryable: error !== undefined && repeatable(error),
  }
}
// The same request may be sent again: nothing happened (now) or after a wait (later).
const repeatable = (error: unknown) => {
  const rule = retryOf(error)
  return rule === 'now' || rule === 'later'
}

// The short reference of a refused request, small and copyable. The full request ID
// goes into "Report a problem" and finds the log lines.
export function ProblemReference({ error }: { error: unknown }) {
  const { t } = useSessionPage()
  if (!(error instanceof RequestError) || !error.id) return null
  const value = shortReference(error.id)
  const copy = t('fvCopyReference')
  const shown = t('fvReference', { id: value })
  return (
    <span className="es-fine es-code">
      <Button
        variant="link"
        title={copy}
        aria-label={shown + ', ' + copy}
        onClick={() => {
          // Copying is a convenience: the reference stays visible either way.
          navigator.clipboard?.writeText(value).catch(() => undefined)
        }}
      >
        <code>{shown}</code>
      </Button>
    </span>
  )
}
type LoadProblemProps =
  { error: unknown; retry?: () => void } | { query: { error: unknown; refetch: () => Promise<unknown> } }

export function LoadProblem(props: LoadProblemProps & { priceCheck?: boolean }) {
  const { error, retry } =
    'query' in props
      ? {
          error: props.query.error,
          retry: () => {
            props.query.refetch().catch(() => undefined)
          },
        }
      : props
  const { t, feed } = useSessionPage()
  useLayoutEffect(() => {
    if (!(error instanceof RequestError)) return
    if (error.code === 'unauthorized' || error.code === 'forbidden') feed.fail(error)
    else if (error.code === 'not_found') feed.refresh()
  }, [error, feed])
  const expired = error instanceof RequestError && error.code === 'detail_expired'
  const update = error instanceof RequestError && error.code === 'update'
  // no: no button. reload: read the current state again. now and later: the same request.
  const rule = retryOf(error)
  const wait = error instanceof RequestError && rule === 'later' ? error.retryAfter : undefined
  const reference = error instanceof RequestError && error.id !== undefined
  return (
    <Panel>
      <Notice
        title={t(errorLabel(error))}
        tone={expired ? 'amber' : 'red'}
        alert={!expired}
        description={
          expired || wait !== undefined || reference ? (
            <>
              {expired && t('expiredInfo') + ' '}
              {wait !== undefined && t('fvRetryAfter', { seconds: wait }) + ' '}
              <ProblemReference error={error} />
            </>
          ) : null
        }
        action={
          update || (rule === 'reload' && !retry) ? (
            <Button icon="refresh" onClick={reloadPage}>
              {t('reload')}
            </Button>
          ) : rule === 'reload' && retry && !props.priceCheck ? (
            <Button icon="refresh" onClick={retry}>
              {t('reload')}
            </Button>
          ) : retry && !expired && rule !== 'no' ? (
            <Button icon="refresh" onClick={retry}>
              {t(props.priceCheck ? 'ppRetryPrice' : 'retry')}
            </Button>
          ) : null
        }
      />
    </Panel>
  )
}
