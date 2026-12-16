import { useState } from 'react'
import { Button, Field, Notice, Select } from '@crawlfoundry/ui'
import { AuditProfile, type SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { useAuditRules } from './audit-alert-state.ts'

type Pending = { name: string; revision: number; replace: boolean }

export function AuditPresets({
  rules,
  value,
  rendering,
  disabled,
  reset,
  apply,
}: {
  rules: ReturnType<typeof useAuditRules>
  value: Omit<AuditProfile, 'name'> | undefined
  rendering: boolean
  disabled: boolean
  reset: () => void
  apply: (profile: AuditProfile) => void
}) {
  const { t } = usePage()
  const { query, settings, save, error, dismiss } = rules
  const [name, setName] = useState('')
  const [choice, choose] = useState('')
  const [pending, confirm] = useState<Pending>()
  const [saved, success] = useState<string>()
  if (query.isError)
    return (
      <LoadProblem
        error={query.error}
        retry={() => {
          query.refetch().catch(() => undefined)
        }}
      />
    )
  if (!settings) return null
  const { profiles, revision } = settings
  const target = profiles.find((row) => row.name === choice)
  const blocked = target?.render && !rendering
  const full = profiles.length >= 5
  const duplicate = profiles.some(
    (row) => row.name.normalize().toLowerCase() === name.trim().normalize().toLowerCase(),
  )
  const draft = value && AuditProfile.safeParse({ ...value, name: name.trim() })
  const locked = disabled || query.isPlaceholderData
  function edit() {
    confirm(undefined)
    success(undefined)
    dismiss()
    reset()
  }
  function store(input: SaveAuditPreferences, message: string) {
    edit()
    save(input, () => {
      setName('')
      choose('')
      success(message)
    })
  }
  return (
    <details className="fa-scope">
      <summary>
        {t('aaProfiles')} · {profiles.length}/5
      </summary>
      <div className="stack">
        <p className="sub">{t('aaProfileHelp')}</p>
        {!!profiles.length && (
          <>
            <Select
              label={t('aaProfilePick')}
              value={target?.name ?? ''}
              disabled={locked}
              options={[
                { value: '', label: t('aaProfilePick') },
                ...profiles.map((row) => ({ value: row.name, label: row.name })),
              ]}
              change={(next) => {
                edit()
                choose(next)
              }}
            />
            {target && (
              <>
                <span className="sub">
                  {t('pageLimit')} · {target.pageLimit} ·{' '}
                  {t(target.render ? 'faPublicRenderOn' : 'staticOnly')}
                  {target.sitemap && ' · /sitemap.xml'}
                  {target.scope && ' · ' + t('faScope')}
                </span>
                {blocked && <Notice tone="amber" title={t('aaNoRender')} />}
                <div className="actions">
                  <Button
                    disabled={locked || blocked}
                    onClick={() => {
                      edit()
                      apply(target)
                    }}
                  >
                    {t('aaApply')}
                  </Button>
                  <Button
                    disabled={locked || !value || blocked}
                    onClick={() => {
                      if (!value) return
                      edit()
                      confirm({ name: target.name, revision, replace: true })
                    }}
                  >
                    {t('aaReplace')}
                  </Button>
                  <Button
                    variant="link"
                    icon="trash"
                    disabled={locked}
                    onClick={() => {
                      edit()
                      confirm({ name: target.name, revision, replace: false })
                    }}
                  >
                    {t('aaDelete')}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
        {pending && (
          <Notice
            tone="amber"
            title={t(
              pending.revision !== revision
                ? 'aaChanged'
                : pending.replace
                  ? 'aaReplaceAsk'
                  : 'aaDeleteAsk',
              { name: pending.name },
            )}
            action={
              <div className="actions">
                <Button disabled={locked} onClick={() => confirm(undefined)}>
                  {t('cancel')}
                </Button>
                {pending.revision === revision && (
                  <Button
                    disabled={locked || (pending.replace && !value)}
                    onClick={() => {
                      if (pending.replace && !value) return
                      const next =
                        pending.replace && value
                          ? profiles.map((row) =>
                              row.name === pending.name ? { ...value, name: row.name } : row,
                            )
                          : profiles.filter((row) => row.name !== pending.name)
                      store(
                        { ...settings, profiles: next },
                        t(pending.replace ? 'aaSaved' : 'aaDeleted', { name: pending.name }),
                      )
                    }}
                  >
                    {t(pending.replace ? 'aaReplaceYes' : 'aaDeleteYes')}
                  </Button>
                )}
              </div>
            }
          />
        )}
        {full ? (
          <p className="sub">{t('aaFull')}</p>
        ) : (
          <>
            <Field
              type="text"
              optional
              label={t('aaProfileName')}
              value={name}
              disabled={locked}
              maxLength={60}
              change={(next) => {
                edit()
                setName(next)
              }}
            />
            {duplicate && <p className="sub">{t('aaDuplicate')}</p>}
            {name.trim() && draft?.success === false && <p className="sub">{t('aaBadName')}</p>}
            <div className="actions">
              <Button
                disabled={locked || duplicate || !draft?.success}
                onClick={() => {
                  if (draft?.success && !duplicate)
                    store(
                      { ...settings, profiles: [...profiles, draft.data] },
                      t('aaSaved', { name: draft.data.name }),
                    )
                }}
              >
                {t('aaCreate')}
              </Button>
            </div>
          </>
        )}
        {error !== undefined && <Notice tone="red" alert title={t(errorLabel(error))} />}
        {saved && <Notice icon="check" tone="teal" title={saved} />}
      </div>
    </details>
  )
}
