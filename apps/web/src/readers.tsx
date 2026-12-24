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
import { Button, Check, Dialog, Field, LockedField, Loading, Notice, Select } from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useDeadlines } from './evidence.tsx'
import type { Label } from './messages.ts'
import { SettingDialog, SettingRow, SettingsSection } from './site-settings-form.tsx'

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

function ReaderScope({ value }: { value: Pick<Reader | AccessRequest, 'scope' | 'measurements'> }) {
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

// One window chooses the scope and confirms it. The key itself follows in its own.
function IssueDialog({ close, done }: { close: () => void; done: (value: Issued) => void }) {
  const { client, site, t, feed } = usePage()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<AccessRequest['kind']>('mcp')
  const [lifetime, setLifetime] = useState<Lifetime>('')
  const [market, setMarket] = useState(false)
  const [selected, setSelected] = useState<NonNullable<AccessRequest['measurements']>>({})
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const available = MeasurementFeature.options.filter((name) => approval(site, name))
  // A background update can replace a connection while the window is open.
  const share = available.filter((name) => selected[name] === approval(site, name))
  const access = {
    scope: market ? ('audit:read market:read' as const) : ('audit:read' as const),
    ...(share.length > 0 && {
      measurements: Object.fromEntries(share.map((key) => [key, selected[key]])),
    }),
  }
  async function issue() {
    setBusy(true)
    setFailure(undefined)
    try {
      done(
        await client.issueReader({
          requestId: crypto.randomUUID(),
          client: name,
          domain: site.domain,
          kind,
          ...access,
          ...(lifetime && { lifetimeDays: ReaderLifetime.parse(Number(lifetime)) }),
          confirmed: true,
        }),
      )
    } catch (error) {
      setFailure(error)
      setBusy(false)
    } finally {
      feed.refresh()
    }
  }
  return (
    <SettingDialog
      title={t('issueKey')}
      label={t('issueKey')}
      close={close}
      save={() => {
        issue().catch(feed.fail)
      }}
      busy={busy}
      blocked={!ClientName.safeParse(name).success}
      notice={
        failure !== undefined && (
          <Notice
            tone="red"
            alert
            title={t(
              failure instanceof RequestError && failure.code === 'conflict'
                ? 'grantDuplicate'
                : errorLabel(failure),
            )}
          />
        )
      }
    >
      <p className="sub">{t('readerHelp')}</p>
      <div className="stack compact">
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
      </div>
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
      <div className="field">
        <span>{t('keyLifetime')}</span>
        <Select
          label={t('keyLifetime')}
          value={lifetime}
          options={lifetimes.map((value) => ({ value, label: t(lifetimeLabel[value]) }))}
          change={setLifetime}
        />
      </div>
      <div className="stack compact">
        <Check label={t('readerIncludeMarket')} checked={market} change={setMarket} />
        {market && <p className="sub">{t('readerMarketHelp')}</p>}
        {available.map((key) => (
          <Check
            key={key}
            label={t(measurementLabel[key])}
            checked={share.includes(key)}
            change={(enabled) =>
              setSelected({ ...selected, [key]: enabled ? approval(site, key) : undefined })
            }
          />
        ))}
        {share.length > 0 && <p className="sub">{t('readerMeasurements')}</p>}
      </div>
      <dl>
        <dt>{t('site')}</dt>
        <dd>{site.domain}</dd>
        <dt>{t('access')}</dt>
        <dd>
          <ReaderScope value={access} />
        </dd>
      </dl>
      <p>{t('readerConfirm')}</p>
    </SettingDialog>
  )
}

export function ReadersPanel({ transferActive = false }: { transferActive?: boolean }) {
  const { client, site, t, locale, generation, feed } = usePage()
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState<Reader>()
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
  const pendingOAuth = pending ? oauthMap.get(pending.id) : undefined
  const pendingDisplay = pendingOAuth?.clientName ?? pending?.client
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
      await client.revokeReader(pending.id)
      setRevoked(true)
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
      <SettingsSection title={t('readerKeys')} subtitle={t('readerIntro')}>
        <SettingRow
          label={t('mcpOAuthEndpoint')}
          value={<code>{mcpEndpoint}</code>}
          action={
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
          }
        />
      </SettingsSection>
      <SettingsSection
        title={t('activeReaders')}
        tools={
          <Button
            icon="plus"
            variant={adding || pending || issued || transferActive ? 'plain' : 'primary'}
            onClick={() => {
              setRevoked(false)
              setFailure(undefined)
              setAdding(true)
            }}
          >
            {t('issueKey')}
          </Button>
        }
      >
        {failure !== undefined && <Notice tone="red" alert title={t(errorLabel(failure))} />}
        {revoked && <Notice tone="teal" icon="done" title={t('revokedKey')} />}
        {list.isError ? (
          <LoadProblem query={list} />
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
      </SettingsSection>
      {adding && (
        <IssueDialog
          close={() => setAdding(false)}
          done={(value) => {
            setAdding(false)
            if (feed.getSnapshot().generation === generation && value.workspaceId === site.workspaceId)
              setIssued(value)
          }}
        />
      )}
      {pending && (
        <Dialog title={t('revokeTitle')} close={close} closeLabel={t('close')}>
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
                {pending.expires === null ? t('untilRevoked') : displayDate(pending.expires, locale)}
              </dd>
            </dl>
            <p>{t('revokeHelp')}</p>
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
                {t('revokeKey')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {issued && <Secret value={issued} close={() => setIssued(undefined)} />}
    </>
  )
}
