import { useState } from 'react'
import type { Feature } from '@crawlfoundry/contracts/modules'
import { Segments } from '@crawlfoundry/ui'
import {
  AccessPicture,
  ModePicture,
  ModulesPicture,
  SetupChoices,
  SetupHint,
  SetupModules,
  SetupSplit,
  type SetupChoice,
} from '@crawlfoundry/ui/setup'
import { useSessionPage } from './context.ts'
import { Stage, Unread, useFlow, useKept, usePictureApp } from './first-setup-stage.tsx'
import type { Label } from './messages.ts'
import { inOrder, modules, tasks } from './module-list.ts'
import { chosen, renamed, suited, suitedModules, type SetupMode } from './setup-progress.ts'
import { modes } from './setup-modes.ts'
import type { SetupData } from './setup-state.ts'

type Access = NonNullable<SetupData['registration']['data']>['way']
type Option<T extends string> = Pick<SetupChoice<T>, 'value' | 'icon'> & { title: Label; text: Label }

const accesses = [
  { value: 'code', icon: 'globe', title: 'fsAnyone', text: 'fsAnyoneText' },
  { value: 'approval', icon: 'checked', title: 'fsApproval', text: 'fsApprovalText' },
  { value: 'closed', icon: 'mail', title: 'fsInvited', text: 'fsInvitedText' },
] as const satisfies Option<Access>[]

export function ModePage() {
  const { t } = useSessionPage()
  const { progress, change } = useFlow()
  const app = usePictureApp()
  const [mode, pick] = useKept<SetupMode>('mode', progress.mode ?? 'agency')
  return (
    <Stage
      title={t('fsModeTitle')}
      why={t(change ? 'fsModeKeeps' : 'fsModeWhy')}
      picture={<ModePicture app={app} mode={mode} />}
      touched={mode !== progress.mode}
      mark={(change ? renamed : chosen)(mode)}
    >
      <SetupChoices
        label={t('fsMode')}
        value={mode}
        options={modes.map((entry) => ({ ...entry, title: t(entry.title), text: t(entry.text) }))}
        change={pick}
      />
    </Stage>
  )
}

export function ModulesPage() {
  const { t, data } = useSessionPage()
  const { progress, change, setup } = useFlow()
  const app = usePictureApp()
  const { modules: query } = setup
  const stored = query.data
  const [on, turn, touched] = useKept<readonly Feature[]>(
    'on',
    !stored
      ? []
      : change || progress.done.includes('modules')
        ? stored.enabled
        : suitedModules(progress.mode, stored.available),
  )
  const [scope, limit] = useKept<'all' | 'new'>('scope', 'all')
  const [lit, light] = useState<Feature>()
  const some = data.sites.length > 0
  const toggle = (feature: Feature) => {
    turn(on.includes(feature) ? on.filter((entry) => entry !== feature) : [...on, feature])
    light(feature)
  }
  return (
    <Stage
      title={t('fsModulesTitle')}
      why={t(some && scope === 'all' ? 'fsModulesAll' : 'fsModulesWhy')}
      picture={<ModulesPicture app={{ ...app, modules: on }} lit={lit} />}
      set={!!stored}
      touched={touched}
      save={stored && (() => setup.setModules(on, !some || scope === 'all'))}
    >
      {stored ? (
        <SetupModules
          groups={tasks.map((task) => ({
            label: t(task.title),
            items: inOrder(stored.available)
              .filter((feature) => modules[feature].task === task.id)
              .map((feature) => ({
                id: feature,
                icon: modules[feature].icon,
                label: t(modules[feature].name),
                hint: t(modules[feature].use),
                on: on.includes(feature),
              })),
          }))}
          toggle={toggle}
        />
      ) : (
        <Unread query={query} />
      )}
      {stored && some && (
        <SetupSplit label={t('fsModulesScope')}>
          <Segments
            label={t('fsModulesScope')}
            value={scope}
            options={[
              { value: 'all', label: t('fsScopeAll') },
              { value: 'new', label: t('fsScopeNew') },
            ]}
            change={limit}
          />
        </SetupSplit>
      )}
    </Stage>
  )
}

export function RegistrationPage() {
  const { t } = useSessionPage()
  const { progress, change, setup } = useFlow()
  const app = usePictureApp()
  const { registration: query, sources } = setup
  const stored = query.data
  const now = stored?.chosen ?? stored?.way ?? 'closed'
  const [access, pick, touched] = useKept<Access>(
    'access',
    change || progress.done.includes('registration')
      ? now
      : suited[progress.mode ?? 'agency'].registration,
  )
  // The code needs an email. Until one can be sent, the operator decides.
  const waits = access === 'code' && sources.data?.uses.mail !== 'own'
  const hint =
    access === 'closed'
      ? 'fsInvitedHint'
      : access === 'approval'
        ? 'fsApprovalHint'
        : waits
          ? 'fsAnyoneWaits'
          : 'fsAnyoneHint'
  return (
    <Stage
      title={t('fsAccessTitle')}
      why={t('fsAccessWhy')}
      picture={<AccessPicture app={app} access={access} />}
      set={!!stored}
      touched={touched}
      save={stored && (() => setup.register(access))}
    >
      {stored ? (
        <>
          <SetupChoices
            label={t('fsAccess')}
            value={access}
            options={accesses.map((entry) => ({ ...entry, title: t(entry.title), text: t(entry.text) }))}
            change={pick}
          />
          <SetupHint icon={waits ? 'clock' : 'info'} wait={waits} text={t(hint)} />
        </>
      ) : (
        <Unread query={query} />
      )}
    </Stage>
  )
}
