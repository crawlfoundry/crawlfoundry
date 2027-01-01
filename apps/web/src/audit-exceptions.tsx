import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Field, Notice, Segments, ToolButton } from '@crawlfoundry/ui'
import { isActive, SaveException, type AuditException } from '@crawlfoundry/contracts/audit-preferences'
import type { Rule } from '@crawlfoundry/contracts/evidence'
import { errorLabel } from './api.ts'
import { useAuditOptions } from './audit-alert-state.ts'
import { useExceptionsApi } from './audit-exceptions-api.ts'
import { useLocalHidden } from './audit-preferences.tsx'
import { auditTime } from './audit-time.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { Paged } from './paged.tsx'
import { useBinned } from './trash-api.ts'

// Exceptions live on the server for the whole team. Rules hidden in this browser
// before become exceptions for the whole website once, then the browser forgets them.
export function useExceptions() {
  const { site, t } = usePage()
  const api = useExceptionsApi()
  const local = useLocalHidden()
  const { query, queryKey } = useAuditOptions('audit-exceptions', async (signal) => {
    const stored = await api.list(signal)
    if (!local.rules.length || !site.canStart) return stored
    const known = new Set(stored.exceptions.map((entry) => entry.rule))
    const missing = local.rules.filter((rule) => !known.has(rule))
    if (missing.length)
      await api.save(missing.map((rule) => ({ rule, scope: 'site', reason: t('axFromBrowser') })))
    local.forget()
    return missing.length ? api.list(signal) : stored
  })
  const now = Date.now()
  const entries = query.data?.exceptions ?? []
  return {
    entries,
    queryKey,
    // Rules the team accepts for the whole website.
    accepted: entries
      .filter((entry) => entry.scope === 'site' && isActive(entry, now))
      .map((entry) => entry.rule),
  }
}

export function RuleExceptions({ rule }: { rule: Rule }) {
  const { t, site } = usePage()
  const { entries, queryKey } = useExceptions()
  const [open, setOpen] = useState(false)
  const own = entries.filter((entry) => entry.rule === rule)
  if (!own.length && !site.canStart) return null
  return (
    <>
      <ToolButton
        icon="unwatch"
        label={own.length ? t('axTitleCount', { count: own.length }) : t('axTitle')}
        onClick={() => setOpen(true)}
      />
      {open && (
        <ExceptionDialog rule={rule} own={own} queryKey={queryKey} close={() => setOpen(false)} />
      )}
    </>
  )
}

const places = { site: 'axSite', folder: 'axFolder', page: 'axPage' } as const
type Scope = keyof typeof places
function ExceptionDialog({
  rule,
  own,
  queryKey,
  close,
}: {
  rule: Rule
  own: AuditException[]
  queryKey: readonly unknown[]
  close: () => void
}) {
  const { t, site } = usePage()
  const api = useExceptionsApi()
  const cache = useQueryClient()
  const { run, busy, error } = useCommand()
  const binned = useBinned()
  const [scope, setScope] = useState<Scope>('site')
  const [path, setPath] = useState('')
  const [reason, setReason] = useState('')
  const [until, setUntil] = useState('')
  const refresh = () => {
    cache.invalidateQueries({ queryKey }).catch(() => undefined)
  }
  const folder = scope === 'folder' && !path.trim().endsWith('/') ? '/' : ''
  const entry = SaveException.safeParse({
    rule,
    scope,
    ...(scope !== 'site' && { path: path.trim() + folder }),
    reason,
    // The exception covers the chosen day to its end.
    ...(until && { expiresAt: new Date(until + 'T23:59:59').getTime() }),
  })
  const add = (exceptions: SaveException[]) =>
    run(
      () => api.save(exceptions),
      () => {
        setReason('')
        setPath('')
        setUntil('')
        refresh()
      },
    )
  return (
    <Dialog
      title={t('axTitle')}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
      settled={!reason && !path && !until}
    >
      <div className="stack">
        <p className="sub">{t('axInfo')}</p>
        {own.length > 0 && (
          <Paged items={own}>
            {(shown) => (
              <div>
                {shown.map((item) => (
                  <ExceptionLine
                    key={item.exceptionId}
                    item={item}
                    busy={busy}
                    remove={() =>
                      run(
                        () => api.remove(item.exceptionId),
                        () => {
                          binned({
                            kind: 'audit.exception',
                            items: [item.exceptionId],
                            name: t(rule) + (item.path ? ' ' + item.path : ''),
                          })
                          refresh()
                        },
                      )
                    }
                  />
                ))}
              </div>
            )}
          </Paged>
        )}
        {site.canStart && (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              if (entry.success) add([entry.data])
            }}
          >
            <Segments
              label={t('axScope')}
              value={scope}
              options={Object.entries(places).map(([value, label]) => ({
                value: value as Scope,
                label: t(label),
              }))}
              change={setScope}
            />
            {scope !== 'site' && (
              <Field
                type="text"
                label={t(scope === 'page' ? 'axPagePath' : 'axFolderPath')}
                value={path}
                change={setPath}
                placeholder={scope === 'page' ? '/kontakt' : '/archiv/'}
                maxLength={600}
              />
            )}
            <Field type="text" label={t('axReason')} value={reason} change={setReason} maxLength={500} />
            <Field type="date" optional label={t('axUntil')} value={until} change={setUntil} />
            {error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />}
            <div className="actions end">
              <Button type="submit" variant="primary" disabled={busy || !entry.success}>
                {t('axAdd')}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  )
}

function ExceptionLine({
  item,
  busy,
  remove,
}: {
  item: AuditException
  busy: boolean
  remove: () => void
}) {
  const { t, site, locale } = usePage()
  const active = isActive(item, Date.now())
  const place = item.path ?? t('axSite')
  return (
    <div className="ax-line">
      <div>
        <strong>
          <bdi>{place}</bdi>
        </strong>
        <p className="truncate" title={item.reason}>
          <bdi>{item.reason}</bdi>
        </p>
        <p className="sub">
          {t('axBy', {
            name: item.createdBy ?? t('axFormer'),
            date: auditTime(item.createdAt, locale),
          })}
          {item.expiresAt !== null &&
            ' · ' + t(active ? 'axEnds' : 'axEnded', { date: auditTime(item.expiresAt, locale) })}
        </p>
      </div>
      {site.canStart && (
        <Button
          icon="close"
          variant="ghost"
          disabled={busy}
          aria-label={t('axRemove') + ' · ' + place}
          onClick={remove}
        />
      )}
    </div>
  )
}
