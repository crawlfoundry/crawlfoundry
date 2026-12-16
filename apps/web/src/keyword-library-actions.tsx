import { useState } from 'react'
import { Button, Dialog, Field, Select } from '@crawlfoundry/ui'
import { Description, type ModifyKeywords } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useSiteOptions } from './site-options.ts'
import { ExportKeywords } from './keyword-library-export.tsx'
import { KeywordOrderButton, type OrderAccess } from './keyword-orders.tsx'
import type { Entry } from './keyword-library-data.ts'

type Props = {
  orders: OrderAccess
  rows: Entry[]
  list: string | undefined
  lists: string[]
  tracking: boolean
  clear: () => void
  done: (message: string) => void
}
export function BulkActions(props: Props) {
  const { site } = usePage()
  return site.canStart && props.rows.every((r) => !!r.saved) ? (
    <EditableSelection {...props} />
  ) : (
    <Selection {...props} canManage={false} />
  )
}
function EditableSelection(props: Props) {
  const prefs = useSiteOptions()
  return <Selection {...props} canManage={!!prefs.data?.canManage} />
}
function Selection({
  orders,
  rows,
  tracking,
  list,
  lists,
  clear,
  done,
  canManage,
}: Props & { canManage: boolean }) {
  const { site, t, client } = usePage()
  const { run, pending, problem } = useCommand()
  const [dialog, open] = useState<'list' | 'erase' | null>(null)
  const [name, input] = useState('')
  const [existing, choose] = useState('')
  const targetList = existing || name.trim()
  const available = lists.filter((label) => !rows.every((r) => r.lists.includes(label)))
  const targets = rows.flatMap(({ saved }) => (saved ? [{ id: saved.id, version: saved.version }] : []))
  const canEdit = site.canStart && targets.length === rows.length
  const canDelete = canEdit && canManage
  const stop = tracking || rows.every((row) => row.saved?.tracked)
  function modify(change: ModifyKeywords['change']) {
    if (!canEdit || pending || (change.type === 'delete' && !canDelete)) return
    run(
      () => client.modifyKeywords({ targets, change }),
      () => done(t(change.type === 'delete' ? 'kwRemoved' : 'kwUpdated')),
    )
  }
  return (
    <>
      <div className="selection-bar feature-row split">
        <strong>{t('kwSelected', { count: rows.length })}</strong>
        <div className="actions">
          {canEdit && (
            <>
              <KeywordOrderButton
                status={orders}
                rows={rows.flatMap((row) => (row.saved ? [row.saved] : []))}
                tracking={tracking}
                disabled={pending || !!dialog}
              />
              <Button disabled={pending} icon="bookmark" onClick={() => open('list')}>
                {t('kwAddList')}
              </Button>
              {list && (
                <Button disabled={pending} onClick={() => modify({ type: 'remove', list })}>
                  {t('kwRemoveList')}
                </Button>
              )}
              <Button
                disabled={pending}
                icon="trend"
                onClick={() => modify({ type: 'track', enabled: !stop })}
              >
                {t(stop ? 'kwStop' : 'kwStartTracking')}
              </Button>
              {canDelete && (
                <Button disabled={pending} icon="trash" onClick={() => open('erase')}>
                  {t('kwRemove')}
                </Button>
              )}
            </>
          )}
          <ExportKeywords rows={rows} tracking={tracking} selection />
          <Button
            icon="close"
            variant="ghost"
            aria-label={t('kwClear')}
            disabled={pending}
            onClick={clear}
          />
        </div>
      </div>
      {dialog && canEdit ? (
        <Dialog
          title={t(dialog === 'list' ? 'kwAddList' : 'kwRemove')}
          closeLabel={t('close')}
          close={() => open(null)}
        >
          <div className="stack">
            {dialog === 'list' ? (
              <>
                {!!available.length && (
                  <Select
                    label={t('kwLists')}
                    options={[
                      { value: '', label: t('klCreateList') },
                      ...available.map((value) => ({ value, label: value })),
                    ]}
                    value={existing}
                    change={choose}
                  />
                )}
                {!existing && (
                  <Field type="text" label={t('kwList')} value={name} change={input} maxLength={64} />
                )}
              </>
            ) : (
              <p>{t('kwRemoveWarning', { count: rows.length, domain: site.domain })}</p>
            )}
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => open(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={
                  pending ||
                  (dialog === 'list' ? !Description.safeParse(targetList).success : !canDelete)
                }
                onClick={() =>
                  modify(
                    dialog === 'list'
                      ? { type: 'add', list: targetList }
                      : { type: 'delete', confirmed: true },
                  )
                }
              >
                {t(dialog === 'list' ? 'save' : 'kwRemove')}
              </Button>
            </div>
          </div>
        </Dialog>
      ) : (
        problem
      )}
    </>
  )
}
