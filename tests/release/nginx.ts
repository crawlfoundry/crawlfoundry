import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setDefaultCACertificates } from 'node:tls'
import { Upstream } from '../../deploy/manifest.ts'
import { readerClient } from './agent.ts'
import { call, docker } from './commands.ts'
import { fixtureImage } from './fixture-images.ts'

export function nginxImage() {
  const pins = Upstream.parse(JSON.parse(readFileSync('dist/templates/images.json', 'utf8')))
  return fixtureImage(pins.nginx)
}

// Log only an allowlisted protocol from a successful native client request.
// The file stays in the test proxy's tmpfs. Omit headers, URLs and request bodies.
const readerLog = `
map "$http_x_crawl_client:$uri:$request_method:$status:$http_mcp_protocol_version" $reader_version {
  default 0;
  "${readerClient}:/mcp:POST:200:2025-11-25" 2025-11-25;
  "${readerClient}:/mcp:POST:200:2026-07-28" 2026-07-28;
}
log_format protocol '$reader_version';
access_log /var/run/reader.log protocol if=$reader_version;
`
export function readerProtocol(log: string) {
  const versions = new Set(log.trim().split('\n'))
  assert.equal(versions.size, 1, 'Expected one native MCP version')
  const protocol = [...versions][0]
  assert.ok(protocol === '2025-11-25' || protocol === '2026-07-28', 'Missing native MCP version')
  return protocol
}

export function installNginx(dir: string, home: string, nginx: string, reader: boolean) {
  const folder = join(home, 'proxy')
  mkdirSync(folder)
  const crt = join(folder, 'tls.crt')
  call('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost',
    '-keyout',
    join(folder, 'tls.key'),
    '-out',
    crt,
  ])
  const location = readFileSync(join(dir, 'nginx-location.conf'), 'utf8')
  writeFileSync(
    join(folder, 'nginx.conf'),
    'events{} http {\n' +
      (reader ? readerLog : 'access_log off;\n') +
      'server { listen 127.0.0.1:3410 ssl; ssl_certificate /test/tls.crt; ssl_certificate_key /test/tls.key;\n' +
      location +
      '\n} }',
  )
  docker(
    'run',
    '--name',
    nginx,
    '--pull=never',
    '--network=host',
    '--read-only',
    '--tmpfs',
    '/var/cache/nginx',
    '--tmpfs',
    '/var/run',
    '-v',
    folder + ':/test:ro',
    '--entrypoint',
    'nginx',
    '-d',
    nginxImage(),
    '-c',
    '/test/nginx.conf',
    '-g',
    'daemon off;',
  )
  setDefaultCACertificates([readFileSync(crt, 'utf8')])
  return crt
}
