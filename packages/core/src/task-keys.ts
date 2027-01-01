import type { z } from 'zod'
import type { FreeTaskInput } from '@crawlfoundry/contracts/task-work'
import { digest } from './digest.ts'

// The same page with or without scheme, www and closing slash.
export const plainPage = (url: string) =>
  url
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^[^/?#]+/, (host) => host.toLowerCase())
    .replace(/^www\./, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')

// Leave the path and the site's URL checks intact.
export function briefPage(value: string) {
  return value.replace(
    /^https?:\/\/[^/?#]+/i,
    (origin) => origin.toLowerCase() + (origin.length === value.length ? '/' : ''),
  )
}

// Compare ambiguous old keys with the original brief under the creation lock.
export function freeKey(input: z.output<typeof FreeTaskInput>) {
  const key = (value: string) => 'free:' + digest(value)
  if (input.subject) return { fingerprint: key(input.subject) }
  if (input.gone) {
    const { by, name } = input.gone
    const encoded = encodeURIComponent(name)
    const legacy = key('gone:' + encoded.slice(0, 200))
    if (encoded.length < 200 && !/^https?:\/\//i.test(name)) return { fingerprint: legacy }
    return { fingerprint: key(JSON.stringify(['gone', by, name])), legacy, gone: input.gone }
  }
  const goal = input.goal.toLowerCase().replace(/\s+/g, ' ')
  const pages = [...new Set(input.pages.map(plainPage))].sort()
  const folded = [...new Set(pages.map((url) => url.toLowerCase()))].sort()
  const legacy = key(JSON.stringify([goal, folded]))
  return pages.length
    ? { fingerprint: key(JSON.stringify(['pages', goal, pages])), legacy }
    : { fingerprint: legacy }
}

// One finding, one task: the work type and the page or search term name it.
// The same subject maps to the same fingerprint, so a removed task stays removed.
export function taskKey(workType: string, subject: string) {
  const plain = subject
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[?#].*$/, '')
    .replace(/[^a-z0-9:._/-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-/]+$/g, '')
  const legacy = (workType + ':' + (plain || 'site')).slice(0, 200)
  const value = subject.trim()
  const normalized = /^(?:https?:\/\/|www\.|\/|[^/\s]+\.[^/\s]+\/)/i.test(value)
    ? plainPage(value)
    : value.toLowerCase()
  if (
    legacy === workType + ':' + normalized &&
    normalized !== 'site' &&
    !/[-/]/.test(normalized) &&
    legacy.length < 200
  )
    return { fingerprint: legacy }
  return {
    fingerprint: workType + '::' + digest(JSON.stringify([workType, normalized])),
    prior: { legacy, subject: value },
  }
}
export function taskFingerprint(workType: string, subject: string) {
  return taskKey(workType, subject).fingerprint
}
