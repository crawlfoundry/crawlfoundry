import { useState } from 'react'
import { Badge, Button, Check, Dialog, Field, Notice, Panel, Select } from '@crawlfoundry/ui'
import {
  AuditAlertRule,
  type AuditNotice,
  type SaveAuditPreferences,
} from '@crawlfoundry/contracts/audit-preferences'
import { usePage } from './context.ts'
import { useAuditRules } from './audit-alert-state.ts'
import { auditTime } from './audit-runs.tsx'
import { errorLabel } from './api.ts'
import { LoadProblem } from './evidence.tsx'

const triggers = {
  failed: 'aaFailed',
  cancelled: 'aaCancelled',
  partial: 'aaPartial',
  schedule: 'aaSchedule',
  findings: 'aaFindings',
} as const
const recipients = { managers: 'aaManagers', editors: 'aaEditors', members: 'aaMembers' } as const
const states = {
  failed: 'failed',
  blocked: 'aaBlocked',
  unresolved: 'aaUnresolved',
  cancelled: 'cancelled',
  missed: 'faPlanMissed',
} as const

function AuditMessage({ item }: { item: AuditNotice }) {
  const { t, site, locale, openSite } = usePage()
  const { kind, auditId, operationId, scheduled, plannedAt, at, state, count } = item
  const title =
    kind === 'findings' && count
      ? t(item.severity === 'warning' ? 'aaMixedCount' : 'aaErrorCount', { count })
      : t(kind === 'failed' && state ? states[state] : triggers[kind])
  return (
    <Notice
      icon={scheduled ? 'clock' : 'warning'}
      tone={kind === 'failed' || (kind === 'findings' && item.severity === 'error') ? 'red' : 'amber'}
      title={title}
      description={
        <>
          {t(scheduled ? 'aaScheduled' : 'aaSingle')} · {auditTime(at, locale)}
          {kind === 'schedule' && state && ' · ' + t(states[state])}
          {plannedAt && (
            <span className="sub">{t('aaPlanned', { date: auditTime(plannedAt, locale) })}</span>
          )}
          {kind === 'schedule' && <span className="sub">{t('aaReviewPlan')}</span>}
        </>
      }
      action={
        auditId ? (
          <Button
            onClick={() =>
              openSite(site, '/audit', {
                report: auditId,
                ...(kind === 'findings' && { ansicht: 'findings' as const }),
              })
            }
          >
            {t('seeResult')}
          </Button>
        ) : operationId ? (
          <Button onClick={() => openSite(site, '/lauf', { job: operationId, from: 'history' })}>
            {t('openRun')}
          </Button>
        ) : null
      }
    />
  )
}

function RuleEditor({
  value,
  change,
  series,
}: {
  value: AuditAlertRule
  change: (next: AuditAlertRule) => void
  series: boolean
}) {
  const { t } = usePage()
  const label = t(series ? 'aaScheduleRule' : 'aaWebsiteRule')
  const findings = value.triggers.includes('findings')
  const invalidThreshold = !AuditAlertRule.shape.threshold.safeParse(value.threshold).success
  return (
    <div className="stack compact" role="group" aria-label={label}>
      <strong>{label}</strong>
      <Check
        label={t('aaEnable')}
        checked={value.enabled}
        change={(enabled) => change({ ...value, enabled })}
      />
      {value.enabled && (
        <>
          <div className="field">
            <span>{t('aaAudience')}</span>
            <Select
              label={t('aaAudience')}
              value={value.recipients}
              options={AuditAlertRule.shape.recipients.options.map((id) => ({
                value: id,
                label: t(recipients[id]),
              }))}
              change={(recipients) => change({ ...value, recipients })}
            />
          </div>
          <strong>{t('aaWhen')}</strong>
          {AuditAlertRule.shape.triggers.element.options.map((id) => (
            <Check
              key={id}
              label={t(triggers[id])}
              checked={value.triggers.includes(id)}
              change={(add) =>
                change({
                  ...value,
                  triggers: add ? [...value.triggers, id] : value.triggers.filter((v) => v !== id),
                })
              }
            />
          ))}
          {!value.triggers.length && <Notice tone="amber" title={t('aaTriggerRequired')} />}
          {findings && (
            <div className="field">
              <span>{t('aaCount')}</span>
              <Select
                label={t('aaCount')}
                value={value.severity}
                options={[
                  { value: 'error', label: t('aaErrors') },
                  { value: 'warning', label: t('aaWarnings') },
                ]}
                change={(severity) => change({ ...value, severity })}
              />
            </div>
          )}
        </>
      )}
      {((value.enabled && findings) || invalidThreshold) && (
        <Field
          label={t('aaThreshold')}
          type="text"
          value={String(value.threshold || '')}
          maxLength={5}
          change={(text) => {
            if (/^\d*$/.test(text)) change({ ...value, threshold: Number(text) })
          }}
        />
      )}
      {invalidThreshold && <Notice tone="amber" title={t('aaThresholdInvalid')} />}
    </div>
  )
}

function AlertDialog({
  rules,
  settings,
  close,
}: {
  rules: ReturnType<typeof useAuditRules>
  settings: SaveAuditPreferences
  close: () => void
}) {
  const { t, site } = usePage()
  const { busy, query, error, save } = rules
  const [revision] = useState(settings.revision)
  const [alerts, setAlerts] = useState(settings.alerts)
  const [override, setOverride] = useState(!!settings.seriesAlerts)
  const [scheduled, setScheduled] = useState(settings.seriesAlerts)
  const seriesAlerts = scheduled ?? alerts
  const stale = revision !== settings.revision
  const valid =
    AuditAlertRule.safeParse(alerts).success &&
    (!override || AuditAlertRule.safeParse(seriesAlerts).success)
  return (
    <Dialog
      title={t('aaManage')}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="stack fa-confirm">
        <strong>
          <bdi>{site.domain}</bdi>
        </strong>
        <p>{t('aaInfo')}</p>
        <fieldset className="settings-fields" disabled={busy || stale}>
          <RuleEditor value={alerts} change={setAlerts} series={false} />
          <Check
            label={t('aaOverride')}
            checked={override}
            change={(enabled) => {
              if (enabled && !scheduled) setScheduled(alerts)
              setOverride(enabled)
            }}
          />
          <p className="sub">{t(override ? 'aaSeparate' : 'aaInherit')}</p>
          {override && <RuleEditor value={seriesAlerts} change={setScheduled} series />}
        </fieldset>
        {stale ? (
          <Notice alert tone="amber" title={t('aaChanged')} />
        ) : (
          error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />
        )}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={busy || stale || query.isPlaceholderData || !valid}
            onClick={() =>
              save(
                {
                  revision,
                  profiles: settings.profiles,
                  alerts,
                  ...(override && { seriesAlerts }),
                },
                close,
              )
            }
          >
            {t('save')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export function AuditAlerts() {
  const { t, site } = usePage()
  const rules = useAuditRules()
  const { query, settings } = rules
  const [open, setOpen] = useState(false)
  if (query.isError)
    return (
      <LoadProblem
        error={query.error}
        retry={() => {
          query.refetch().catch(() => undefined)
        }}
      />
    )
  const [latest, ...older] = query.data?.notices ?? []
  if (!latest && !settings) return null
  const dialog = open && settings && (
    <AlertDialog key={site.workspaceId} rules={rules} settings={settings} close={() => setOpen(false)} />
  )
  // Without a notice the rules stay one quiet line instead of an empty panel.
  if (!latest && settings)
    return (
      <div className="as-alert-bar">
        <span className="sub">{t('aaTitle')}</span>
        <Badge tone={settings.alerts.enabled ? 'teal' : 'neutral'}>
          {t('aaWebsiteRule')} · {t(settings.alerts.enabled ? 'aaOn' : 'aaOff')}
        </Badge>
        {settings.seriesAlerts && (
          <Badge tone={settings.seriesAlerts.enabled ? 'teal' : 'neutral'}>
            {t('aaScheduleRule')} · {t(settings.seriesAlerts.enabled ? 'aaOn' : 'aaOff')}
          </Badge>
        )}
        <Button
          variant="ghost"
          icon="settings"
          onClick={() => {
            rules.dismiss()
            setOpen(true)
          }}
        >
          {t('aaManage')}
        </Button>
        {dialog}
      </div>
    )
  return (
    <Panel
      title={t('aaTitle')}
      tools={
        settings && (
          <Button
            icon="settings"
            onClick={() => {
              rules.dismiss()
              setOpen(true)
            }}
          >
            {t('aaManage')}
          </Button>
        )
      }
    >
      <div className="feature-pad stack compact">
        {settings && (
          <div className="actions">
            <Badge tone={settings.alerts.enabled ? 'teal' : 'neutral'}>
              {t('aaWebsiteRule')} · {t(settings.alerts.enabled ? 'aaOn' : 'aaOff')}
            </Badge>
            {settings.seriesAlerts && (
              <Badge tone={settings.seriesAlerts.enabled ? 'teal' : 'neutral'}>
                {t('aaScheduleRule')} · {t(settings.seriesAlerts.enabled ? 'aaOn' : 'aaOff')}
              </Badge>
            )}
          </div>
        )}
        {latest && <AuditMessage item={latest} />}
        {!!older.length && (
          <details className="fa-scope">
            <summary>{t('aaMore', { count: older.length })}</summary>
            <div className="stack compact">
              {older.map((item) => (
                <AuditMessage key={item.id} item={item} />
              ))}
            </div>
          </details>
        )}
        {!latest && (settings?.alerts.enabled || settings?.seriesAlerts?.enabled) && (
          <p className="sub">{t('aaNone')}</p>
        )}
      </div>
      {dialog}
    </Panel>
  )
}
