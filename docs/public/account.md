# Your account

## Forgot your password

Choose **Forgot password?** on the sign-in page. You receive a link that works once within one hour. A new password ends all sessions. Without a mail server ask the operator. The operator runs `node dist/cf.mjs reset` on the server.

## Second step

Under **Settings → Personal → Security** you add a code from an authenticator app to your password.

- You receive eight spare codes for the day your phone is missing. Each works once. They are shown only once, so keep them outside the phone.
- After several wrong codes the second step pauses for 15 minutes.
- Without phone and spare codes the operator can reset the second step. You then sign in with your password alone.
- The operator of a hosted installation needs the second step to open the admin area. On a private server it is a choice.

## Sessions

You see where you are signed in, with browser, system and last use to the hour. You can end every other session on its own. The current one ends when you sign out. Crawl Foundry does not show IP addresses.

## Change your email address

1. Open **Settings → Personal → Profile** and enter the new address and your password.
2. Open the link in the email to the new address within one hour and confirm the address there.

Until then the old address counts. Afterwards it receives a note that it no longer belongs to the account. Your sessions stay.

- You can withdraw an open change. A new password ends it as well.
- If the address already belongs to another account, nothing changes. Only its owner is told.
- Without a [mail server](installation.md#email-delivery) the address cannot be changed.

## Invite people

Invite people to the organization under **Team**. They need no account beforehand and create one with the link. Anyone who already has an account signs in and joins with it.

- The link belongs to one email address, works once and for seven days. You send it by email or pass it on yourself. An address receives at most one email per minute.
- Access covers all websites, single clients or single websites.

| Access       | What it allows                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Read         | See everything, change nothing.                                                                                                  |
| Edit         | Also work on tasks, start audits, buy data within the own allowance and pause schedules, except the one for AI visibility.       |
| Manage       | Also approve, send reports, delete for good, plan repeated purchases, change settings and invite people within the own websites. |
| Client view  | See shared reports only, never costs or agents.                                                                                  |
| Billing only | See invoices and top up, no websites.                                                                                            |
| Admin        | Everything except deciding about the owner and other admins.                                                                     |

- There is one owner. Only the owner appoints, changes and removes admins and can transfer the ownership. The owner can leave only after that.
- Admins cannot remove each other. Everyone except the owner can leave on their own.
- Whoever manages can archive their websites and clients. Only the owner and admins move them to the trash. [Archive and delete](closing.md).
- Whoever is removed loses access at once. The account itself and other organizations stay.
