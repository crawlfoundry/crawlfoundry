import { AsyncLocalStorage } from 'node:async_hooks'

import { logRecord, type LogFields } from '@crawlfoundry/contracts/log-record'
export type { LogFields }

// One JSON line per event on stderr (docs/adr/0013-errors.md).
// Retain error class, codes and frames only. Detailed local diagnostics are opt-in.
type Level = 'info' | 'warn' | 'error'
// Only a literal event name compiles, so no data travels in it.
type Literal<E extends string> = string extends E ? never : E

// Tests replace write to read the lines.
export const logOutput = { write: (line: string) => void process.stderr.write(line) }

const context = new AsyncLocalStorage<LogFields>()
// Every log line written inside run carries these fields, for example the
// request ID set by the server or the job set by a worker.
export function withLogContext<T>(fields: LogFields, run: () => T): T {
  return context.run({ ...context.getStore(), ...fields }, run)
}
export function logContext(): LogFields {
  return context.getStore() ?? {}
}

export function logEvent<E extends string>(level: Level, event: Literal<E>, fields?: LogFields) {
  write(level, event, fields)
}

let localRole: 'developer' | 'worker' | undefined
export function traceLocalWork(role: typeof localRole) {
  localRole = role
}
export function backgroundStarted(kind: string) {
  if (localRole) logEvent('info', 'background.started', { role: localRole, pid: process.pid, kind })
}
export function logError<E extends string>(event: Literal<E>, error: unknown, fields?: LogFields) {
  write('error', event, fields, describe(error, 0))
}

// The error handler of a background pass that must not stop its timer. The
// failure is logged and the next tick tries again.
export function logged<E extends string>(event: Literal<E>) {
  return (error: unknown) => logError(event, error)
}

function write(level: Level, event: string, fields: LogFields = {}, error?: object) {
  const record = logRecord(level, event, { ...context.getStore(), ...fields })
  const line = error ? { ...record, error } : record
  logOutput.write(JSON.stringify(line) + '\n')
}

const detail = () => process.env.CF_LOG_DETAIL === '1' && process.env.NODE_ENV !== 'production'

function describe(error: unknown, depth: number): object {
  if (!(error instanceof Error)) return { type: typeof error }
  const code = (error as { code?: unknown }).code
  const cause = depth < 3 && error.cause !== undefined ? describe(error.cause, depth + 1) : undefined
  return {
    name: /^[A-Za-z0-9_$.]{1,60}$/.test(error.name) ? error.name : 'Error',
    ...(typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code) ? { code } : {}),
    ...(detail() ? { message: error.message } : {}),
    frames: frames(error),
    ...(cause ? { cause } : {}),
  }
}

// Stack lines after the message, without local folders above the repository.
function frames(error: Error): string[] {
  const stack = typeof error.stack === 'string' ? error.stack : ''
  const at = error.message ? stack.indexOf(error.message) : -1
  const rest = at >= 0 ? stack.slice(at + error.message.length) : stack.slice(stack.indexOf('\n') + 1)
  return rest
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 12)
    .map((line) =>
      line
        .trim()
        .replace(
          /(?:file:\/\/\/?)?[^\s()]*?[\\/](?=(?:apps|packages|tests|tools|node_modules)[\\/])/g,
          '',
        )
        .slice(0, 200),
    )
}
