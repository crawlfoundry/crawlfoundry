import { useState } from 'react'
import { ActionMenu, Button, Dialog, Field, Select, type MenuAction } from '@crawlfoundry/ui'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import {
  TemplateId,
  TemplateName,
  type ReportSettings,
  type ReportTemplate,
  type SaveTemplate,
} from '@crawlfoundry/contracts/shared-reports'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { reportApi, templateApi } from './reports-api.ts'
import { useBinned } from './trash-api.ts'

// Templates belong to the organization. Everybody who creates reports may start from one.
export function useTemplates(enabled = true) {
  const { site, data } = usePage()
  const api = templateApi(data.identity.session, site)
  return useSiteQuery(['report-templates'], (signal) => api.list(signal), enabled)
}

// The choice in the create dialog. Saving takes the settings as they stand there.
export function TemplateChoice({
  templates,
  settings,
  chosen,
  choose,
  disabled,
}: {
  templates: ReturnType<typeof useTemplates>
  settings: ReportSettings
  chosen: ReportTemplate | undefined
  choose: (template: ReportTemplate | undefined) => void
  disabled: boolean
}) {
  const { t, site, data } = usePage()
  const api = templateApi(data.identity.session, site)
  const { run, pending, problem } = useCommand('report-template')
  const binned = useBinned()
  const [name, setName] = useState<string>()
  const { items = [], canChange = false } = templates.data ?? {}
  const refresh = (template: ReportTemplate | undefined) => {
    setName(undefined)
    choose(template)
    templates.refetch().catch(() => undefined)
  }
  const words = {
    ...(chosen?.intro !== undefined && { intro: chosen.intro }),
    ...(chosen?.texts && { texts: chosen.texts }),
  }
  const save = (input: Pick<SaveTemplate, 'id' | 'version' | 'name'>) =>
    run(() => api.save({ ...input, settings, ...words }), refresh)
  const valid = TemplateName.safeParse(name)
  const add = () => {
    if (valid.success && !pending)
      save({ id: TemplateId.parse(crypto.randomUUID()), version: null, name: valid.data })
  }
  if (name !== undefined)
    return (
      <div className="stack">
        <div
          className="rs-template"
          // Enter saves the name instead of leaving the step of the window.
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
            event.preventDefault()
            add()
          }}
        >
          <Field label={t('rtName')} type="text" value={name} maxLength={120} change={setName} />
          <Button onClick={() => setName(undefined)}>{t('cancel')}</Button>
          <Button variant="primary" disabled={!valid.success || pending} onClick={add}>
            {t('rtSave')}
          </Button>
        </div>
        {problem}
      </div>
    )
  const actions: MenuAction[] = canChange
    ? [
        { id: 'save', label: t('rtSaveAs'), icon: 'plus', act: () => setName('') },
        ...(chosen
          ? ([
              { id: 'update', label: t('rtUpdate'), icon: 'check', act: () => save(chosen) },
              {
                id: 'trash',
                label: t('rmTrash'),
                icon: 'trash',
                danger: true,
                act: () =>
                  run(
                    () => api.remove(chosen.id),
                    () => {
                      binned({
                        kind: 'reports.template',
                        items: [chosen.id],
                        name: chosen.name,
                        at: { org: site.organizationId },
                      })
                      refresh(undefined)
                    },
                  ),
              },
            ] satisfies MenuAction[])
          : []),
      ]
    : []
  return (
    <div className="stack">
      <div className="rs-template">
        <Select
          label={t('rtTemplate')}
          value={chosen?.id ?? ''}
          disabled={disabled || pending || !items.length}
          options={[
            { value: '', label: t('rtNone') },
            ...items.map((item) => ({ value: item.id, label: item.name })),
          ]}
          change={(id) => choose(items.find((item) => item.id === id))}
        />
        {!disabled && <ActionMenu label={t('rtActions')} items={actions} />}
      </div>
      {problem}
    </div>
  )
}

// A saved report as the start of others.
export function TemplateFromReport({ record, close }: { record: DocumentInfo; close: () => void }) {
  const { t, site, data } = usePage()
  const api = reportApi(data.identity.session, site)
  const { run, pending, problem } = useCommand('report-template')
  const [name, setName] = useState(record.title.slice(0, 120))
  const [saved, setSaved] = useState(false)
  const valid = TemplateName.safeParse(name)
  return (
    <Dialog title={t(saved ? 'rtSaved' : 'rtSaveAs')} closeLabel={t('close')} close={close}>
      <div className="stack">
        {!saved && <p>{t('rtSaveText')}</p>}
        {!saved && (
          <Field label={t('rtName')} type="text" value={name} maxLength={120} change={setName} />
        )}
        {problem}
        <div className="actions">
          <Button onClick={close}>{t(saved ? 'close' : 'cancel')}</Button>
          {!saved && (
            <Button
              variant="primary"
              disabled={!valid.success || pending}
              onClick={() =>
                valid.success &&
                run(
                  () =>
                    api.template({
                      id: TemplateId.parse(crypto.randomUUID()),
                      name: valid.data,
                      report: record.id,
                    }),
                  () => setSaved(true),
                )
              }
            >
              {t('rtSave')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
