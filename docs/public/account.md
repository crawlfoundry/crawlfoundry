# Your account

## Language and appearance

Click your initials at the top right. In the menu you choose the language and whether pages are light, dark or **Same as device**. Your choice applies at once and in every browser where you are signed in. New accounts follow the device. If you already chose light or dark, that stays in place. Before you sign in, you can only choose the language.

Choose **My account** for **Profile** and **Security**. Depending on your access, the menu also shows **Team and balance**, **Team**, **Your access** or **Shared reports**. Operators see **Operator**. Choose the organization name to switch between organizations. If you belong to eight or more organizations, you can search by name. **Sign out** ends this session.

Under **My account → Profile**, turn off **Show balance in the header** to keep just the icon on all your devices.

## Forgot your password

Choose **Forgot password?** and enter your email address. If you have an account, you’ll receive a 12-character code in three groups of four. On any device, choose **I already have a code** and enter the address, code and new password. Capitalization, spaces and dashes don’t matter. Each code works once for 24 hours. Only the three most recent codes can work. Changing your password invalidates them all, ends your sessions and keeps your second factor. Existing links work until they expire.

You can request ten password codes per address in 24 hours, up to three from one network if the installation can distinguish visitors. These requests count separately from sign-up, invitations and address changes. If you reach a limit, check your inbox for a recent code. The page shows when you can try again.

If email delivery is unavailable, contact the operator. As the operator, verify the account holder’s identity first. The `reset` command replaces the password, ends sessions, revokes API and MCP access for the account and removes its second factor. Set it up again after signing in.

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

## Personal search history

Search is free. Typing saves nothing. Open a keyword, crawled page, task or report from the results to add it to **Recent**. The four most recent entries appear first. Opening one again moves it to the top. With the field empty, select an entry and press Delete to remove it. **Clear history** removes the list for this website.

Only you can see your history. It holds up to 20 results per website for 90 days after you last opened each one. You see current names while you have access. Your personal extract includes the type, ID and last opening time. Connected programs cannot read the list.

## Private website chats

Only you can open your chats. Signing out ends the current answer’s access to website data. If a website moves to another client, you cannot open or continue previous conversations there. This also applies to empty chats.

Where chat is enabled, you can ask about backlinks, AI visibility and local rankings over time. You can list saved reports and ask about individual sections. Chat uses your access to this website. It cannot export, send or share reports.

Clearing search history leaves your chats intact. See how to [stop an answer or delete a conversation](chat.md#stop-and-delete).

Chat is off by default. The organization owner or an admin can [enable chat](chat.md#enable-chat), choose models and set spending limits.

## Hide AI features

Under **My account → Profile**, turn off **Show AI features**. On all your devices, these disappear:

- **Ask AI** and the chat bar
- text suggestions, such as replies to reviews, and reading your whole website in Knowledge
- everything that lets you set up, start or instruct agents

The server also stops accepting such requests from you in the app. Your chats and your connected AI stay saved. You can still read and approve tasks and results from agents. AI visibility and the search lab stay because they measure.

This only applies to you. Other members and your connected programs work as before. To turn off chat and agents for the whole organization, use **Modules**.

## Your personal extract

The download includes your account details and preferences, email alert choice, chats, recent searches and the domains you opened. It only includes website data you can still access. Store the file securely because it may contain private questions and answers.

## Sessions

You see where you are signed in, with browser, system and last use to the hour. You can end every other session on its own. The current one ends when you sign out. Crawl Foundry does not show IP addresses.

## Change your email address

1. Open **Settings → Personal → Profile** and enter the new address and your password.
2. Enter the six-digit code sent to your new address in the same signed-in session within 15 minutes. You have three attempts per code.

Until then the old address counts. Afterwards it receives a note that it no longer belongs to the account. Your sessions stay.

- You can withdraw an open change. A new password ends it as well.
- If the address already belongs to another account, nothing changes. Only its owner is told.
- Changing your address requires [email delivery](installation.md#email-delivery). Your own mail server takes priority. If you have none, check whether [Connect](connect.md#email-via-connect) can send the code.

## Email alerts

Under **My account → Profile**, **Alerts by email** turns alerts and summaries on or off together. You still see them in the app. Sign-in codes continue.

## Notifications and schedules

The bell shows an error if some notifications could not be loaded. Reload the page to try again.

Under **All jobs → Planned**, the totals above the list reflect your filters, including when you select a day. Bulk actions apply only to checked schedules visible in the filtered list.

## Invite people

Invite people to the organization under **Team**. They need no account beforehand and create one with the link. Anyone who already has an account signs in and joins with it.

- The link belongs to one email address, works once and for seven days. You send it by email or pass it on yourself. An address receives at most one email per minute.
- Access covers all websites, single clients or single websites.

| Access       | What it allows                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Read         | See everything, change nothing.                                                                                                  |
| Edit         | Also work on tasks, start audits, buy data within the own allowance and pause schedules, except the one for AI visibility.       |
| Manage       | Also approve, send reports, delete for good, plan repeated purchases, change settings and invite people within the own websites. |
| Client view  | Read and respond to shared reports. Costs and agents stay private.                                                               |
| Billing only | See invoices and top up, no websites.                                                                                            |
| Admin        | Everything except deciding about the owner and other admins.                                                                     |

In **Shared reports**, open an edition with your own account. Choose **Approve** or **Ask a question**. You can approve once and ask three different questions of up to 1,000 characters each. Sending the same reply twice counts once. Public links only let you read.

If the connection drops, your question stays on the page. Choose **Try again** to reopen the report. Copy any unsent text before leaving or reloading the page.

The agency sees your name and replies next to the report and gets a bell notification. No email is sent. Withdrawing access stops new replies. The agency keeps the existing ones, including in its report list export. Deleting your account or the website removes your replies.

When replies are deleted, report list downloads covering that website expire. Create a new list for the current data. Files you already downloaded stay on your device.

- There is one owner. Only the owner appoints, changes and removes admins and can transfer the ownership. The owner can leave only after that.
- Admins cannot remove each other. Everyone except the owner can leave on their own.
- Whoever manages can archive their websites and clients. Only the owner and admins move them to the trash. [Archive and delete](closing.md).
- Whoever is removed loses access at once. The account itself and other organizations stay.

## Website settings

Under **Settings** → **Organization** → **Connections** you can review services and their connections for each website. Show only websites with a problem or without a connection, for all services or a single one, and sort by any column. Click a website to see all its connections beside the list. Search by website name, domain or client. Connection counts cover all matching websites you can access, including those on later pages. The overview reads saved results. A missing success date means there is no recorded success for that connection. A connection that needs attention says whether a new sign-in or permission is required. Programs with website read permission can use `sites_connections` and `sites_card`.

Click the pencil to change a detail of the website in its own line. You only need to reload if somebody changed the same setting in the meantime. The address shows its last change and the next regular change after 30 days. You can correct the address once within the first hour.

The modules are sorted by what you want to do: research, measure, work. One switch turns a module off for the whole organization, and **Undo** brings it back. All data stays. While **Visitors** is off, no visits are recorded, so that time will be missing later. The module settings show which schedules, fetches, notifications and agents pause. Shared monitoring schedules skip disabled inputs. Pending notifications may still arrive. Report schedules rest while reports are off and continue afterwards. A single dispatch planned for that time is not sent. Only the agents switch stops new agent runs across the organization.

Only an owner can [transfer a website](site-transfer.md). Managing an organization does not give you the installation operator's rights.
