// Short names for AI models, one rule for every tile, column and switch. The provider in front, the
// format of the file and words such as "instruct" are left out. The full name goes into the tooltip.
const longest = 22
const noise =
  /[-_.:@](?:i?q\d\w*|bf16|fp\d+|int\d+|\d+bit|gguf|ggml|gptq|awq|mlx|exl2|instruct|preview|latest|free|beta|exp|experimental|it|hf|\d{4}-\d{2}-\d{2}|20\d{6})$/i

// A name with spaces is written for people and stays as it is.
const base = (name: string) =>
  /\s/.test(name) ? name : (name.split('/').filter(Boolean).at(-1) ?? name)
const maker = (name: string) => (base(name) === name ? '' : name.slice(0, name.indexOf('/')))
const parts = (name: string) => base(name).split(/[-:@\s]/)

function plain(name: string) {
  let rest = base(name)
  while (noise.test(rest)) rest = rest.replace(noise, '')
  return rest
}
function cut(name: string, room: number) {
  const signs = Array.from(name)
  if (signs.length <= room) return name
  return (
    signs
      .slice(0, room - 1)
      .join('')
      .replace(/[-_.:@\s]+$/, '') + '…'
  )
}

// All names shown together, in their order. Two that would read the same keep what tells them apart.
export function shortNames(names: readonly string[]): string[] {
  const short = names.map((name) => cut(plain(name), longest))
  return names.map((name, i) => {
    const twins = names.filter((other, j) => other !== name && short[j] === short[i])
    if (!twins.length) return short[i]!
    const apart = [
      parts(name)
        .filter((part) => !twins.every((twin) => parts(twin).includes(part)))
        .join('-'),
      twins.some((twin) => base(twin) === base(name)) ? maker(name) : '',
    ]
      .filter(Boolean)
      .join(' ')
    if (!apart) return short[i]!
    const tail = cut(apart, 14)
    return cut(plain(name), longest - tail.length - 1) + ' ' + tail
  })
}
