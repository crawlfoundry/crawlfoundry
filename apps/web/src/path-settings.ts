import { guideWords, type Search } from './context.ts'
import { digits, websiteSection, word, type Bag } from './path-words.ts'
import { isSiteSetup } from './setup-words.ts'

type Take = (key: keyof Search) => string | undefined
// The window that connects a service, behind the connections it belongs to.
const setupIn = (section: string, rest: Bag, take: Take) =>
  section === 'connections' && isSiteSetup(rest.setup) ? [String(take('setup'))] : []

// A section of the settings of an organization. A connected program opens inside its
// section, by its number in the organization, and so do the keys and the window that connects
// a program.
export function settingsParts(rest: Bag, take: Take) {
  const section = take('s')
  if (!section) return []
  if (!word.test(section)) {
    rest.s = section
    return []
  }
  if (section !== 'agents') return [section, ...setupIn(section, rest, take)]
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
  if (section === 'connections') {
    search.setup = agent
    return !more.length && isSiteSetup(agent)
  }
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

// The same for the settings of a website.
export function siteSettingsParts(rest: Bag, take: Take) {
  const section = take('s')
  if (section && word.test(section)) {
    const name = websiteSection(section)
    return ['settings', name, ...setupIn(name, rest, take)]
  }
  if (section) rest.s = section
  return ['settings']
}
export function siteSettingsIn(section: string | undefined, setup: string | undefined, search: Bag) {
  if (!section) return true
  search.s = websiteSection(section)
  if (setup === undefined) return true
  search.setup = setup
  return search.s === 'connections' && isSiteSetup(setup)
}
