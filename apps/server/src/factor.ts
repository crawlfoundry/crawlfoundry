import { randomInt } from 'node:crypto'
import type { twoFactor } from 'better-auth/plugins/two-factor'
import type {
  FactorChange,
  FactorLoginResult,
  FactorResult,
  FactorState,
} from '@crawlfoundry/contracts/factor'
import { Fault } from '@crawlfoundry/core'

// Without characters that look alike, because people type them from paper.
const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
const spareCode = () => {
  const text = Array.from({ length: 10 }, () => letters[randomInt(letters.length)]).join('')
  return text.slice(0, 5) + '-' + text.slice(5)
}
export const factorOptions = {
  backupCodeOptions: { customBackupCodesGenerate: () => Array.from({ length: 8 }, spareCode) },
} satisfies Parameters<typeof twoFactor>[0]

const pending = /^(?:__Secure-)?[a-z]+\.two_factor=[^;]+/
// After the password the plugin takes the session back and leaves this mark.
export const factorAsked = (cookies: string[]) =>
  cookies.some((cookie) => pending.test(cookie) && !/;\s*Max-Age=0\b/i.test(cookie))

type Call<Body> = (input: { body: Body; headers: Headers }) => Promise<Response>
type WithCode = Call<{ code: string }>
type WithPassword = Call<{ password: string }>
export type FactorCalls = {
  code: WithCode
  spare: WithCode
  enable: WithPassword
  codes: WithPassword
  disable: WithPassword
  // How many spare codes are left.
  left: (userId: string) => Promise<number>
  required: (userId: string) => Promise<boolean>
  current: (headers: Headers) => Promise<{ id: string; enabled: boolean }>
}
export type Factor = ReturnType<typeof factorService>
type Answer = { code?: string; totpURI?: string; backupCodes?: string[] }

export function factorService(calls: FactorCalls) {
  const read = async (response: Response) => ({
    ok: response.ok,
    body: (await response.json().catch(() => ({}))) as Answer,
    cookies: response.headers.getSetCookie(),
  })
  const describe = async (id: string, enabled: boolean): Promise<FactorState> => ({
    enabled,
    required: await calls.required(id),
    codesLeft: enabled ? await calls.left(id) : null,
  })
  return {
    async verifyOperator(id: string, code: string, headers: Headers) {
      const current = await calls.current(headers)
      if (!current.enabled || current.id !== id) return false
      return (await calls.code({ body: { code }, headers })).ok
    },
    async state(headers: Headers) {
      const { id, enabled } = await calls.current(headers)
      return describe(id, enabled)
    },
    // Only the mark of the password step counts. A session in the same request
    // would turn the check into a plain confirmation.
    async finish(code: string, headers: Headers): Promise<FactorLoginResult & { cookies: string[] }> {
      const mark = (headers.get('cookie') ?? '').split(/;\s*/).filter((part) => pending.test(part))
      if (mark.length !== 1) return { result: 'gone', cookies: [] }
      const only = new Headers({ cookie: mark[0]! })
      const call = code.includes('-') ? calls.spare : calls.code
      const { ok, body, cookies } = await read(await call({ body: { code }, headers: only }))
      if (ok) return { result: 'done', cookies }
      switch (body.code) {
        case 'INVALID_CODE':
        case 'INVALID_BACKUP_CODE':
          return { result: 'wrong', cookies }
        case 'ACCOUNT_TEMPORARILY_LOCKED':
          return { result: 'locked', cookies }
        case 'INVALID_TWO_FACTOR_COOKIE':
        case 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE':
          return { result: 'gone', cookies }
        case undefined:
        default:
          throw new Fault('unavailable')
      }
    },
    // The session changes with confirm and off, so their cookies replace it.
    async change(
      change: FactorChange,
      headers: Headers,
    ): Promise<{ result: FactorResult; cookies: string[] }> {
      const refuse = (issue: 'password' | 'code' | 'conflict') => ({
        result: { ok: false as const, issue },
        cookies: [] as string[],
      })
      const { id, enabled } = await calls.current(headers)
      if (enabled === (change.action === 'start' || change.action === 'confirm'))
        return refuse('conflict')
      if (change.action === 'off' && (await calls.required(id))) return refuse('conflict')
      const { ok, body, cookies } = await read(
        change.action === 'confirm'
          ? await calls.code({ body: { code: change.code }, headers })
          : await { start: calls.enable, codes: calls.codes, off: calls.disable }[change.action]({
              body: { password: change.password },
              headers,
            }),
      )
      if (!ok) {
        if (body.code === 'INVALID_PASSWORD') return refuse('password')
        if (body.code === 'INVALID_CODE') return refuse('code')
        if (body.code === 'TOTP_NOT_ENABLED' || body.code === 'TOTP_ALREADY_ENABLED')
          return refuse('conflict')
        throw new Fault('unavailable')
      }
      const secret = body.totpURI && new URL(body.totpURI).searchParams.get('secret')
      return {
        result: {
          ok: true,
          state: await describe(id, change.action === 'confirm' || change.action === 'codes'),
          ...(secret && body.totpURI ? { setup: { uri: body.totpURI, secret } } : {}),
          ...(body.backupCodes ? { codes: body.backupCodes } : {}),
        },
        cookies,
      }
    },
  }
}
