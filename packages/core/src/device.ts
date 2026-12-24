import type { AccountSession } from '@crawlfoundry/contracts/account'

type Device = AccountSession['device']
// The order matters: Edge, Opera and Samsung also call themselves Chrome, and
// nearly every browser calls itself Safari.
const browsers: [RegExp, NonNullable<Device['browser']>][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'edge'],
  [/\b(?:OPR|OPT|Opera)\//, 'opera'],
  [/\bSamsungBrowser\//, 'samsung'],
  [/\b(?:Firefox|FxiOS)\//, 'firefox'],
  [/\b(?:Chrome|CriOS|Chromium)\//, 'chrome'],
  [/\bVersion\/.*\bSafari\//, 'safari'],
]
const systems: [RegExp, NonNullable<Device['system']>][] = [
  [/\b(?:iPhone|iPad|iPod)\b/, 'ios'],
  [/\bAndroid\b/, 'android'],
  [/\bWindows\b/, 'windows'],
  [/\bCrOS\b/, 'chromeos'],
  [/\b(?:Macintosh|Mac OS X)\b/, 'macos'],
  [/\bLinux\b/, 'linux'],
]
const match = <T>(rules: [RegExp, T][], agent: string) =>
  rules.find(([rule]) => rule.test(agent))?.[1] ?? null

// Only a hint for the person's own list. The browser states it, nobody checks it.
export const device = (agent: string | null): Device => ({
  browser: match(browsers, agent ?? ''),
  system: match(systems, agent ?? ''),
})
