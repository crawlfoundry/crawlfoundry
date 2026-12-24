import { usePage } from './context.ts'

// Both results share the page. The address names Google Maps, a document belongs
// to one of the two only.
export function useAreaTabs() {
  const { t, go, path, search } = usePage()
  return {
    label: t('arTitle'),
    items: [
      { id: 'organic' as const, label: t('amOrganic') },
      { id: 'maps' as const, label: t('amMaps') },
    ],
    selected: search.arSurface ?? ('organic' as const),
    change: (id: 'organic' | 'maps') =>
      go(path, {
        ...search,
        areaDoc: undefined,
        arSurface: id === 'maps' ? ('maps' as const) : undefined,
      }),
  }
}
