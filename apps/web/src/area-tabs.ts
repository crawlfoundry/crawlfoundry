import { usePage } from './context.ts'

// The results and the business profiles share the page. The address names Google Maps or the
// profiles, a document belongs to one kind of result only.
type AreaTab = 'organic' | 'maps' | 'profiles'
export function useAreaTabs() {
  const { t, go, path, search } = usePage()
  const selected: AreaTab = search.arSurface ?? 'organic'
  return {
    label: t('arTitle'),
    items: [
      { id: 'organic' as const, label: t('amOrganic') },
      { id: 'maps' as const, label: t('amMaps') },
      { id: 'profiles' as const, label: t('lpProfiles') },
    ],
    selected,
    change: (id: AreaTab) =>
      go(path, {
        ...search,
        areaDoc: undefined,
        page: undefined,
        arSurface: id === 'organic' ? undefined : id,
      }),
  }
}
