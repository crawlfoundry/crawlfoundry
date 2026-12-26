import { z } from 'zod'

// Who measured a purchased value. Labels name a supplier only beside a value, in a comparison, in the
// supplier filter and where it is set up (docs/adr/0022-data-suppliers.md). Programs read it as origin.
export const DataSupplier = z.enum(['dataforseo', 'seranking'])
export type DataSupplier = z.infer<typeof DataSupplier>
export const supplierNames = {
  dataforseo: 'DataForSEO',
  seranking: 'SE Ranking',
} as const satisfies Record<DataSupplier, string>
