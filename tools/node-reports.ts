import type { ChildProcess } from 'node:child_process'
import { logEvent } from '@crawlfoundry/core/log'

export function reportArgs(args = process.execArgv) {
  const flags: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--report-on-fatalerror' || arg === '--report-exclude-env') flags.push(arg)
    else if (arg.startsWith('--report-directory=')) flags.push(arg)
    else if (arg === '--report-directory' && args[i + 1] && !args[i + 1]!.startsWith('-'))
      flags.push('--report-directory=' + args[++i])
  }
  if (flags.includes('--report-on-fatalerror') && !flags.includes('--report-exclude-env'))
    flags.push('--report-exclude-env')
  return flags
}

export function traceChild(child: ChildProcess, role: string) {
  const pid = child.pid
  if (pid === undefined) return
  logEvent('info', 'process.started', { role, pid })
  child.once('exit', (code, signal) => {
    logEvent('info', 'process.ended', {
      role,
      pid,
      ...(code === null ? { code: signal ?? 'unknown' } : { exitCode: code }),
    })
  })
}
