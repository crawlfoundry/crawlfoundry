# Connect GitHub and approve website changes

Connect a website to its GitHub project and agents can propose finished changes. You approve each change. Crawl Foundry then opens a pull request. If you allow it, it also checks the preview and merges once every check has passed. Agents never see your GitHub account. Without a connection they write instructions only.

## Set up GitHub on your installation

This is off by default, and without it everything else works as before. Turn it on once with one command. It asks for nothing and briefly restarts the application.

```sh
node dist/cf.mjs github --home "$HOME/crawl/instance"
```

The GitHub service runs as a container of its own that alone holds the keys. They go from GitHub straight into this service. You never enter or copy them, and no log or command shows them. The service needs outbound access to GitHub and to the previews and live pages of your websites. Customer links and optional instant revocation require a public HTTPS address. The regular access checks continue with or without a webhook.

GitHub returns every sign-in with a one-time code in the address. Neither the application nor the bundled Caddy logs these addresses. For your own Nginx, new installations get the matching rule in `nginx-location.conf`. On an installation from before, the command first writes this rule, leaves GitHub off and names the step: update the file in your HTTPS server, run `nginx -t`, reload Nginx and repeat the command. A file you edited is never replaced. If another proxy or a CDN sits in front, turn off logging for `/api/v1/github/` there as well.

1. The operator chooses **Set up** at GitHub under **Settings → Operator → Providers** or opens **Action Center → Agents** and chooses **Connect** under **Website changes**. The window first checks whether the service runs and otherwise shows the command above. Choose **Create on GitHub** to create an app for this installation. It may read metadata, checks, statuses and deployments and write contents and pull requests. From the providers you return to the window, from the Action Center you go straight on to choosing the projects.
2. Choose **Connect GitHub** and give the app access to selected projects or all projects. Pick one project for the website. GitHub must confirm that you manage it. Only this project is used for reading files, proposing changes and merging. A matching name or homepage puts a project first. Otherwise, projects appear by last update or by name.
3. If the window shows no project yet, choose **Load projects**. If one is missing from the list, choose **Project is missing**. Both briefly lead to GitHub, refresh the list and confirm your rights. You then continue in the same window.
4. Crawl Foundry may now read the files of this website and prepare changes. What happens after your approval depends on the level of the connection.

| Level          | After your approval                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `pull_request` | Crawl Foundry opens a draft pull request and stops. You merge on GitHub, then it looks for the change on the live website. |
| `merge`        | Crawl Foundry opens the pull request, waits for the checks and the preview and merges.                                     |

Changing the level creates a new connection. Open approvals end, and nothing approved as a proposal is ever merged later. GitHub has no permission for branches only, so the app needs write access to contents for both levels. The service of your installation enforces the difference: with `pull_request` it only writes branches starting with `cf/`.

An update keeps the keys and all connections. If the service fails, the application runs on without GitHub. Check `services.github` with `status` and repeat the command. `--disable` turns the service off and keeps the keys and connections. Turn it on again and everything works as before, without a new app. `remove` deletes them for good. Then also delete the app on GitHub under **Developer settings → GitHub Apps**.

The app key is stored in the volume `github-store` and is not part of a backup. After a restore into a new directory, the previous connections no longer work, not even once GitHub is set up again. Nothing is deleted: accounts, projects and history stay visible, and Crawl Foundry names the reason and the next step. The operator runs the command there and sets up the app again. Then sign in once per GitHub account and confirm the project of each website. The previous project is already selected. Until then agents hand in instructions only, and an approval names the reason. Nothing reaches GitHub through an old connection. Customers get a new link. The same applies when the public address changes. **Disconnect** ends open approvals at once. Your website stays as it is.

### Project type

When you connect, Crawl Foundry checks the selected folder for a framework configuration, CMS files or a static home page. It reads at most one `package.json` up to 16 KiB and never runs project code. The connection shows the suggestion and the file behind it. Missing or conflicting evidence leaves the type unknown. This gives agents no additional file access.

### Immediate revocation (optional)

1. Under **Settings → Operator → Providers → GitHub** save a separate random key of 32 to 256 printable ASCII characters without spaces. Use it only for this GitHub App. Crawl Foundry stores it encrypted.
2. On GitHub open **Developer settings → GitHub Apps → Edit → Webhook**. Enable **Active**, set the URL to your HTTPS origin followed by `/api/v1/github/webhook`, enter the same key as **Secret**, keep certificate verification on and save. Use JSON. GitHub Apps receive installation and repository access events automatically. No additional repository permissions are needed.
3. Check **Recent deliveries** for a successful ping. The endpoint accepts signed deliveries up to 64 KiB. Check failed deliveries and redeliver after fixing the cause. The normal checks still run.

Deleting, suspending or unsuspending an installation disconnects its websites. Removing repositories affects only their connections. Open approvals end. No further changes can be sent. Check GitHub for requests already sent. Even after access returns, sign in again and reconnect the project explicitly. Repeated deliveries cannot restore access.

### Several GitHub accounts

An organization can work with several GitHub accounts, its own and those of customers. In the settings of the organization, **GitHub** shows all accounts and the project of every website. A GitHub account always works with one organization of this installation only.

- **Add account**, **I can**: you sign in at GitHub and choose the account and the projects there. GitHub asks which of your accounts to use.
- **Add account**, **My customer**: you send a link. The customer needs no account here. If they share all projects on GitHub, they then choose which one to share with your organization. The link is valid for seven days and works once. It also ends when you withdraw it or your rights change. Only an administrator can do this.
- **Remove account** first names every website that loses its project and also ends the access on GitHub. If GitHub does not answer, the account is still locked here at once. Crawl Foundry ends it there as soon as GitHub answers again. **Try again** does it right away.

Administrators choose from all shared projects. If somebody shares their whole GitHub account, administrators also see the names of the private projects this person manages. People who manage single websites see the projects GitHub confirmed for them. They can also change what happens after an approval for the project already connected to their website, even if a colleague connected it. When you [hand over a website](site-transfer.md), its project disconnects automatically.

Protect the main branch on GitHub. Require current checks and an up-to-date branch, and allow neither exceptions nor direct pushes. A repository without any check is never merged automatically.

Before you approve a change for automatic publication, Crawl Foundry checks the project and branch rules. It uses the first permitted method in this order — merge commit, squash, rebase. If the choice changes, review the change again. After the merge, Crawl Foundry checks the starting version and the complete file tree against the approved change, even if GitHub assigned a new commit ID. A merge counts as automatic only if GitHub confirms the connected app performed it.

If GitHub does not show the rules (`merge_unreadable`), ask the project owner to check the app’s read access. If the merge is blocked (`merge_restricted`), check the allowed methods and required approvals on GitHub. Use a required merge queue there. Keep branch protection on.

## Approve a change

For publication we check new and changed paragraphs, including image descriptions, titles and page descriptions. Each conflict shows the passage and its confirmed source. Numbers without a source link are advisory. You can still approve a result without a matching GitHub connection. In that case only the supplied page text is checked.

If there is a conflict, return the change with **Back to the agent**. The instruction already names the passages and you can still edit it. If you approve anyway, the task history shows who did it and when. If the text or a relevant fact has changed, choose **Check again**. This costs nothing and starts no agent. All other checks still apply.

A task with a finished change shows every affected page before and after and lists everything else that changes in the files. An approval covers exactly this version. It is valid for up to 24 hours, only for a signed-in person with access to the task. API keys, MCP connections and agents cannot approve.

| State                     | Meaning                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| Checks or preview running | The approval stays valid. Crawl Foundry checks again every 30 seconds to ten minutes.                     |
| Preview not readable      | A preview behind a login without a working key counts as unreadable and is never merged.                  |
| Merged                    | The change is in the project. Crawl Foundry looks for it on the live website.                             |
| Live                      | The change was found on the live website.                                                                 |
| Merged, not live          | Nothing was found after 15 minutes. The task names the known cause, such as a cache or a missing release. |
| Outdated                  | A check failed, the preview does not show the approved content or the project has changed. Approve again. |

Merging or closing the pull request on GitHub is followed too. If a connection breaks while something is being sent, use **Check again**. Nothing is sent twice.

### Use the API

All calls belong to a signed-in session with the headers `X-Crawl-Session` and `X-Crawl-Access` and start with `/api/v1/workspaces/{workspace}`. `GET /repository` shows the connection and its revision. `service` is `ready`, `setup` or `off`, and `lost` marks a connection whose keys are missing. `GET /api/v1/organizations/{organization}/github` lists the accounts and the shared projects. `POST /repository` with `action` `choose`, `installationId`, `repositoryId`, `access` and `revision` connects one of them. `POST /repository` with `action` `disconnect` and `revision` ends it. `POST /tasks/{task}/repository` accepts these actions.

If previews on Vercel are protected, keep the protection. Create a secret in the project under **Protection Bypass for Automation**. In the settings of the organization, **GitHub** asks for it next to the website as soon as a preview is protected, and offers to replace or remove it later. Through the API, send it with `POST /repository`, `action` `protect`, `revision` and `secret`. `secret: null` removes it. Only the GitHub service stores it, no answer returns it, and it is sent only to the preview address that Vercel itself reported to GitHub. The level `pull_request` does not need it. Both `GET` calls above show in `preview` what the service last saw: `state` is `open`, `protected`, `accepted` or `refused`, or `null` without a readable preview, and `saved` says whether a secret is stored.

The review returns `review.content` with the state, reason, checksum and findings. Only when its state is `review` does approval also require `override: true` from the person who saw those findings. If the content or knowledge changed, request another review.

| `action`    | Effect                                                                                                                                                    |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`    | Reads the stored state without asking GitHub.                                                                                                             |
| `review`    | Takes `proposalId` and returns the change and a `token`. In `rest`, an empty list proves that nothing else changes and `null` means that this is unknown. |
| `approve`   | Takes `token` and `confirmed: true`. The token works once.                                                                                                |
| `reconcile` | Moves the approved change one step forward.                                                                                                               |
| `recover`   | Reads the result of an interrupted step and never writes to GitHub.                                                                                       |

`draft` with reason `waiting` means that checks or the preview are still running, `preview` that the preview could not be read. `stale` ends the approval, with reason `rejected` if GitHub refused and `expired` if GitHub has not answered and shows no open pull request one minute after the approval ran out. A merged change can still be confirmed on the website if the connection has changed since. While `draft_pending` or `merge_pending` remains with reason `unknown`, repeat `recover` and send nothing else.

An agent with an [MCP connection](mcp.md) reads files with `task_source` and submits complete new contents with `task_propose`. It may change up to 16 existing files with 16 KB each and 64 KB in total. A JSON file may have 48 KB, has to stay valid and is only accepted in a folder below `content`, for example `content/pages/home.json`. Paths outside the connected folder, workflows, configuration and files that look like secrets are refused.

To correct a link, the agent names the old address as `before` and the new one as `after`. The change counts as live once the page links to the new address and no longer to the old one.

An agent carrying out your assigned task can read the same eligible files and propose one untested change per run. It can replace the contents of existing files. It cannot create or delete files. Only a person can open the pull request, approve it and merge it. File access adds no fee. Model calls count towards the run maximum. With an older Connect relay the agent works without these file tools.

## Let an agent read selected files

An agent service with an [own key](agent-key.md) can also check files in an isolated virtual machine. This needs a dedicated Linux x64 host with KVM and is meant for test installations. It cannot run together with the GitHub service above, turn that off first. The approval covers one run, one read and five minutes.

- Up to 16 text files of 16 KiB each and 64 KiB in total. Paths start at the root of the project, for example `web/src/header.ts`. Folders, wildcards, hidden files, executables and symbolic links are refused.
- Check every file for secrets before you approve. The automatic filter recognizes only known patterns.
- If the branch moves on while the files are fetched, nothing is delivered.

To approve a read, select **Start now** and send `POST /tasks/{task}/repository-read` with `action` `grant`, `confirmed: true`, the `wakeId` of this start, `repositoryId`, `revision`, the full `commit` and the list `paths`. Only the person who started the run can do this. `action` `revoke` with `wakeId` withdraws the approval. Neither call starts a run or costs anything.

### Check canonical links before paying for a model

A start can first check that every selected HTML file contains exactly one valid canonical link in its `<head>`. The check is free and runs in the virtual machine. The model is only asked afterwards and sees the rule and the result, never the files.

1. Send this body to `POST /tasks/{task}/start`.

   ```json
   {
     "quote": true,
     "repositoryCheck": {
       "kind": "html_canonical",
       "repositoryId": 84,
       "revision": 1,
       "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
       "paths": ["web/index.html", "web/about.htm"]
     }
   }
   ```

2. Check selection, model, prices, maximum and expiry in the answer. To approve, send the body again without `quote`. Add `maximumCents`, a new UUID as `key`, `direct` with `proof` and `expiresAt` from the offer and `"confirmed": true` inside `repositoryCheck`.
3. The step `checked` of the task shows `HTML canonical: pass` or `HTML canonical: fail`. If the answer is lost, repeat the request with the same `key`.

### Start and stop the profile

Set up the [own agent key](agent-key.md) including the database login and leave the agent service stopped. Install `templates/cf-sandboxd.service` for the virtual machine. The installation needs an HTTPS domain on port 443. Put the configuration of a GitHub app with read access in `secrets/github-app`, owned by user ID 10001 with mode 0400. Create an empty bridge network `<installation-id>-github-egress` and limit it to GitHub in the firewall. A signed installation also needs `CF_RELEASE_EVIDENCE` and `CF_RELEASE_PUBLIC_KEY`.

```sh
dir=/srv/crawlfoundry
node dist/cf.mjs repository-check --home "$dir"
node dist/cf.mjs repository-start --home "$dir" --confirm
node dist/cf.mjs status --home "$dir"
```

`repository-check` changes nothing and starts nothing. It must report `status: checked`. `repository-start` replaces the application container for a moment, after which approved jobs can cost money. Check schedules and budgets first.

Before an update or a restore, let jobs finish and run `node dist/cf.mjs repository-stop --home "$dir"`. Repeat the command if it was interrupted. After a restart the profile stays off until you start it again.
