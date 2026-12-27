import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  MailResult,
  MailSetup,
  MailSettings,
  MailSettingsInput,
  RemoveMailSettings,
} from '@crawlfoundry/contracts/mail'
import {
  checkMailSettings,
  mailSetup,
  type SmtpOptions,
  mailSettings,
  removeMailSettings,
  saveMailSettings,
  sendTestMail,
} from '@crawlfoundry/core/mail'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// Only the installation operator reads or changes the mail server. The
// database checks the operator again and never returns the password.
export function mailRoutes({ actor, db }: Services, key: Buffer, options?: SmtpOptions) {
  const session = sessionOnly(actor)
  return new Hono()
    .basePath('/api/v1/operator')
    .get('/mail/setup', async (c) =>
      respond(c, MailSetup, await mailSetup(db, await session(c.req.raw)), 200),
    )
    .post(
      '/mail/check',
      validator('json', (raw) => input(MailSettingsInput, raw)),
      async (c) =>
        respond(
          c,
          MailSetup,
          await checkMailSettings(db, await session(c.req.raw), key, c.req.valid('json'), options),
          200,
        ),
    )
    .get('/mail', async (c) =>
      respond(c, MailSettings, await mailSettings(db, await session(c.req.raw)), 200),
    )
    .post(
      '/mail',
      validator('json', (raw) => input(MailSettingsInput, raw)),
      async (c) =>
        respond(
          c,
          MailResult,
          await saveMailSettings(db, await session(c.req.raw), key, c.req.valid('json'), options),
          200,
        ),
    )
    .post(
      '/mail/test',
      validator('json', (raw) => input(z.strictObject({}), raw)),
      async (c) => respond(c, MailResult, await sendTestMail(db, await session(c.req.raw)), 200),
    )
    .post(
      '/mail/remove',
      validator('json', (raw) => input(RemoveMailSettings, raw)),
      async (c) =>
        respond(
          c,
          MailResult,
          await removeMailSettings(db, await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
}
export type MailApi = ApplyGlobalResponse<
  ReturnType<typeof mailRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
