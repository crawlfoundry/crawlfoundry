import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { MapsMeasurement } from '@crawlfoundry/contracts/documents'

// Only the worker publishes Maps rankings (data.maps_guard), at the end of a paid run. This
// stores finished ones through its own login, as jobs.area_step does.
export async function storeMaps(
  urls: { migrate: string; worker: string },
  site: WorkspaceId,
  measurements: MapsMeasurement[],
) {
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  try {
    await admin.query(
      `CREATE OR REPLACE FUNCTION data.test_store_maps(w uuid,doc uuid,body jsonb) RETURNS void
       LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
         INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
         VALUES(w,doc,'mapsMeasurement',body->>'phrase',body,encode(sha256(convert_to(body::text,'UTF8')),'hex'),
           (body->>'observedAt')::bigint,(body->>'observedAt')::bigint)
       $$;
       GRANT EXECUTE ON FUNCTION data.test_store_maps(uuid,uuid,jsonb) TO cf_worker`,
    )
  } finally {
    await admin.end()
  }
  const worker = new Client({ connectionString: urls.worker })
  await worker.connect()
  try {
    for (const body of measurements)
      await worker.query('SELECT data.test_store_maps($1,$2,$3)', [
        site,
        randomUUID(),
        JSON.stringify(MapsMeasurement.parse(body)),
      ])
  } finally {
    await worker.end()
  }
}
