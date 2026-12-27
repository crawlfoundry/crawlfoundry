// The network-only fetch service and the core share the same redaction rules.
// No IO, async context, or arbitrary Error object belongs in this wire contract.
export type LogFields = {
  pid?: number
  role?: string
  exitCode?: number
  requestId?: string
  method?: string
  route?: string
  status?: number
  ms?: number
  queue?: string
  jobId?: string
  operationId?: string
  generation?: number
  attempt?: number
  tool?: string
  organizationId?: string
  workspaceId?: string
  // An ErrorCode or a stored failure reason, with the family of the reason.
  code?: string
  family?: 'transient' | 'operator' | 'user' | 'owner' | 'site' | 'internal'
  // A fixed name such as a task kind or a product, and a count.
  kind?: string
  count?: number
  origin?: string
}
const id = /^[0-9A-Za-z-]{8,64}$/
const name = /^[a-z0-9_.-]{1,64}$/
const shapes: { [K in keyof LogFields]-?: (value: unknown) => boolean } = {
  pid: (v) => Number.isInteger(v),
  role: (v) => typeof v === 'string' && name.test(v),
  exitCode: (v) => Number.isInteger(v),
  requestId: (v) => typeof v === 'string' && id.test(v),
  method: (v) => typeof v === 'string' && /^[A-Z]{3,7}$/.test(v),
  route: (v) => typeof v === 'string' && /^[A-Za-z0-9_/:.*{}-]{1,200}$/.test(v),
  status: (v) => Number.isInteger(v),
  ms: (v) => typeof v === 'number' && Number.isFinite(v),
  queue: (v) => typeof v === 'string' && name.test(v),
  jobId: (v) => typeof v === 'string' && id.test(v),
  operationId: (v) => typeof v === 'string' && id.test(v),
  generation: (v) => Number.isInteger(v),
  attempt: (v) => Number.isInteger(v),
  tool: (v) => typeof v === 'string' && name.test(v),
  organizationId: (v) => typeof v === 'string' && id.test(v),
  workspaceId: (v) => typeof v === 'string' && id.test(v),
  code: (v) => typeof v === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(v),
  family: (v) => typeof v === 'string' && /^(transient|operator|user|site|internal)$/.test(v),
  kind: (v) => typeof v === 'string' && name.test(v),
  count: (v) => Number.isInteger(v),
  origin: (v) =>
    typeof v === 'string' && /^https?:\/\/([a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\])(:\d{1,5})?$/.test(v),
}

export function logRecord(level: 'info' | 'warn' | 'error', event: string, fields: LogFields) {
  const merged: Record<string, unknown> = fields
  const kept: Record<string, unknown> = {}
  for (const key of Object.keys(shapes) as (keyof LogFields)[])
    if (merged[key] !== undefined && shapes[key](merged[key])) kept[key] = merged[key]
  return {
    at: Date.now(),
    level,
    event: /^[a-z][a-z0-9_.]{0,63}$/.test(event) ? event : 'invalid_event',
    ...kept,
  }
}
