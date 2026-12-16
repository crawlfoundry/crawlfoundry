import { Button, Notice, Select } from '@crawlfoundry/ui'
import { AuditCriterion } from '@crawlfoundry/contracts/audit-insights'
import { usePage } from './context.ts'
import { useAuditSearch } from './audit-state.tsx'

export function AuditCriterionSelect() {
  const { t, search } = usePage()
  const update = useAuditSearch()
  return (
    <Select
      label={t('auMoreCriteria')}
      value={search.auditCriterion ?? ''}
      options={[
        { value: '', label: t('auCriterionAll') },
        ...AuditCriterion.options.map((value) => ({ value, label: t(`auCriterion_${value}`) })),
      ]}
      change={(value) => update({ auditCriterion: AuditCriterion.safeParse(value).data })}
    />
  )
}

export function NoRows() {
  const { t } = usePage()
  const update = useAuditSearch()
  return (
    <Notice
      title={t('noHits')}
      action={
        <Button
          onClick={() =>
            update({
              filter: undefined,
              term: undefined,
              kind: undefined,
              auditCriterion: undefined,
              auditFolder: undefined,
            })
          }
        >
          {t('auClearFilter')}
        </Button>
      }
    />
  )
}

export function FolderFilter() {
  const { search, t } = usePage()
  const update = useAuditSearch()
  if (!search.auditFolder) return null
  return (
    <div className="toolbar audit-folder">
      <Button
        icon="left"
        variant="link"
        onClick={() =>
          update({
            auditLens: 'directory',
            auditFolder: undefined,
            order: undefined,
            direction: undefined,
            filter: undefined,
          })
        }
      >
        {t('auChangeFolder')}
      </Button>
      <Button
        variant="ghost"
        icon="close"
        active
        aria-label={t('auRemoveFolder') + ' · ' + search.auditFolder}
        onClick={() => update({ auditFolder: undefined })}
      >
        <bdi>{search.auditFolder}</bdi>
      </Button>
    </div>
  )
}
