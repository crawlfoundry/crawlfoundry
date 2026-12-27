import { guideWords, type Search } from './context.ts'
import { digits, word, type Bag } from './path-words.ts'

// A section of the settings of an organization. A connected program opens inside its
// section, by its number in the organization, and so do the keys and the window that connects
// a program.
export function settingsParts(rest: Bag, take: (key: keyof Search) => string | undefined) {
  const section = take('s')
  if (!section) return []
  if (!word.test(section)) {
    rest.s = section
    return []
  }
  if (section !== 'agents') return [section]
  const agent = take('agent')
  if (agent) return [section, agent]
  const guide = take('guide')
  if (guide) return [section, 'connect', guide]
  if (rest.ansicht !== 'schluessel') return [section]
  take('ansicht')
  return [section, 'keys']
}
export function settingsIn(parts: readonly string[], search: Bag) {
  const [section, agent, ...more] = parts
  if (section) search.s = section
  if (agent === undefined) return true
  if (section !== 'agents') return false
  if (agent === 'connect') {
    const [guide = '', ...rest] = more
    search.guide = guide
    return !rest.length && (guideWords as readonly string[]).includes(guide)
  }
  if (more.length) return false
  if (agent === 'keys') {
    search.ansicht = 'schluessel'
    return true
  }
  if (!digits.test(agent)) return false
  search.agent = agent
  return true
}
