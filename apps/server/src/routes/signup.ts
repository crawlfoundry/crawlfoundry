import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  Accepted,
  CodeState,
  ResetByCode,
  ResetResult,
  ForgotPassword,
  HumanTask,
  InvitedSignup,
  RegistrationSetting,
  SignupConfirm,
  SignupDecision,
  SignupInput,
  SignupRequests,
  SignupRenew,
  SignupResult,
  SignupStarted,
  SignupState,
  SignupTicketInput,
} from '@crawlfoundry/contracts/signup'
import { RegistrationLinks } from '@crawlfoundry/contracts/session'
import { Fault, type signupService } from '@crawlfoundry/core'
import { InvitationReceipt } from '@crawlfoundry/contracts/mail'
import { requestLanguage } from '../language.ts'
import { hashPassword, type Sessions } from '../auth.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export type SignupOptions = {
  signup: ReturnType<typeof signupService>
  visitor: (c: Context) => string
  // Verifies an ALTCHA payload and refuses a second use. Throws invalid_request.
  human: (proof: string) => Promise<void>
  accepted?: (receipt: string) => Promise<void>
  challenge: () => Promise<object>
}
export function signupRoutes(
  auth: Sessions,
  services: Services,
  { signup, visitor, human, challenge, accepted }: SignupOptions,
) {
  const operator = sessionOnly(services.actor)
  // Only a visitor without a session, a key or parameters in the address.
  const guest = (c: Context) => {
    if (new URL(c.req.url).search) throw new Fault('invalid_request')
    if (c.req.raw.headers.has('Authorization') || c.req.header('X-Crawl-Session'))
      throw new Fault('forbidden')
    return visitor(c)
  }
  const open = new Hono()
    .basePath('/api/v1')
    .get('/human', async (c) => respond(c, HumanTask, input(HumanTask, await challenge()), 200))
    .post(
      '/signup',
      validator('json', (raw) => input(SignupInput, raw)),
      async (c) => {
        const from = guest(c)
        const body = c.req.valid('json')
        await human(body.proof)
        return respond(
          c,
          SignupStarted,
          await signup.start(body, from, hashPassword, requestLanguage(c.req.raw)),
          202,
        )
      },
    )
    .post(
      '/signup/invited',
      validator('json', (raw) => input(InvitedSignup, raw)),
      async (c) =>
        respond(
          c,
          SignupStarted,
          await signup.invited(c.req.valid('json'), guest(c), hashPassword, requestLanguage(c.req.raw)),
          202,
        ),
    )
    .post(
      '/signup/state',
      validator('json', (raw) => input(SignupTicketInput, raw)),
      async (c) => {
        guest(c)
        return respond(c, SignupState, await signup.state(c.req.valid('json').ticket), 200)
      },
    )
    .post(
      '/signup/renew',
      validator('json', (raw) => input(SignupRenew, raw)),
      async (c) =>
        respond(
          c,
          SignupState,
          await signup.renew(
            c.req.valid('json').ticket,
            guest(c),
            c.req.valid('json').language ?? requestLanguage(c.req.raw),
          ),
          202,
        ),
    )
    .post(
      '/signup/confirm',
      // The password proves once more that this is the browser that registered.
      validator('json', (raw) =>
        input(
          SignupConfirm.extend({
            password: SignupInput.shape.password,
            receipt: InvitationReceipt.optional(),
          }),
          raw,
        ),
      ),
      async (c) => {
        const from = guest(c)
        const { password, receipt, ...body } = c.req.valid('json')
        const { result, email } = await signup.confirm(body, from)
        if (result === 'done' && receipt) await accepted?.(receipt)
        if (result === 'done' && email) {
          const cookies = await auth.login({ email, password }, c.req.raw.headers)
          for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
        }
        return respond(c, SignupResult, { result }, 200)
      },
    )
    .post(
      '/password-forgotten',
      validator('json', (raw) => input(ForgotPassword, raw)),
      async (c) => {
        const from = guest(c)
        const { email, proof } = c.req.valid('json')
        await human(proof)
        return respond(c, Accepted, await signup.forgot(email, from, requestLanguage(c.req.raw)), 202)
      },
    )
    .post(
      '/password-forgotten/state',
      validator('json', (raw) => input(SignupTicketInput, raw)),
      async (c) => {
        guest(c)
        return respond(c, CodeState, await signup.resetState(c.req.valid('json').ticket), 200)
      },
    )
    .post(
      '/password-forgotten/confirm',
      validator('json', (raw) => input(ResetByCode, raw)),
      async (c) =>
        respond(c, ResetResult, await signup.reset(c.req.valid('json'), guest(c), hashPassword), 200),
    )
  const manage = new Hono()
    .basePath('/api/v1/operator/registration')
    .get('/', async (c) =>
      respond(c, SignupRequests, await signup.requests(await operator(c.req.raw)), 200),
    )
    .post(
      '/',
      validator('json', (raw) => input(RegistrationSetting, raw)),
      async (c) =>
        respond(
          c,
          SignupRequests,
          await signup.setRegistration(await operator(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/links',
      validator('json', (raw) => input(RegistrationLinks, raw)),
      async (c) =>
        respond(
          c,
          SignupRequests,
          await signup.setLinks(await operator(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/:id',
      validator('json', (raw) => input(SignupDecision, raw)),
      async (c) =>
        respond(
          c,
          SignupRequests,
          await signup.decide(
            await operator(c.req.raw),
            input(z.uuid(), c.req.param('id')),
            c.req.valid('json').approve,
          ),
          200,
        ),
    )
  return new Hono().route('/', open).route('/', manage)
}
export type SignupApi = ApplyGlobalResponse<
  ReturnType<typeof signupRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
