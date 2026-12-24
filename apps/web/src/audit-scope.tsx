import { Notice, Select, TextArea } from '@crawlfoundry/ui'
import {
  CrawlScope,
  depthLimit,
  excludeLimit,
  includeLimit,
  pageLimitChoices,
} from '@crawlfoundry/contracts/fetch'
import { CrawlList } from '@crawlfoundry/contracts/audit'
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

export function paths(value: string) {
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

type CrawlChoice = 'links' | 'sitemap' | 'list'
export const linksOnly = { mode: 'links' as CrawlChoice, urls: '' }
type Crawl = typeof linksOnly

// One URL or path per line. Full URLs must use the approved origin. Duplicates count once.
export function readCrawl({ mode, urls }: Crawl, origin: string, pageLimit: number) {
  if (mode === 'links') return { ok: true as const }
  if (mode === 'sitemap') return { ok: true as const, crawl: 'sitemap' as const }
  const paths = new Set<string>()
  for (const line of urls.split(/\r?\n/)) {
    const entry = line.trim()
    if (!entry) continue
    let url: URL
    try {
      url = new URL(entry, origin)
    } catch {
      return { ok: false as const }
    }
    if (url.origin !== origin || url.hash) return { ok: false as const }
    paths.add(url.pathname + url.search)
  }
  const list = CrawlList.safeParse([...paths])
  return list.success && list.data.length <= pageLimit
    ? { ok: true as const, crawl: 'list' as const, urls: list.data }
    : { ok: false as const }
}

export function CrawlFields({
  value,
  change,
  disabled,
  invalid,
  pageLimit,
}: {
  value: Crawl
  change: (next: Crawl) => void
  disabled: boolean
  invalid: boolean
  pageLimit: number
}) {
  const { t } = usePage()
  return (
    <>
      <div className="field">
        <span>{t('faCrawlMode')}</span>
        <Select
          label={t('faCrawlMode')}
          value={value.mode}
          disabled={disabled}
          change={(mode) => change({ ...value, mode })}
          options={[
            { value: 'links', label: t('faCrawlLinks') },
            { value: 'sitemap', label: t('faCrawlSitemap') },
            { value: 'list', label: t('faCrawlList') },
          ]}
        />
      </div>
      <p className="sub">
        {t(
          value.mode === 'sitemap'
            ? 'faCrawlSitemapHint'
            : value.mode === 'list'
              ? 'faCrawlListHint'
              : 'faCrawlLinksHint',
          { limit: pageLimit },
        )}
      </p>
      {value.mode === 'list' && (
        <TextArea
          label={t('faCrawlUrls')}
          rows={5}
          placeholder={'/\n/leistungen\n/kontakt'}
          disabled={disabled}
          value={value.urls}
          change={(urls) => change({ ...value, urls })}
        />
      )}
      {invalid && <Notice tone="red" alert title={t('faCrawlInvalid', { limit: pageLimit })} />}
    </>
  )
}
