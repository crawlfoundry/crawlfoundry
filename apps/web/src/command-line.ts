const plain = /^[\w./:-]+$/
const quoted = (text: string) => (plain.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`)
export type Command = string | { name: string; folder: string }
// One line for the server. The published image runs beside the installation, so a folder of
// the server is mounted for it.
export function commandLine(command: Command, image?: string) {
  const { name, folder } = typeof command === 'string' ? { name: command, folder: '' } : command
  if (image === undefined)
    return `node dist/cf.mjs ${name}` + (folder && ` --directory ${quoted(folder)}`)
  const mount = folder && `-v ${quoted(folder + ':/copies')} `
  return (
    `docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ${mount}` +
    `ghcr.io/crawlfoundry/crawlfoundry:${image} ${name}` +
    (folder && ' --directory /copies')
  )
}
