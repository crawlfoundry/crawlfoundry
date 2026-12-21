import { usePage } from './context.ts'

// OK: measured and no rule fired. Review: a rule fired for this value.
// Missing: absent on the page or not recorded. Tracked: recorded without a rating.
export type Mark = 'ok' | 'review' | 'missing' | 'tracked'

export function StatusMark({ mark }: { mark: Mark }) {
  const { t } = usePage()
  return <span className={'ax-mark ' + mark}>{t(`axMark_${mark}`)}</span>
}
