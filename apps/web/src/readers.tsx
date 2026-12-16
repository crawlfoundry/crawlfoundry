import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ClientName,
  approvedFeatures,
  MeasurementFeature,
  ReaderLifetime,
  type AccessRequest,
  type Issued,
  type Reader,
} from '@crawlfoundry/contracts/settings'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import {
  Badge,
  Button,
  Check,
  Dialog,
  Field,
  LockedField,
  Loading,
  Notice,
  Panel,
  Select,
} from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useDeadlines } from './evidence.tsx'
import type { Label } from './messages.ts'

const measurementLabel = {
  googleSearch: 'readerSearch',
  monitoring: 'readerTraffic',
  visibility: 'readerVisibility',
  content: 'readerContent',
} as const satisfies Record<MeasurementFeature, Label>

function approval(site: WorkspaceOverview, feature: MeasurementFeature) {
  if (!site.modules?.includes(feature)) return
  if (feature === 'visibility' || feature === 'content') return true
  const source = feature === 'googleSearch' ? site.indicators?.search : site.indicators?.traffic
  if (
    !source?.history?.canRefresh ||
    source.history.previousAccount ||
    ['access', 'mismatch', 'setup'].includes(source.management?.failure ?? '')
  )
    return
  return source.history.key
}

const lifetimes = ['', '30', '90', '365'] as const
type Lifetime = (typeof lifetimes)[number]
const lifetimeLabel = {
  '': 'untilRevoked',
  '30': 'lifetime30',
  '90': 'lifetime90',
  '365': 'lifetime365',
} as const satisfies Record<Lifetime, Label>

function ReaderScope({ value }: { value: Reader | AccessRequest }) {
  const { t } = usePage()
  const { measurements, scope } = value
  const features = Array.isArray(measurements)
    ? MeasurementFeature.options.filter((name) => measurements.includes(name))
    : approvedFeatures(measurements ?? {})
  return [
    t(scope === 'audit:read' ? 'readerAuditScope' : 'readerMarketScope'),
    ...features.map((name) => t(measurementLabel[name])),
  ].join(' · ')
}

function Secret({ value, close }: { value: Issued; close: () => void }) {
  const { t, locale } = usePage()
  const [copied, setCopied] = useState<Label>('copyKey')
  return (
    <Dialog title={t('oneTimeKey')} close={close} closeLabel={t('close')}>
      <div className="stack">
        <p>{t('oneTimeHint')}</p>
        <dl>
          <dt>{t('endpoint')}</dt>
          <dd>
            <code>{value.resource}</code>
          </dd>
          <dt>X-Crawl-Client</dt>
          <dd>
            <code>{value.client}</code>
          </dd>
          <dt>{t('access')}</dt>
          <dd>
            <ReaderScope value={value} />
          </dd>
          <dt>{t('keyLifetime')}</dt>
          <dd>{value.expires === null ? t('untilRevoked') : displayDate(value.expires, locale)}</dd>
        </dl>
        <LockedField label={t('keyValue')} value={value.token} secret />
        <div className="actions">
          <Button
            variant="primary"
            icon="copy"
            onClick={() => {
              navigator.clipboard
                .writeText(value.token)
                .then(() => setCopied('copied'))
                .catch(() => setCopied('copyFailed'))
            }}
          >
            {t(copied)}
          </Button>
          <Button onClick={close}>{t('gotIt')}</Button>
        </div>
      </div>
    </Dialog>
  )
}

export function ReadersPanel({ transferActive = false }: { transferActive?: boolean }) {
  const { client, site, t, locale, generation, feed } = usePage()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<AccessRequest['kind']>('mcp')
  const [lifetime, setLifetime] = useState<Lifetime>('')
  const [market, setMarket] = useState(false)
  const [selected, setSelected] = useState<NonNullable<AccessRequest['measurements']>>({})
  const available = MeasurementFeature.options.filter((name) => approval(site, name))
  // A background update can replace a connection between selection and confirmation.
  const share = available.filter((name) => selected[name] === approval(site, name))
  const [pending, setPending] = useState<AccessRequest | Reader>()
  const [issued, setIssued] = useState<Issued>()
  const [busy, setBusy] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const [copiedEndpoint, setCopiedEndpoint] = useState<Label>('copyEndpoint')
  const [failure, setFailure] = useState<unknown>()
  const mcpEndpoint = `${window.location.origin}/mcp`
  const list = useQuery({
    queryKey: ['readers', generation, site.workspaceId, site.accessRevision, site.revision],
    queryFn: ({ signal }) => client.readers(signal),
    gcTime: 0,
    retry: false,
  })
  const oauthList = useQuery({
    queryKey: ['oauth-connections', generation, site.workspaceId, site.accessRevision, site.revision],
    queryFn: ({ signal }) => client.oauthConnections(signal),
    gcTime: 0,
    retry: false,
  })
  const oauthMap = new Map((oauthList.data?.connections ?? []).map((item) => [item.grantId, item]))
  const readers = list.data?.readers ?? []
  const now = useDeadlines(readers.flatMap((item) => (item.expires === null ? [] : [item.expires])))
  const active = readers.filter((item) => item.expires === null || item.expires > now)
  const pendingOAuth = pending && 'id' in pending ? oauthMap.get(pending.id) : undefined
  const pendingDisplay =
    pending && 'id' in pending ? (pendingOAuth?.clientName ?? pending.client) : pending?.client
  useEffect(() => {
    if (!issued) return
    const hide = window.setTimeout(
      () => setIssued(undefined),
      Math.min(120000, Math.max(0, (issued.expires ?? Infinity) - Date.now())),
    )
    return () => window.clearTimeout(hide)
  }, [issued])
  const close = () => {
    if (!busy) setPending(undefined)
  }
  const confirm = async () => {
    if (!pending || busy) return
    setBusy(true)
    setFailure(undefined)
    setRevoked(false)
    try {
      if ('id' in pending) {
        await client.revokeReader(pending.id)
        setRevoked(true)
      } else {
        const value = await client.issueReader(pending)
        if (feed.getSnapshot().generation === generation && value.workspaceId === site.workspaceId)
          setIssued(value)
        setName('')
        setLifetime('')
        setMarket(false)
        setSelected({})
      }
      feed.refresh()
    } catch (error) {
      setFailure(error)
      list.refetch().catch(() => undefined)
      oauthList.refetch().catch(() => undefined)
    } finally {
      setBusy(false)
      setPending(undefined)
    }
  }
  return (
    <>
      <Panel
        title={t('readerKeys')}
        tools={
          <Badge icon="shield" tone="teal">
            {t('grantScope')}
          </Badge>
        }
      >
        <form
          className="settings-fields"
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy && ClientName.safeParse(name).success)
              setPending({
                requestId: crypto.randomUUID(),
                client: name,
                domain: site.domain,
                kind,
                scope: market ? 'audit:read market:read' : 'audit:read',
                ...(lifetime && { lifetimeDays: ReaderLifetime.parse(Number(lifetime)) }),
                ...(share.length > 0 && {
                  measurements: Object.fromEntries(share.map((key) => [key, selected[key]])),
                }),
                confirmed: true,
              })
          }}
        >
          <p>{t('readerHelp')}</p>
          <div className="field">
            <span>{t('protocol')}</span>
            <Select
              label={t('protocol')}
              value={kind}
              options={[
                { value: 'mcp', label: 'MCP · Streamable HTTP' },
                { value: 'api', label: 'REST API · v1' },
              ]}
              change={setKind}
            />
          </div>
          <Field
            type="text"
            name="client"
            label={t('clientName')}
            value={name}
            change={setName}
            maxLength={80}
            autoComplete="off"
          />
          <p className="sub">{t('clientTip')}</p>
          <div className="field">
            <span>{t('keyLifetime')}</span>
            <Select
              label={t('keyLifetime')}
              value={lifetime}
              options={lifetimes.map((value) => ({ value, label: t(lifetimeLabel[value]) }))}
              change={setLifetime}
              disabled={busy}
            />
          </div>
          <Check label={t('readerIncludeMarket')} checked={market} change={setMarket} disabled={busy} />
          {market && <p className="sub">{t('readerMarketHelp')}</p>}
          {available.map((key) => (
            <Check
              key={key}
              label={t(measurementLabel[key])}
              checked={share.includes(key)}
              disabled={busy}
              change={(enabled) =>
                setSelected({ ...selected, [key]: enabled ? approval(site, key) : undefined })
              }
            />
          ))}
          {share.length > 0 && <p className="sub">{t('readerMeasurements')}</p>}
          {failure !== undefined && (
            <Notice
              tone="red"
              alert
              title={t(
                failure instanceof RequestError && failure.code === 'conflict'
                  ? 'grantDuplicate'
                  : errorLabel(failure),
              )}
            />
          )}
          <div>
            <Button
              type="submit"
              variant={pending || issued || transferActive ? 'plain' : 'primary'}
              disabled={busy || !ClientName.safeParse(name).success}
            >
              {t('issueKey')}
            </Button>
          </div>
          <LockedField label={t('mcpOAuthEndpoint')} value={mcpEndpoint} />
          <div>
            <Button
              icon="copy"
              onClick={() => {
                navigator.clipboard
                  .writeText(mcpEndpoint)
                  .then(() => setCopiedEndpoint('copied'))
                  .catch(() => setCopiedEndpoint('copyFailed'))
              }}
            >
              {t(copiedEndpoint)}
            </Button>
          </div>
        </form>
      </Panel>
      <Panel title={t('activeReaders')}>
        {revoked && <Notice tone="teal" icon="done" title={t('revokedKey')} />}
        {list.isError ? (
          <LoadProblem
            error={list.error}
            retry={() => {
              list.refetch().catch(() => undefined)
            }}
          />
        ) : !list.data ? (
          <Loading label={t('loading')} />
        ) : !active.length ? (
          <p className="toolbar">{t('noReaders')}</p>
        ) : (
          active.map((item) => {
            const oauthInfo = oauthMap.get(item.id)
            const displayClient = oauthInfo ? oauthInfo.clientName : item.client
            return (
              <div className="setting-item" key={item.id}>
                <div className="stack compact">
                  <strong>
                    <bdi>{displayClient}</bdi> · {item.kind.toUpperCase()}
                    {oauthInfo ? ' · OAuth' : ''}
                  </strong>
                  <span className="sub">
                    <ReaderScope value={item} />
                  </span>
                  <span className="sub">
                    {t('lastUsed')}{' '}
                    {item.lastUsed === null ? t('neverUsed') : displayDate(item.lastUsed, locale)}
                    {item.expires !== null &&
                      ' · ' + t('validUntil') + ' ' + displayDate(item.expires, locale)}
                  </span>
                </div>
                <Button
                  aria-label={t('revokeKey') + ' · ' + displayClient}
                  onClick={() => setPending(item)}
                >
                  {t('revokeKey')}
                </Button>
              </div>
            )
          })
        )}
      </Panel>
      {pending && (
        <Dialog
          title={t('id' in pending ? 'revokeTitle' : 'grantTitle')}
          close={close}
          closeLabel={t('close')}
        >
          <div className="stack">
            <dl>
              <dt>{t('organization')}</dt>
              <dd>{site.organization}</dd>
              <dt>{t('site')}</dt>
              <dd>{site.domain}</dd>
              <dt>{t('clientName')}</dt>
              <dd>
                {pendingDisplay} · {pending.kind.toUpperCase()}
                {pendingOAuth ? ' · OAuth' : ''}
              </dd>
              <dt>{t('access')}</dt>
              <dd>
                <ReaderScope value={pending} />
              </dd>
              <dd>{t('grantScope')}</dd>
              <dt>{t('keyLifetime')}</dt>
              <dd>
                {'id' in pending
                  ? pending.expires === null
                    ? t('untilRevoked')
                    : displayDate(pending.expires, locale)
                  : t(
                      lifetimeLabel[
                        pending.lifetimeDays === undefined ? '' : (`${pending.lifetimeDays}` as const)
                      ],
                    )}
              </dd>
            </dl>
            {pending.scope === 'audit:read market:read' && !('id' in pending) && (
              <p>{t('readerMarketHelp')}</p>
            )}
            {pending.measurements && !('id' in pending) && <p>{t('readerMeasurements')}</p>}
            <p>{t('id' in pending ? 'revokeHelp' : 'readerConfirm')}</p>
            <div className="actions">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  confirm().catch(setFailure)
                }}
              >
                {t('id' in pending ? 'revokeKey' : 'issueKey')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {issued && <Secret value={issued} close={() => setIssued(undefined)} />}
    </>
  )
}
