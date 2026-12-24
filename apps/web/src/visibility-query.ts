import type { VisibilityQuery } from '@crawlfoundry/contracts/visibility'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { sameModel } from './visibility-data.ts'

export function useVisibility(input: VisibilityQuery, enabled = true) {
  const { client, site } = usePage()
  return useSiteQuery(
    // As text, so the same question keeps its answers on screen, and its open windows, while a new
    // answer loads the page again (sameView in feature-state.tsx).
    ['visibility', JSON.stringify(input)],
    async (signal) => {
      const data = await client.visibility(input, signal)
      const prompts = new Set(data.questions.map((q) => q.id))
      if (
        data.workspaceId !== site.workspaceId ||
        data.questions.some(
          (q) =>
            q.workspaceId !== site.workspaceId ||
            (input.prompt && q.id !== input.prompt) ||
            (input.tracked !== undefined && q.body.tracked !== input.tracked),
        ) ||
        data.observations.some(
          (o) =>
            !prompts.has(o.prompt) ||
            (input.model && !sameModel(input.model, o.model)) ||
            !Number.isFinite(new Date(o.observedAt).getTime()),
        )
      )
        throw new RequestError('proxy')
      return data
    },
    enabled && Boolean(site.modules?.includes('visibility')),
  )
}
