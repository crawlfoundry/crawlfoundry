import { useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { Button, Dialog, Field, Notice } from '@crawlfoundry/ui'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { StructureFilter } from '@crawlfoundry/contracts/audit-insights'
import { searchSchema, usePage, type Search } from './context.ts'

const filters = searchSchema
  .pick({
    auditLens: true,
    auditCriterion: true,
    kind: true,
    order: true,
    direction: true,
  })
  .extend({ filter: StructureFilter.optional() })
const view = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  filters,
})
const preferences = z.strictObject({
  views: z.array(view),
  hidden: z.array(Rule).max(Rule.options.length),
})
const refresh = 'cf.audit.preferences'
function subscribe(changed: () => void) {
  window.addEventListener('storage', changed)
  window.addEventListener(refresh, changed)
  return () => {
    window.removeEventListener('storage', changed)
    window.removeEventListener(refresh, changed)
  }
}
const empty: z.infer<typeof preferences> = { views: [], hidden: [] }
function decode(value: string | null) {
  if (!value) return empty
  try {
    return preferences.parse(JSON.parse(value))
  } catch {
    return empty
  }
}

export function useAuditPreferences() {
  const { data, site } = usePage()
  const key = ['cf.audit', data.identity.subject, site.workspaceId, site.accessRevision].join('.')
  const [error, setError] = useState(false)
  const stored = useSyncExternalStore(subscribe, () => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  })
  const current = decode(stored)
  function write(next: Partial<z.infer<typeof preferences>>) {
    try {
      const value = preferences.parse({ ...decode(localStorage.getItem(key)), ...next })
      localStorage.setItem(key, JSON.stringify(value))
      window.dispatchEvent(new Event(refresh))
      setError(false)
      return true
    } catch {
      setError(true)
      return false
    }
  }
  return { ...current, write, error }
}

export function RuleVisibility({ rule }: { rule: Rule }) {
  const { t } = usePage()
  const { hidden, write, error } = useAuditPreferences()
  const muted = hidden.includes(rule)
  // Hiding is no longer offered. Rules hidden earlier can still be shown again.
  if (!muted) return null
  return (
    <>
      <Button
        variant="ghost"
        title={t('auHideNote')}
        aria-description={t('auHideNote')}
        onClick={() => write({ hidden: hidden.filter((r) => r !== rule) })}
      >
        {t('auUnhideRule')}
      </Button>
      {error && <Notice tone="amber" title={t('auStorageUnavailable')} />}
    </>
  )
}

export function SavedViews({ lens }: { lens: NonNullable<Search['auditLens']> }) {
  const { t, site, openSite, search } = usePage()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const { views, write, error } = useAuditPreferences()
  const title = view.shape.name.safeParse(name)
  const trigger = t(views.length ? 'auViewList' : 'auSaveView')
  const used = title.success && views.some((v) => v.name.toLowerCase() === title.data.toLowerCase())
  function close() {
    setOpen(false)
    setName('')
  }
  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        className="audit-view-open"
        icon="list"
        aria-label={trigger}
        title={trigger}
      >
        <span>{trigger}</span>
      </Button>
      {open && (
        <Dialog title={t('auViewList')} close={close} closeLabel={t('close')}>
          <div className="stack">
            {views.map((v) => (
              <div className="toolbar audit-view" key={v.name}>
                <Button
                  variant="link"
                  onClick={() => {
                    close()
                    openSite(site, '/audit', { ansicht: 'urls', report: search.report, ...v.filters })
                  }}
                >
                  <bdi>{v.name}</bdi>
                </Button>
                <Button
                  icon="close"
                  variant="ghost"
                  aria-label={t('auViewRemove') + ' · ' + v.name}
                  onClick={() => write({ views: views.filter((item) => item.name !== v.name) })}
                />
              </div>
            ))}
            <p className="sub">{t('auViewSavedInfo')}</p>
            <form
              className="audit-search"
              onSubmit={(event) => {
                event.preventDefault()
                if (!title.success || used) return
                const next = {
                  name: title.data,
                  filters: filters.parse({
                    ...search,
                    auditLens: lens,
                    filter:
                      lens === 'structure'
                        ? StructureFilter.catch('all').parse(search.filter)
                        : undefined,
                  }),
                }
                if (write({ views: [...views, next] })) close()
              }}
            >
              <Field label={t('auViewTitle')} value={name} change={setName} maxLength={48} />
              <Button type="submit" disabled={!title.success || used}>
                {t('auSaveView')}
              </Button>
            </form>
            {used && <span role="status">{t('auViewExists')}</span>}
            {error && <Notice title={t('auStorageUnavailable')} tone="amber" />}
          </div>
        </Dialog>
      )}
    </>
  )
}
