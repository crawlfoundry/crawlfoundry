import assert from 'node:assert/strict'
import type { Client } from 'pg'
import { distribution, round } from './stats.ts'

export type Publication = { before: number; notified: number }
export type Observation = { at: number; audit: string; revision: number }

// Instrument a fresh local test cluster only. No Postgres settings, production
// migrations or application clocks need to change to bound the commit time.
export async function publicationLog(db: Client, now: () => number) {
  await db.query(`
  CREATE SCHEMA meter;
  CREATE FUNCTION meter.mark() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
    SET search_path=pg_catalog AS $$
  BEGIN
    PERFORM pg_notify('live_commit',NEW.id::text||':'||(extract(epoch FROM clock_timestamp())*1000)::text);
    RETURN NULL;
  END $$;
  CREATE CONSTRAINT TRIGGER live_publication AFTER UPDATE ON jobs.operation
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (NEW.status='completed' AND OLD.status<>'completed') EXECUTE FUNCTION meter.mark()`)
  // The load generator and Postgres share the same host. Bracket clock
  // offset across five round trips, allowing one millisecond for precision.
  let offset = -Infinity
  for (let i = 0; i < 5; i++) {
    const start = now()
    const tick = await db.query<{ ms: number }>(
      'SELECT (extract(epoch FROM clock_timestamp())*1000)::float8 AS ms',
    )
    const ms = tick.rows[0]?.ms
    assert.ok(ms !== undefined && Number.isFinite(ms))
    offset = Math.max(offset, start - ms - 1)
  }
  const publications = new Map<string, Publication>()
  db.on('notification', ({ payload }) => {
    const notified = now()
    assert.ok(payload)
    const [id, before] = payload.split(':')
    assert.ok(id && !publications.has(id))
    const lower = Number(before) + offset
    assert.ok(lower <= notified, 'Invalid commit window')
    publications.set(id, { before: lower, notified })
  })
  await db.query('LISTEN live_commit')
  return publications
}

// Both timestamps come from the disposable cluster. A deferred trigger runs
// before commit. PostgreSQL delivers NOTIFY only after commit. Never subtract
// subscriber or scheduler delay from the reported upper latency bound.
export function visibility(
  publication: Publication,
  expected: Omit<Observation, 'at'>,
  views: (Observation | undefined)[],
) {
  const { before, notified } = publication
  if (!Number.isFinite(before) || !Number.isFinite(notified) || notified < before || !views.length)
    throw new Error('Invalid publication window')
  const seen: number[] = []
  for (const view of views) {
    if (!view) continue
    if (view.audit !== expected.audit || view.revision !== expected.revision)
      throw new Error('Mixed audit snapshots')
    if (!Number.isFinite(view.at) || view.at < before) throw new Error('Invalid observation time')
    seen.push(view.at)
  }
  const upper = seen.map((at) => at - before)
  const lower = seen.map((at) => Math.max(0, at - notified))
  const fraction = (threshold: number, inclusive: boolean) =>
    upper.filter((ms) => (inclusive ? ms <= threshold : ms < threshold)).length / views.length
  return {
    views: views.length,
    missed: views.length - seen.length,
    commitWindowMs: round(notified - before),
    controllerUpperMs: upper.length ? distribution(upper) : null,
    controllerLowerMs: lower.length ? distribution(lower) : null,
    under1s: fraction(1000, false),
    within1s: fraction(1000, true),
    p95Within2s: seen.length === views.length && fraction(2000, true) >= 0.95,
  }
}
