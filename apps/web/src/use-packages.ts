import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

export function usePackages() {
  const { client, site } = usePage()
  return useSiteQuery(['packages'], async (signal) => {
    const result = await client.packages(signal)
    if (
      result.workspaceId !== site.workspaceId ||
      result.packages.some((task) => task.workspaceId !== site.workspaceId)
    )
      throw new RequestError('proxy')
    return result.packages
  })
}
