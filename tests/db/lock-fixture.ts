import type { Database } from '@crawlfoundry/database'

// Counts how often the database had to run the writes of one command.
export function counted(db: Database) {
  const tries = { count: 0 }
  const wrapped: Database = {
    ...db,
    write: (actor, run) =>
      db.write(actor, (tx, queue) => {
        tries.count++
        return run(tx, queue)
      }),
    process: (run) =>
      db.process((tx) => {
        tries.count++
        return run(tx)
      }),
  }
  return { db: wrapped, tries }
}
