import type { GithubProject } from '@crawlfoundry/contracts/repository'

type Project = Omit<GithubProject, 'baseBranch'>

export function projectOrder<T extends Project>(domain: string, projects: T[]) {
  const host = domain.toLowerCase().replace(/^www\./, '')
  const names = [host, host.replaceAll('.', '-'), host.replaceAll('.', ''), host.split('.')[0]]
  const score = (project: T) => {
    if (project.homepageHost?.toLowerCase().replace(/^www\./, '') === host) return 5
    const index = names.indexOf(project.repo.toLowerCase())
    // An account named like the website decides between projects that fit equally well.
    const owned = names.includes(project.owner.toLowerCase()) ? 0.5 : 0
    return (index < 0 ? 0 : names.length - index) + owned
  }
  const compare = (a: T, b: T) =>
    score(b) - score(a) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.repo.localeCompare(b.repo)
  const rows = projects.toSorted(compare)
  const [first, second] = rows
  // Leave ambiguous matches for the person to decide.
  const suggested = first && (!second || score(first) > score(second)) ? first : undefined
  return { rows, suggested, compare }
}
