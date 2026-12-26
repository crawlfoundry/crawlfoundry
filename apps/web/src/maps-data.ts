import type { DocumentInfo, MapsInfo } from '@crawlfoundry/contracts/documents'
export {
  compareMaps,
  listedAt,
  listingKey as placeKey,
  mapsCsvFileName,
  mapsCsvRows,
  mapsRankText,
  mapsRivals,
  mapsStats,
  readMapsDetails,
  type MapsChange,
  type MapsComparison,
  type MapsPoint,
  type MapsRival,
  type MapsStats,
} from '@crawlfoundry/contracts/documents'

export type MapsRecord = DocumentInfo & { maps: MapsInfo }
