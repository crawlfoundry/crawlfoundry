import { Notice, Select, TextArea } from '@crawlfoundry/ui'
import {
  CrawlScope,
  depthLimit,
  excludeLimit,
  includeLimit,
  pageLimitChoices,
} from '@crawlfoundry/contracts/fetch'
import { usePage } from './context.ts'

export const unrestricted = { depth: '', include: '', exclude: '' }

// Every value up to 25, then the usual steps. A saved value outside the steps stays selectable.
export function pageLimitOptions(minimum: number, maximum: number, current: number) {
  const values = new Set(
    maximum <= 25
      ? Array.from({ length: maximum - minimum + 1 }, (_, i) => minimum + i)
      : pageLimitChoices.filter((value) => value >= minimum && value <= maximum),
  )
  if (current >= minimum && current <= maximum) values.add(current)
  return [...values].sort((a, b) => a - b)
}
type Fields = typeof unrestricted

function paths(value: string) {
  return [
    ...new Set(
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((path) => (path.length > 1 ? path.replace(/\/$/, '') : path)),
    ),
  ]
}
export function readScope({ depth, include, exclude }: Fields) {
  const only = paths(include)
  const skip = paths(exclude)
  if (!depth && !only.length && !skip.length) return undefined
  return CrawlScope.safeParse({
    ...(depth && { maxDepth: Number(depth) }),
    ...(only.length && { include: only }),
    ...(skip.length && { exclude: skip }),
  })
}

export function ScopeFields({
  value,
  change,
  disabled,
  invalid,
  series = false,
}: {
  value: Fields
  change: (next: Fields) => void
  disabled: boolean
  invalid: boolean
  series?: boolean
}) {
  const { t } = usePage()
  return (
    <>
      <details className="fa-scope">
        <summary>{t('faScope')}</summary>
        <div className="stack">
          <p className="sub">{t('faDepthHint')}</p>
          <div className="field">
            <span>{t('faDepth')}</span>
            <Select
              label={t('faDepth')}
              value={value.depth}
              disabled={disabled}
              change={(depth) => change({ ...value, depth })}
              options={[
                { value: '', label: t('faDepthAny') },
                ...Array.from({ length: depthLimit }, (_, i) => ({
                  label: String(i + 1),
                  value: String(i + 1),
                })),
              ]}
            />
          </div>
          <p className="sub">
            {t(series ? 'faPlanScopeHint' : 'faScopeHint', {
              include: includeLimit,
              exclude: excludeLimit,
            })}
          </p>
          <TextArea
            label={t('faScopeInclude')}
            rows={2}
            placeholder="/blog"
            disabled={disabled}
            value={value.include}
            change={(include) => change({ ...value, include })}
          />
          <TextArea
            label={t('faScopeExclude')}
            rows={2}
            placeholder="/blog/archiv"
            disabled={disabled}
            value={value.exclude}
            change={(exclude) => change({ ...value, exclude })}
          />
        </div>
      </details>
      {invalid && (
        <Notice
          tone="red"
          alert
          title={t('faScopeInvalid', { include: includeLimit, exclude: excludeLimit })}
        />
      )}
    </>
  )
}
