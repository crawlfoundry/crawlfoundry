import { randomUUID } from 'node:crypto'
import { beforeMigration } from './before-migration.ts'

// Each test replays the original SQL in its own cluster. Insert legacy rows
// before upgrade() commits the predecessor and applies the remaining changes.
export async function rankingsBefore(
  resources: AsyncDisposableStack,
  migration: string,
  marker: string,
) {
  const { db, f, upgrade: apply } = await beforeMigration(resources, migration, marker)
  async function upgrade() {
    await db.query('COMMIT')
    await apply('all')
  }

  async function keyword(workspace: string, phrase: string, device: 'desktop' | 'mobile' = 'desktop') {
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,
         tracked,lists,created_at,updated_at)
       VALUES ($1,$2,$3,lower($3),'DE','de',$4,'google','','manual',true,'{}',1,1)`,
      [workspace, id, phrase, device],
    )
    return id
  }
  return { db, f, keyword, upgrade }
}

export function legacyTopThree(own: number | null, landing = 'https://garten.example/a') {
  return [1, 2, 3].map((organic) => ({
    absolute: organic,
    organic,
    url: organic === own ? landing : `https://www.rival${organic}.example/`,
    title: null,
  }))
}
