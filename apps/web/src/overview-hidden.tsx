import { useState } from 'react'
import { OverviewArea } from '@crawlfoundry/contracts/modules'
import { Button, Check, Dialog } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import type { Area } from './overview-data.ts'
import { areas } from './overview-parts.tsx'
import { SettingDialog, SettingRow, SettingsSection } from './site-settings-form.tsx'

// Rankings measure the saved keywords, so both areas share one module.
const moduleOf = (area: Area) => (area === 'rankings' ? 'keywords' : area)

// The way back: which areas the overview may still offer while they have no data.
export function OverviewAreasPanel() {
  const { t, site } = usePage()
  const [open, setOpen] = useState(false)
  const offered = OverviewArea.options.filter((area) => {
    const name = moduleOf(area)
    return name === 'audit' || site.modules?.includes(name)
  })
  const hidden = offered.filter((area) => site.overviewHidden?.includes(area))
  return (
    <SettingsSection title={t('overview')} subtitle={t('ovAreasHelp')}>
      <SettingRow
        label={t('ovHidden')}
        value={hidden.length ? hidden.map((area) => t(areas[area][0])).join(', ') : t('ovHiddenNone')}
        action={site.canManage && <Button onClick={() => setOpen(true)}>{t('ovChooseAreas')}</Button>}
      />
      {open && <AreasDialog offered={offered} hidden={hidden} close={() => setOpen(false)} />}
    </SettingsSection>
  )
}

function AreasDialog({
  offered,
  hidden,
  close,
}: {
  offered: Area[]
  hidden: Area[]
  close: () => void
}) {
  const { t, client } = usePage()
  const { run, busy, error } = useCommand()
  const [draft, setDraft] = useState(hidden)
  const hide = draft.filter((area) => !hidden.includes(area))
  const show = hidden.filter((area) => !draft.includes(area))
  const save = () => run(() => client.arrangeOverview({ hide, show }), close)
  return (
    <SettingDialog
      title={t('ovChooseAreas')}
      close={close}
      save={save}
      busy={busy}
      blocked={!hide.length && !show.length}
      notice={error === undefined ? null : <LoadProblem error={error} retry={save} />}
    >
      <p className="sub">{t('ovChooseHelp')}</p>
      {offered.map((area) => (
        <Check
          key={area}
          label={t(areas[area][0])}
          checked={!draft.includes(area)}
          change={(shown) =>
            setDraft(shown ? draft.filter((other) => other !== area) : [...draft, area])
          }
        />
      ))}
    </SettingDialog>
  )
}

// Hiding many areas at once names the consequence and the way back first.
export function HideAllDialog({
  hide,
  done,
  close,
}: {
  hide: Area[]
  done: () => void
  close: () => void
}) {
  const { t, client } = usePage()
  const { run, busy, error } = useCommand()
  const save = () =>
    run(
      () => client.arrangeOverview({ hide, show: [] }),
      () => {
        done()
        close()
      },
    )
  return (
    <Dialog title={t('ovHideAll')} close={() => !busy && close()} closeLabel={t('close')}>
      <div className="stack">
        <p>{t('ovHideAllHelp')}</p>
        {error !== undefined && <LoadProblem error={error} retry={save} />}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {t('ovHideAll')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
