import { useQuery } from '@tanstack/react-query'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { isLive, type VisibilityOffer, type VisibilityState } from '@crawlfoundry/contracts/visibility'
import { RequestError, workspaceApi } from './api.ts'
import { usePage } from './context.ts'

// The questions of a website to single models and what those models cost right now.
export function useExplorations(page = 1, search = '', explorationId?: DocumentId) {
  const { site, data, generation } = usePage()
  return useQuery<VisibilityState>({
    queryKey: [
      'visibility-explorer',
      generation,
      site.workspaceId,
      site.revision,
      page,
      search,
      explorationId,
    ],
    placeholderData: (previous, before) =>
      before?.queryKey[1] === generation && previous?.workspaceId === site.workspaceId
        ? previous
        : undefined,
    refetchInterval: ({ state }) =>
      state.data?.exploration?.state === 'running' ||
      state.data?.explorations?.some((row) => row.state === 'running')
        ? 5000
        : false,
    queryFn: async ({ signal }) => {
      const found = await workspaceApi(data.identity.session, site).visibilityRuns(
        {
          action: 'explorer-status',
          page,
          ...(search && { search }),
          ...(explorationId && { explorationId }),
        },
        signal,
      )
      if (
        found.workspaceId !== site.workspaceId ||
        (explorationId && found.exploration?.id !== explorationId) ||
        (found.exploration && found.exploration.workspaceId !== site.workspaceId) ||
        found.explorations?.some((row) => row.workspaceId !== site.workspaceId)
      )
        throw new RequestError('proxy')
      return found
    },
  })
}

// Google answers through the data supplier, as it does for the assistants. Everything else is a
// model this website reaches by itself.
export const ownOffers = (offers: readonly VisibilityOffer[]) =>
  offers
    .filter(isLive)
    .filter(({ provider }) => provider !== 'google_ai_overview' && provider !== 'google_ai_mode')
export type OwnOffer = ReturnType<typeof ownOffers>[number]

// The most one answer costs, whoever pays for it.
export const mostOf = (offer: Pick<VisibilityOffer, 'maximumCents' | 'externalMaximumCents'>) =>
  offer.maximumCents + (offer.externalMaximumCents ?? 0)

const unnamed = ['OpenRouter', 'Local model']
// A model without a brand of its own goes by the name its operator gave it.
export const modelName = (row: { provider?: string; label: string; model: string }) =>
  unnamed.includes(row.label) ? row.model : row.label
