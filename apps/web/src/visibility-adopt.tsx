import { poolHost, poolLimit } from '@crawlfoundry/contracts/competitors'
import { Button } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { useRivalStep } from './citations-parts.tsx'
import { usePoolMembers } from './competitor-pool.tsx'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'

type Props = { domain: string; say: (text: string) => void }

// Makes the website behind a source a competitor with one click.
export function AdoptSource(props: Props) {
  const { t, site } = usePage()
  const off = (['competition', 'keywords'] as const).find((name) => !site.modules?.includes(name))
  const step = useRivalStep(off && { reason: 'module', offer: [] })
  if (!off) return <Adopt {...props} />
  return (
    <div className="kv-part-foot">
      <span className="sub">{t('kvModuleOff', { name: t(off) })}</span>
      {step.kind && step.action}
    </div>
  )
}

// The website joins the list of the competitor analysis, which knows the limit, and is taken
// over from there like any other.
function Adopt({ domain, say }: Props) {
  const { t, client, site, openSite } = usePage()
  const pool = usePoolMembers()
  const { run, pending, problem, error } = useCommand('adopt:' + domain)
  const refused = error instanceof RequestError && error.code === 'limit_reached'
  // Until the list is read, or if it cannot be, the server alone decides.
  const full = pool.hosts.size > 0 && pool.full && !pool.hosts.has(poolHost(domain))
  if (full || refused)
    return (
      <div className="kv-part-foot" role="status">
        <span className="sub">{t('kvRivalsFull', { limit: poolLimit })}</span>
        <Button onClick={() => openSite(site, '/domains')}>{t('kvSeeRivals')}</Button>
      </div>
    )
  const adopt = async () => {
    await pool.confirm(domain, 'manual')
    await client.adoptRivals({ domains: [domain] })
  }
  return (
    <>
      <div className="kv-part-foot">
        <span className="sub">{t('kvAdoptNote')}</span>
        <Button
          icon={pending ? 'loading' : 'plus'}
          disabled={pending}
          onClick={() => run(adopt, () => say(t('kvAdopted', { domain })))}
        >
          {t('kvAdopt')}
        </Button>
      </div>
      {problem}
    </>
  )
}
