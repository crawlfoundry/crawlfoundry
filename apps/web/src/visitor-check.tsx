import { useState, useEffect, useRef } from 'react'
import { Badge, Button } from '@crawlfoundry/ui'
import type { SourceState, CheckResult } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'

const labels = {
  script: 'vsScriptOk',
  installed: 'vsInstalled',
  google: 'vsGoogleOk',
  missing: 'vsMissing',
  duplicate: 'vsDuplicate',
  permission: 'vsPermission',
  unavailable: 'vsUnavailable',
} as const
export function VisitorCheck({ state }: { state?: SourceState | undefined }) {
  const { site, generation } = usePage()
  const s = state?.source
  if (
    !s ||
    !state.canManage ||
    s.restored ||
    state.workspaceId !== site.workspaceId ||
    !(
      s.provider === 'tracking' ||
      s.provider === 'gsc' ||
      (s.provider === 'umami' && s.target === state.linkedSite)
    )
  )
    return null
  return (
    <Check
      key={[generation, site.workspaceId, site.accessRevision, s.id].join('/')}
      id={s.id}
      google={s.provider === 'gsc'}
    />
  )
}
function Check({ id, google }: { id: string; google: boolean }) {
  const { client, t, locale, generation, feed } = usePage()
  const [out, set] = useState<Pick<CheckResult, 'status' | 'checkedAt' | 'auditProof'>>()
  const running = useRef<AbortController | null>(null)
  const [pending, busy] = useState(false)
  useEffect(
    () => () => {
      running.current?.abort()
      running.current = null
    },
    [],
  )
  function verify() {
    if (running.current || generation !== feed.getSnapshot().generation) return
    const c = new AbortController()
    running.current = c
    const active = () => !c.signal.aborted && generation === feed.getSnapshot().generation
    set(undefined)
    busy(true)
    client
      .verifyVisitors({ id, feature: google ? 'googleSearch' : 'monitoring' }, c.signal)
      .then((value) => {
        if (active()) set(value)
      })
      .catch(() => {
        if (active()) set({ status: 'unavailable', checkedAt: Date.now() })
      })
      .finally(() => {
        if (active()) {
          running.current = null
          busy(false)
        }
      })
  }
  return (
    <div className="feature-row">
      <Button icon={pending ? 'loading' : 'shield'} disabled={pending} onClick={verify}>
        {t(google ? 'vsGoogle' : 'vsTag')}
      </Button>
      {out && (
        <span role="status" className="visitor-check">
          <Badge
            tone={
              ['script', 'google'].includes(out.status)
                ? 'teal'
                : out.status === 'installed'
                  ? 'neutral'
                  : 'amber'
            }
          >
            {new Date(out.checkedAt).toLocaleTimeString(locale)}
          </Badge>
          {t(labels[out.status])}
        </span>
      )}
      {out?.auditProof && (
        <div className="visitor-proof">
          <p>{t('vsAddProof')}</p>
          <code>{'data-cf-audit-verification="' + out.auditProof + '"'}</code>
        </div>
      )}
    </div>
  )
}
