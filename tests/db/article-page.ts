import type { Fetched } from '@crawlfoundry/contracts/fetch'

// Both crawls follow the same links. The scale test additionally checks navigation and metadata.
export function articlePage(
  path: string,
  size: number,
  layout: 'plain' | 'navigation',
): Promise<Fetched> {
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  if (path !== '/' && !(n >= 1 && n <= size))
    return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
  const links = [1, 2, 3, 7]
    .map((step) => n + step)
    .filter((next) => next <= size)
    .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + ' lesen</a>')
    .join('')
  const navigation = layout === 'navigation'
  const html =
    '<html lang="de"><title>Gartenpflege Teil ' +
    n +
    '</title>' +
    (navigation ? '<meta name="description" content="Tipps zur Gartenpflege, Teil ' + n + '">' : '') +
    '<h1>Gartenpflege ' +
    n +
    '</h1>' +
    (navigation ? '<nav><a href="/">Start</a><a href="/artikel/1">Erster Artikel</a></nav>' : '') +
    '<main><p>' +
    'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(20) +
    '</p>' +
    links +
    '</main>' +
    (navigation ? '<footer><a href="/">Impressum</a></footer>' : '') +
    '</html>'
  return Promise.resolve({ ok: true, path, status: 200, redirects: 0, html })
}
