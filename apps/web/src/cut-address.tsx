import { useSessionPage } from './context.ts'

// Stands where the link of a page would be: the place is known, the path is not stored.
export function CutAddress({ host }: { host?: string | undefined }) {
  const { t } = useSessionPage()
  return (
    <span className="sub" title={t('rkUrlCutHint')}>
      {host && <bdi>{host}</bdi>}
      {host && ' · '}
      {t('rkUrlCut')}
    </span>
  )
}
