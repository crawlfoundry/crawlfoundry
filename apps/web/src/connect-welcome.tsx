import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Notice } from '@crawlfoundry/ui'
import { LoadProblem } from './evidence.tsx'
import { displayDate } from './context.ts'
import type { OrganizationPage } from './organization-context.ts'
import { signupApi } from './signup-api.ts'

// Connect can skip first-site onboarding. Opening a link must never claim a gift.
export function ConnectWelcome({ data, view, t, locale, generation }: OrganizationPage) {
  const { session } = data.identity
  const { organizationId: id, accessRevision, name } = view.organization
  const cache = useQueryClient()
  const scope = [generation, id, accessRevision]
  const queryKey = ['connect-welcome', ...scope]
  const state = useQuery({
    queryKey,
    queryFn: ({ signal }) => signupApi.welcomeState(session, id, signal),
    retry: false,
    gcTime: 0,
  })
  const claim = useMutation({
    mutationFn: () => signupApi.welcome(session, id),
    retry: false,
    onSuccess: async (result) => {
      await cache.cancelQueries({ queryKey })
      cache.setQueryData(queryKey, result)
      await Promise.all(
        ['balance', 'payments', 'available', 'spending'].map((key) =>
          cache.invalidateQueries({ queryKey: [key, ...scope] }),
        ),
      )
    },
  })
  if (state.isError && !state.data) return <LoadProblem query={state} />
  const offer = state.data
  if (offer?.state === 'review') return <Notice icon="clock" title={t('osReviewText')} />
  if (offer?.state === 'claimed' && offer.qualifyUntil && offer.qualifyUntil > Date.now())
    return (
      <Notice
        icon="wallet"
        title={t('wgGranted')}
        description={t('wgUntil', { until: displayDate(offer.qualifyUntil, locale) })}
      />
    )
  if (offer?.state !== 'open')
    return claim.isSuccess && offer?.state !== 'claimed' ? (
      <Notice alert title={t('wgUnavailable')} />
    ) : null
  return (
    <Notice
      icon="wallet"
      title={t('wgTitle')}
      description={
        <>
          {t('wgFor', { name })}
          {(claim.isError || claim.data?.state === 'open') && <p role="alert">{t('wgUnavailable')}</p>}
        </>
      }
      action={
        <Button disabled={claim.isPending} onClick={() => claim.mutate()}>
          {t('wgClaim')}
        </Button>
      }
    />
  )
}
