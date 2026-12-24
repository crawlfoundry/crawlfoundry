import { connect } from 'node:net'
import { address, compose, type Installation } from './config.ts'
import { execute } from './docker.ts'

export function portInUse(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (used: boolean) => {
      socket.destroy()
      resolve(used)
    }
    socket.setTimeout(2000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

// Docker reports an occupied port only after every other service has started
// and leaves the containers behind. Check before anything is created.
export async function requirePort(origin: string, mode: Installation['mode'], upstream: number) {
  const { local, port } = address(origin)
  const used = mode === 'caddy' ? port : upstream
  const message =
    'Port ' +
    used +
    ' is already in use on this computer. Stop the program that uses it' +
    (mode === 'nginx'
      ? ' or choose another --upstream port for a new installation.'
      : local
        ? ' or choose another address for a new installation, for example --origin http://127.0.0.1:' +
          (used === 65535 ? 3100 : used + 1) +
          '.'
        : '. With an existing HTTPS server choose --mode nginx for a new installation.')
  // The published installer runs in a container and cannot see the ports of
  // the host. Docker answers the question by publishing the port for a moment.
  const image = process.env.CRAWLFOUNDRY_IMAGE
  if (image) {
    const bind = (local || mode === 'nginx' ? '127.0.0.1:' : '') + used + ':' + used
    execute(['run', '--rm', '--pull', 'never', '-p', bind, '--entrypoint', 'true', image], {
      failure: message,
    })
  } else if (await portInUse(used)) throw new Error(message)
}

// The entry point of a running installation holds its own port.
export async function requireOwnPort(i: Installation) {
  const entry = i.mode === 'caddy' ? 'proxy' : 'app'
  if (!compose(i, ['ps', '-q', '--status', 'running', entry]))
    await requirePort(i.origin, i.mode, i.port)
}
