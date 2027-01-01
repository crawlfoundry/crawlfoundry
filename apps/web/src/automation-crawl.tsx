import { useMemo, useState } from 'react'
import { AuditScopeConfig, scheduledCrawl } from '@crawlfoundry/contracts/automation'
import { auditPageLimit, unverifiedPageLimit } from '@crawlfoundry/contracts/fetch'
import { Check, Field, Notice, Select, TextArea } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'

function lines(value: string) {
  const paths = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return paths.length ? paths : undefined
}

// A sample website takes a small crawl without extra checks. The window may still change the website.
export function useAuditSchedule(sample: boolean, before?: AuditScopeConfig) {
  const { t } = usePage()
  const [chosenLimit, setLimit] = useState(before && String(before.maxPages))
  const [chosenAssets, setAssets] = useState(before && (before.assets ?? true))
  const limit = chosenLimit ?? String(sample ? unverifiedPageLimit : auditPageLimit)
  const assets = chosenAssets ?? !sample
  const [html, setHtml] = useState(before?.render === false)
  const [include, setInclude] = useState(before?.include?.join('\n') ?? '')
  const [exclude, setExclude] = useState(before?.exclude?.join('\n') ?? '')
  const [urls, setUrls] = useState(before?.urls?.join('\n') ?? '')
  // An old, incompatible combination needs an explicit new choice.
  const [original] = useState(() => (before && scheduledCrawl(before) ? before : undefined))
  const [mode, setMode] = useState<AuditScopeConfig['mode'] | ''>(
    original?.mode ?? (before ? '' : 'standard'),
  )
  const scope = useMemo<AuditScopeConfig>(
    () => ({
      kind: 'audit',
      mode: mode || 'standard',
      maxPages: Number(limit),
      assets,
      ...(html && { render: false }),
      ...(original?.mode === mode &&
        original.maxPages === Number(limit) &&
        original.sitemap !== undefined && { sitemap: original.sitemap }),
      ...(mode === 'list'
        ? { urls: lines(urls) }
        : { include: lines(include), exclude: lines(exclude) }),
    }),
    [mode, limit, assets, html, urls, include, exclude, original],
  )
  const valid =
    !!mode && /^\d+$/.test(limit) && AuditScopeConfig.safeParse(scope).success && !!scheduledCrawl(scope)
  function step(error: unknown) {
    const issue =
      error instanceof RequestError && error.code === 'invalid_request'
        ? error.fields.find(({ path }) => path.startsWith('scope'))?.issue
        : undefined
    const invalid = !valid || !!issue
    const message = {
      page_limit_only: t('autoAuditLimitOnly', { limit: unverifiedPageLimit }),
      not_supported: t('autoReasonSiteCrawl'),
      too_big: t('autoAuditShorten'),
    } as Record<string, string>
    return {
      id: 'pages',
      label: t('autoAuditScope'),
      ready: !invalid,
      content: (
        <div className="auto-fields">
          <div className="auto-form-row">
            <span>{t('autoAuditMode')}</span>
            <Select<typeof mode>
              label={t('autoAuditMode')}
              value={mode}
              change={setMode}
              options={[
                ...(!mode ? [{ value: '' as const, label: t('autoAuditUnsupported') }] : []),
                { value: 'standard', label: t('autoAuditModeSite') },
                { value: 'sitemap', label: t('faCrawlSitemap') },
                { value: 'list', label: t('faCrawlList') },
              ]}
            />
          </div>
          <div className="auto-form-row">
            <span>{t('autoMaxPages')}</span>
            <Field
              type="text"
              label={t('autoMaxPages')}
              inputMode="numeric"
              maxLength={4}
              value={limit}
              change={setLimit}
            />
          </div>
          {mode === 'list' ? (
            <div className="is-wide">
              <TextArea
                rows={4}
                label={t('autoAuditList')}
                value={urls}
                change={setUrls}
                placeholder="/blog/post"
              />
            </div>
          ) : (
            <>
              <TextArea
                rows={2}
                label={t('autoAuditInclude')}
                value={include}
                change={setInclude}
                placeholder="/blog"
              />
              <TextArea
                rows={2}
                label={t('autoAuditExclude')}
                value={exclude}
                change={setExclude}
                placeholder="/blog/archive"
              />
            </>
          )}
          <Check label={t('autoAuditAssets')} checked={assets} change={setAssets} />
          <Check label={t('autoAuditHtml')} checked={html} change={setHtml} />
          {invalid && (
            <div className="is-wide">
              <Notice tone="red" alert title={message[issue ?? ''] ?? t('autoAuditInvalid')} />
            </div>
          )}
        </div>
      ),
    }
  }
  return { scope, valid, step }
}
