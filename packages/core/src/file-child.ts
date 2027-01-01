import { writeFileSync } from 'node:fs'

export function prepareFileChild() {
  if (process.platform !== 'linux') return
  try {
    writeFileSync('/proc/self/oom_score_adj', '1000')
  } catch {
    // Some hosts restrict process settings.
  }
}
