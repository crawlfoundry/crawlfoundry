import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

// Each server has its own temporary trust anchor. No root store, hosts file
// or process-wide TLS setting is changed, and the private key stays in memory.
export function temporaryCertificate(host: string, ...aliases: string[]) {
  const gitOpenSSL =
    process.platform === 'win32' &&
    process.env.ProgramFiles &&
    join(process.env.ProgramFiles, 'Git', 'usr', 'bin', 'openssl.exe')
  const generated = spawnSync(
    gitOpenSSL && existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=' + host,
      '-addext',
      'subjectAltName=DNS:' + [host, ...aliases].join(',DNS:'),
      '-keyout',
      '-',
      '-out',
      '-',
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 },
  )
  if (generated.status !== 0) throw new Error('OpenSSL could not create the temporary lab certificate')
  return { cert: new X509Certificate(generated.stdout).toString(), key: generated.stdout }
}
