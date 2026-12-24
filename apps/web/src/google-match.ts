import type { AccountList, GoogleFound, GoogleMatch } from '@crawlfoundry/contracts/google'

export type GoogleAccount = AccountList['accounts'][number]
export const matchKey = (match: GoogleMatch) => match.account + ' ' + match.target

// A replacement keeps the connected property, so its reports and rules stay valid.
export function usableMatches(found: GoogleFound, target?: string) {
  return target ? found.matches.filter((match) => match.target === target) : found.matches
}
// The best property is preselected. A part of a website never is, and several
// Analytics properties for one host leave the choice open. For the same property
// the account that just signed in goes first, the one already in use last.
export function preselected(found: GoogleFound, target?: string, returned?: string) {
  const matches = usableMatches(found, target).filter((match) => match.reach !== 'part')
  const best = matches[0]
  if (!best) return undefined
  if (best.reach === null && matches.some((match) => match.target !== best.target)) return undefined
  const same = matches.filter((match) => match.target === best.target)
  if (!target) return same.find((match) => match.account === returned) ?? best
  const others = same.filter((match) => match.account !== found.current)
  return others.find((match) => match.account === returned) ?? others[0]
}
// The name given at sign-in. Only equal names need the day to tell them apart.
export function accountName(account: GoogleAccount, accounts: GoogleAccount[], locale: string) {
  return accounts.some((other) => other.id !== account.id && other.label === account.label)
    ? account.label +
        ' · ' +
        new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(account.createdAt)
    : account.label
}
export function freeName(base: string, accounts: GoogleAccount[]) {
  const name = base.slice(0, 90).trim()
  const taken = new Set(accounts.map((account) => account.label))
  let next = name
  for (let n = 2; taken.has(next); n++) next = name + ' ' + n
  return next
}
