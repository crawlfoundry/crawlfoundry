// The source launcher also needs this check before the first image pull.
// It runs without a build or installed packages.
export function requireLocalTools(probe: (args: string[], failure: string) => string) {
  const local = /^(unix|npipe):\/\//
  if (process.env.DOCKER_HOST && !local.test(process.env.DOCKER_HOST))
    throw new Error('A local Docker engine is required')
  const endpoint = probe(
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    'Cannot check the Docker context. Select a local Docker context and repeat the command.',
  )
  if (!local.test(endpoint)) throw new Error('Switch to a local Docker context')
  probe(
    ['compose', 'version', '--short'],
    'Docker Compose is missing. Install the Compose plugin and repeat the command.',
  )
}
