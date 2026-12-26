import type { ExportColumn } from './exports.ts'

// Short column definitions for the files of measurements (exports.ts).
export type Words = readonly [de: string, en: string]
type Names = Partial<Record<string, Words>>

export const columnsOf =
  <R>() =>
  (
    key: string,
    [de, en]: Words,
    kind: ExportColumn<R>['kind'],
    value: ExportColumn<R>['value'],
    // Readable words for the codes in an Excel file.
    names?: Names,
  ): ExportColumn<R> => ({
    ...{ key, label: { de, en }, kind, value },
    width: kind === 'text' ? 28 : Math.max(14, de.length + 2),
    ...(names && {
      shown: (row: R, locale) => {
        const code = value(row)
        return (typeof code === 'string' && names[code]?.[locale === 'de' ? 0 : 1]) || code
      },
    }),
  })

export const iso = (at: number | null | undefined) => (at == null ? null : new Date(at).toISOString())
export const flag = (value: boolean | null | undefined) => (value == null ? null : value ? 'yes' : 'no')
export const flags = { yes: ['Ja', 'Yes'], no: ['Nein', 'No'] } as const satisfies Names
export const devices = {
  desktop: ['Computer', 'Desktop'],
  mobile: ['Smartphone', 'Mobile'],
} as const satisfies Names

// Written while the file is, page by page.
export const pagesOf = <R>(read: () => AsyncGenerator<R[], void>) => read()
