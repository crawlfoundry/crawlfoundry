// Entry point of the published installer image. It needs only the Docker socket:
//   docker run --rm -v /var/run/docker.sock:/var/run/docker.sock IMAGE install
// The installation lives in one named volume. The controller runs in a second
// container that sees this volume under the path the Docker engine itself uses,
// so the engine can mount single files of it into the services.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'

const socket = '/var/run/docker.sock'
const volumeName = /^[a-z0-9][a-z0-9_.-]{0,62}$/
const messages = {
  de: {
    start:
      'Der Installer prüft deine Version. Bei einem Update prüft er deine Sicherung und startet die Dienste neu.',
    failed:
      'Die Aktualisierung ist fehlgeschlagen. Prüfe die Meldung und den Zustand deiner Installation.',
    resume: 'Die Aktualisierung ist offen. Wiederhole sie mit derselben Version und demselben Namen.',
    digest: 'Starte das geprüfte Paket mit seiner vollständigen Kennung.',
  },
  en: {
    start:
      'Checking your version. If an update is needed, the installer will check your backup and restart the services.',
    failed: 'Update failed. Check the message and the status of your installation.',
    resume: 'Update unfinished. Repeat it with the same version and installation name.',
    digest: 'Start the verified installer using its full image identifier.',
  },
}

function updateMessages(args) {
  if (args[0]?.startsWith('-') && args.includes('update'))
    throw new Error('Use update before its options.')
  if (args[0] !== 'update') return
  const index = args.indexOf('--lang')
  const language = index === -1 ? 'en' : args.splice(index, 2)[1]
  if (!['de', 'en'].includes(language)) throw new Error('Use --lang de or --lang en.')
  return { ...messages[language], language }
}

function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

// The host name is not reliable, the mount table always names the container.
function currentContainer() {
  const id = /\/containers\/([0-9a-f]{64})\//.exec(readFileSync('/proc/self/mountinfo', 'utf8'))?.[1]
  const info = id && docker(['container', 'inspect', '--format', '{{.Image}} {{.Config.Image}}', id])
  if (!info) throw new Error('Start this image with docker run and a local Docker engine.')
  const [image, name] = info.split(' ')
  return { id, image, name }
}

function volumePath(name, create) {
  if (!volumeName.test(name))
    throw new Error('Use lowercase letters, digits, dots, dashes and underscores for the name.')
  const inspect = () => docker(['volume', 'inspect', '--format', '{{.Mountpoint}}', name])
  let path = inspect()
  if (
    !path &&
    create &&
    docker(['volume', 'create', '--label', 'org.crawlfoundry.installation=1', name])
  )
    path = inspect()
  if (!path) throw new Error('No installation named ' + name + '. Run install first or check --name.')
  return path
}

function parse(args) {
  let name = 'crawlfoundry'
  let from
  const rest = []
  for (let n = 0; n < args.length; n++) {
    if (args[n] === '--home') throw new Error('Choose an installation with --name instead of --home.')
    if (args[n] === '--name') name = args[++n] ?? ''
    // The stopped source of a restore is another volume.
    else if (args[n] === '--from') from = args[++n] ?? ''
    else rest.push(args[n])
  }
  return { name, from, rest }
}

// The outer installer does not mount the installation volume.
function interrupted(image, name) {
  const result = docker([
    'run',
    '--rm',
    '--pull=never',
    '--network=none',
    '--mount',
    'type=volume,source=' + name + ',target=/check,readonly',
    '--entrypoint=node',
    image,
    '-e',
    "console.log(require('node:fs').existsSync('/check/instance/update.json'))",
  ])
  return result !== 'false'
}

function main({ name, from, rest }, update) {
  const controller = ['/srv/crawl/cf.mjs', ...rest]
  if (!rest.length || rest.includes('--help')) {
    console.log('  crawlfoundry update [--name NAME] [--lang de|en] [--offline]')
    const env = { ...process.env, CRAWLFOUNDRY_IMAGE: 'help' }
    spawn('node', controller, { stdio: 'inherit', env })
    return
  }
  if (!existsSync(socket))
    throw new Error(
      'The Docker socket is missing. Add -v /var/run/docker.sock:/var/run/docker.sock after docker run.',
    )
  const system = docker(['info', '--format', '{{.OperatingSystem}}'])
  if (!system) throw new Error('The Docker engine does not answer on the mounted socket.')
  const self = currentContainer()
  if (update && !/^ghcr\.io\/crawlfoundry\/crawlfoundry@sha256:[a-f0-9]{64}$/.test(self.name))
    throw new Error(update.digest)
  if (['backup-auto', 'backup-export'].includes(rest[0])) {
    const index = controller.indexOf('--directory')
    if (controller.some((arg) => arg.startsWith('--directory=')))
      throw new Error('Use --directory /copies with a writable bind mount.')
    if (index >= 0) {
      const target = controller[index + 1]
      const mounts = JSON.parse(
        docker(['container', 'inspect', '--format', '{{json .Mounts}}', self.id]) ?? '[]',
      )
      const bind = mounts.find((m) => m.Type === 'bind' && m.RW && m.Destination === target)
      if (!bind || target === socket || !statSync(target).isDirectory() || !bind.Source.startsWith('/'))
        throw new Error(
          'Mount a private writable host directory at /copies and use --directory /copies.',
        )
      controller[index + 1] = bind.Source
    }
  }
  const creates = rest[0] === 'install' || rest[0] === 'restore'
  const home = volumePath(name, creates)
  const mounts = ['--mount', 'type=volume,source=' + name + ',target=' + home]
  if (from !== undefined) {
    const source = volumePath(from, false)
    mounts.push('--mount', 'type=volume,source=' + from + ',target=' + source)
    controller.push('--from', source + '/instance')
  }
  if (update) console.log(update.start)
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--interactive',
      '--pull=never',
      // The controller lock is an abstract socket and must be visible to every controller.
      '--network=host',
      '--volumes-from=' + self.id,
      ...mounts,
      '--env=CRAWLFOUNDRY_IMAGE=' + self.image,
      ...(process.env.CF_COMPUTER_SUBSCRIPTION === '0' ? ['--env=CF_COMPUTER_SUBSCRIPTION=0'] : []),
      ...(update ? ['--env=CRAWLFOUNDRY_UPDATE_LANG=' + update.language] : []),
      ...(system === 'Docker Desktop' ? ['--env=CRAWLFOUNDRY_DESKTOP=1'] : []),
      '--entrypoint=node',
      self.image,
      ...controller,
      '--home',
      home + '/instance',
    ],
    { stdio: 'inherit' },
  )
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  function finish(code) {
    process.exitCode = code ?? 1
    if (update && code !== 0) {
      const resume = code === 2 || interrupted(self.image, name)
      process.exitCode = resume ? 2 : 1
      console.error(resume ? update.resume : update.failed)
    }
    if (code === 0 && rest[0] === 'install')
      console.log(
        'Manage it with: docker run --rm -v ' +
          socket +
          ':' +
          socket +
          ' ' +
          self.name +
          ' status|stop|start' +
          (name === 'crawlfoundry' ? '' : ' --name ' + name),
      )
  }
  child.on('error', () => finish(null))
  child.on('exit', finish)
}

let update
try {
  const args = parse(process.argv.slice(2))
  update = updateMessages(args.rest)
  main(args, update)
} catch (error) {
  console.error(error.message)
  if (update) console.error(update.failed)
  process.exitCode = 1
}
