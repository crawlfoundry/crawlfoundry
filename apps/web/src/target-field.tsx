import { createContext, useContext, type ReactNode } from 'react'
import { Button, Icon, Select } from '@crawlfoundry/ui'
import {
  targetPathText,
  targetText,
  type MarketTarget,
  type ReadTarget,
} from '@crawlfoundry/contracts/market-target'
import { usePage } from './context.ts'
import { DomainField } from './domain-field.tsx'
import { readEntry, type FieldScope, type TargetEntry } from './target-search.ts'

// One field for a domain, a folder or a page. The scope follows the typed address until
// a person chooses another one.
export function TargetField({
  value,
  change,
}: {
  value: TargetEntry
  change: (value: TargetEntry) => void
}) {
  const { t } = usePage()
  const read = readEntry(value)
  return (
    <>
      <DomainField t={t} label={t('tgField')} value={value.text} change={(text) => change({ text })}>
        {read && (read.scope !== 'domain' || read.dropped) ? <Found read={read} /> : undefined}
      </DomainField>
      <Select<FieldScope>
        label={t('tgScope')}
        value={read?.scope ?? 'domain'}
        options={targetScopes(read, t)}
        change={(scope) => change({ ...value, scope })}
      />
    </>
  )
}
export function targetScopes(read: ReadTarget | undefined, t: ReturnType<typeof usePage>['t']) {
  const path = targetPathText(read?.path ?? '/')
  return [
    { value: 'domain' as const, label: t('tgDomain') },
    ...(read ? [{ value: 'host' as const, label: t('tgHost', { domain: read.domain }) }] : []),
    ...(path === '/'
      ? [{ value: 'page' as const, label: t('tgHome') }]
      : [
          { value: 'folder' as const, label: t('tgFolder', { path }) },
          { value: 'page' as const, label: t('tgPage', { path }) },
        ]),
  ]
}
function Found({ read }: { read: ReadTarget }) {
  const { t } = usePage()
  if (read.refused)
    return (
      <p className="sub domain-help" role="status">
        {t('tgRefused', { path: targetPathText(read.path) })}
      </p>
    )
  return (
    <>
      <div className="domain-found" role="status">
        <Icon name={read.scope === 'folder' ? 'folder' : read.scope === 'page' ? 'pages' : 'globe'} />
        <strong>
          <bdi>{targetText(read.domain, read.target)}</bdi>
        </strong>
      </div>
      {read.dropped && <p className="sub">{t('tgDropped')}</p>}
    </>
  )
}
// The set part of a domain in the page head. A click leads back to the whole domain.
export function TargetChip({
  domain,
  target,
  clear,
}: {
  domain: string
  target: MarketTarget | undefined
  clear: () => void
}) {
  const { t } = usePage()
  if (!target) return null
  const title = t('tgBack', { target: targetText(domain, target) })
  return (
    <Button icon="close" className="bl2-at" title={title} aria-label={title} onClick={clear}>
      <bdi>{target.scope === 'host' ? t('tgHostShort') : targetPathText(target.path)}</bdi>
    </Button>
  )
}

// Cards inside show values of the whole domain although a part of it is chosen, and
// their titles say so.
const WholeDomain = createContext(false)
export function Whole({ on, children }: { on: boolean; children: ReactNode }) {
  return <WholeDomain value={on}>{children}</WholeDomain>
}
export const useWhole = () => useContext(WholeDomain)
export function useCardTitle(title: string) {
  const { t } = usePage()
  return useWhole() ? title + ' · ' + t('tgWhole') : title
}
