# Your account

## Forgot your password

Choose **Forgot password?** on the sign-in page. You receive a link that works once within one hour. A new password ends all sessions.

Without a mail server, contact the operator. As the operator, verify the account holder’s identity first. The `reset` command replaces the password, ends sessions, revokes API and MCP access for the account and removes its second factor. Set it up again after signing in.

Choose one of the following commands in a shell such as Bash. Set `EMAIL` to the sign-in address and `NEW_PASSWORD_FILE` to the path to a private file with a single line of 12 to 128 characters. Keep the password out of the command and out of chat.

**From source.** Replace the example path with your installation directory.

```sh
node dist/cf.mjs reset --home "$HOME/crawl/instance" --email "$EMAIL" < "$NEW_PASSWORD_FILE"
```

**With Docker.** Set `IMAGE` to the [verified image reference](installation.md#install-published-images) for your installation. Replace `crawlfoundry` only if you chose a different volume name.

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" reset --name crawlfoundry --email "$EMAIL" < "$NEW_PASSWORD_FILE"
```

Delete the password file after a successful reset. Keep no copy with the installation.

## Second step

Under **Settings → Personal → Security** you add a code from an authenticator app to your password.

- You receive eight spare codes for the day your phone is missing. Each works once. They are shown only once, so keep them outside the phone.
- After several wrong codes the second step pauses for 15 minutes.
- Without phone and spare codes the operator can reset the second step. You then sign in with your password alone.
- The operator of a hosted installation needs the second step to open the pages under **Settings** → **Operator**. On a private server it is a choice.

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

## Website settings

Under **Settings** → **Organization** → **Connections** you see every service at the top and each website below. Show only websites with a problem or without a connection, for all services or a single one, and sort by any column. Click a website to see all its connections beside the list. Search by website name, domain or client. Connection counts cover all matching websites you can access, including those on later pages. The overview reads saved results. A missing success date means there is no recorded success for that connection. A connection that needs attention says whether a new sign-in or permission is required. Programs with website read permission can use `sites_connections` and `sites_card`.

Click the pencil to change a detail of the website in its own line. You only need to reload if somebody changed the same setting in the meantime. The address shows its last change and the next regular change after 30 days. You can correct the address once within the first hour.

The modules are sorted by what you want to do: research, measure, work. One switch turns a module off for the whole organization, and **Undo** brings it back. All data stays. While **Visitors** is off, no visits are recorded, so that time will be missing later. The module settings show which schedules, fetches, notifications and agents pause. Shared monitoring schedules skip disabled inputs. Pending notifications may still arrive. Report schedules rest while reports are off and continue afterwards. A single dispatch planned for that time is not sent. Only the agents switch stops new agent runs across the organization.

Only an owner can [transfer a website](site-transfer.md). Managing an organization does not give you the installation operator's rights.
