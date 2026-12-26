import type { Database } from '@crawlfoundry/database'
import type { BingService } from './bing.ts'
import type { SpeedService } from './chrome-speed.ts'
import type { PingService } from './index-ping.ts'

// Free services around the own website for programs. They need keys and a way out that only
// the server holds, so it offers its own once per database (apps/server/src/app.ts).
export type Webmasters = { speed: SpeedService; ping: PingService; bing: BingService }
const offered = new WeakMap<Database, Webmasters>()
export function offerWebmasters(db: Database, services: Webmasters) {
  offered.set(db, services)
}
export function webmastersOf(db: Database) {
  const services = offered.get(db)
  if (!services) throw new Error('Webmaster services are not set up for this database')
  return services
}
