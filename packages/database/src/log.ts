// Failures of pools and queues outside a request, such as a lost connection. This
// package must not import @crawlfoundry/core, so the server and worker pass the
// shared JSON log (packages/core/src/log.ts) with setDatabaseLog. Until then one
// line of the same shape names the event, without the error, whose message may
// quote a connection string.
export type DatabaseEvent =
  | 'database.unavailable'
  | 'database.check_violation'
  | 'identity.unavailable'
  | 'login_guard.unavailable'
  | 'migration.queue_failed'
export type DatabaseLog = (event: DatabaseEvent, error: unknown) => void

const plain: DatabaseLog = (event) =>
  void process.stderr.write(JSON.stringify({ at: Date.now(), level: 'error', event }) + '\n')
let sink = plain

export function setDatabaseLog(log: DatabaseLog | undefined) {
  sink = log ?? plain
}
export function reportDatabase(event: DatabaseEvent, error: unknown) {
  sink(event, error)
}
