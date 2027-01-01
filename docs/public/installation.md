# Install and operate Crawl Foundry

Crawl Foundry runs on your computer. You can add your first website without a Cloud account or an API key.

Choose **preview 0.0.6** for your system. Setup checks your computer and asks before installing anything. [All files on GitHub](https://github.com/crawlfoundry/crawlfoundry/releases/tag/v0.0.6-preview.1)

- **[Download for Windows](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/CrawlFoundry-Setup.exe)** — Double-click `CrawlFoundry-Setup.exe`. Follow the prompts. If Windows needs to restart, open the file again afterwards.
- **[Download for macOS](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/CrawlFoundry-macOS.zip)** — Unzip `CrawlFoundry-macOS.zip` and open `CrawlFoundry.command`. Follow the prompts in Terminal. If Docker Desktop is missing, setup offers to install it through an existing Homebrew installation or open the official guide.
- **[Download for Linux](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/linux.sh)** — Download `linux.sh`. Open a terminal in your downloads folder and run `bash linux.sh`. On supported Ubuntu and Debian versions you can choose to install Docker during setup.

On first use, Docker downloads the services it needs. This can take several minutes. When the one-time code appears, open the address shown on the same computer (normally `http://127.0.0.1:3100`). Enter the code within 15 minutes and keep it private. Create your operator account and [add your first website](getting-started.md#run-the-first-crawl). You can set up [Connect](connect.md#connect) later.

**Windows found an installation?** Open or start it in the wizard. For a second installation, choose **Add installation** and check the suggested address. Choose **Install separately** for a new database and local account. Your first installation stays in place. Use the address shown for each installation.

**Storage or port 3100 in use on Linux or macOS?** Setup suggests a new address and separate storage. Confirm only if you want another installation with its own database and account. Press Enter to cancel and [keep using your existing installation](#use-the-same-installation-again).

**Missing or expired code?** On Windows, reopen the same setup file. Choose **Get a new code**, then **Copy code**. This invalidates the previous code. Already have an account? Choose **Open in browser** and sign in. On macOS or Linux, use the [command for a new code](#use-the-same-installation-again).

**Need another drive?** If Docker Desktop is missing on Windows, use **Choose drive** before installation. This sets the location for shared Docker storage. Moving existing storage affects all Docker projects. Back them up first. In Docker Desktop, open **Settings → Resources → Advanced** on [Windows](https://docs.docker.com/desktop/features/wsl/) or **Settings → VM resources → Disk image location** on [Mac](https://docs.docker.com/desktop/troubleshoot-and-support/faqs/macfaqs/). On Linux, setup uses the local Docker engine’s storage.

**Where is my data?** Docker stores the installation in a volume named `crawlfoundry` and the database in a separate volume. Your work stays there even if you move the downloaded files. Keep the volumes and original image. Before resetting Docker or switching computers, [back up your data](#back-up-and-update) and store the recovery key separately.

**Using an existing installation?** Open its address in your browser. If you see **Create account**, enter your email address and a password of at least 12 characters. If the app asks for a code, enter the six digits from the email within 15 minutes. Keep that tab open. Add your site under **Your first website**. If you already have an account, use **Sign in** or **Forgot password?** on that same installation.

## Install published images

For a manual installation, use Docker Desktop or Docker Engine with Linux containers on AMD64 or ARM64. You can install it without Git, Node.js or a GitHub login. To change the code, [build from source](#install-with-one-command). A direct upgrade from this preview to the first stable release has not been verified.

**Leave real payments off for this preview.** If upgrading an installation that used payments, [check pending refunds](payments.md) first.

<details>
<summary>Manual Docker installation for advanced users</summary>

### Check the installer

Use a terminal on the computer running Docker. Check that `docker version` shows both a client and a Linux server. The installer uses the [Docker socket](https://docs.docker.com/engine/security/) to create services and volumes. This gives it control of your Docker engine.

Install [Cosign](https://docs.sigstore.dev/cosign/system_config/installation/) and run this check. It verifies the exact image against this project's [build workflow](https://github.com/crawlfoundry/crawlfoundry/actions/runs/52772747410).

```sh
cosign verify ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd --certificate-identity https://github.com/crawlfoundry/crawlfoundry/.github/workflows/images.yml@refs/heads/main --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Continue only if verification succeeds. The long identifier after `@sha256:` pins the same image in both commands. This signature identifies the build. The separately signed stable installation package is still pending.

### Start the services

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd install
```

1. Wait for the terminal to show the address and a one-time code. On that computer, open `http://127.0.0.1:3100`. Keep the code private and enter it within 15 minutes.
2. Create the operator account with your name, email and password. Follow [the setup](#set-up-your-installation), then [add a website](getting-started.md#run-the-first-crawl).
3. Save the recovery key separately and [check a backup](#back-up-and-update) before you rely on the installation. Docker stores the installation in a volume named `crawlfoundry`. Keep that volume when you stop or restart.

</details>

### Use the same installation again

For `code`, `status`, `stop` and `start`, replace the final word `install` in the Docker command. For a named installation, include `--name NAME` on every call. This is the Docker volume name. Use `--home DIR` when running from source.

| What you need                            | What to type after the image identifier  |
| ---------------------------------------- | ---------------------------------------- |
| A new setup code                         | `code`                                   |
| Check services, setup and backups        | `status`                                 |
| Stop the services and keep the data      | `stop`                                   |
| Start the same installation              | `start`                                  |
| Use port 3200 for a **new** installation | `install --origin http://127.0.0.1:3200` |

A status exit code of 2 before setup or the first verified backup means a step is still open. Check `database.installed`, `backup` and the individual services. After setup and a successful backup check, run `status` again.

- For a second installation, choose a different port and add the same distinct `--name NAME` to **every** command for it.
- Create a private folder for the key. Add `-v "$HOME/crawl-keys:/keys"` **before** the image identifier and use `recovery-key --directory /keys` after it. Use a separate mount for archives. The installer removes its own container after each command.
- Skip `--connect` for a standalone installation. To [connect while installing](connect.md#connect-while-installing), use the private command from your Cloud account.
- Local Umami, JavaScript rendering and builds from source currently need AMD64.

**Files and input in Docker.** Set `IMAGE` in the shell examples below to the full verified image reference above, including `@sha256:…`. If a command reads a file via `<` or input via `|`, add `-i` to `docker run`. Leave off `-t`. This example applies your [map settings](#local-ranking-maps) to the default installation and restarts the web app.

```sh
docker run --rm -i -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" maps < map-profile.json
```

**File paths** such as `--archive` and `--key` must be accessible inside the container. Mount only the files needed for [recovery](recovery.md). Input files can be read-only. Exports of keys and backups need a writable destination.

## Install with one command

This command builds Crawl Foundry from source. You need Git, Node.js 24.15 or a later 24.x with Corepack, and Docker with Linux AMD64 containers and the Compose plugin. Start in a directory that does not already contain a `crawlfoundry` folder. The first start downloads dependencies and base images and takes several minutes.

```sh
git clone https://github.com/crawlfoundry/crawlfoundry.git &&
  cd crawlfoundry &&
  node deploy/start.mjs
```

The command checks Docker, builds the package, installs the services and opens `http://127.0.0.1:3100`. Enter the one-time code from the terminal within 15 minutes, then your name, email address and a password. You are then the operator, and the [setup](#set-up-your-installation) leads you through everything else. Keep the code private. Run `node dist/cf.mjs code` for a replacement.

- Port 3100 is taken: `node deploy/start.mjs --port 3200`. The port is fixed after installation.
- Another data directory: add `--home DIR` here and to every later command. The default is `.local/crawlfoundry` in the checkout, with the recovery key next to it in `.local/recovery`.
- Newer source: `git pull --ff-only`, then `node deploy/start.mjs --update`. Data and keys stay, see [Update from source](#update-from-source).
- `node deploy/start.mjs --check` checks Node.js, the local Docker context, the Linux engine and the Compose plugin without installing anything. A remote Docker context stops the installation before the first image download. `--build` alone builds the package without contacting Docker. `--no-browser` leaves the browser closed. `--offline` requires all base images to be present.

On Windows, `deploy/start.ps1` accepts `-CheckOnly`, `-Port`, `-Update`, `-Offline` and `-NoBrowser`. For `--home` or `--build`, use `node deploy/start.mjs` directly.

Next, [review website crawl settings](#crawl-public-websites) and [create a backup](#back-up-and-update).

## Set up your installation

The setup asks one question per page and shows on the right what your answer changes. Only the operator account is required. Every other page has **Later** or keeps the suggested choice.

1. **Account:** the one-time code, then your name, email address and password. Choose German or English under **Language**. Your account keeps the light or dark appearance you chose, or your system setting if you haven't chosen one.
2. **Platform:** what you use Crawl Foundry for, which modules everybody sees and who may create an account.
3. **Services:** what already runs, where SEO data, AI and email come from, and which other accounts you connect, such as Google, Bing or GitHub. Each opens its guided window right there. After a sign-in at the provider you are back on the same page. For a platform, one more page covers how your customers pay.
4. **Start:** links to your legal pages, which then appear below the sign-in, and your first website with its first audit.

If you enter a reserved address such as `studio.example`, setup saves the website and explains why a public audit cannot run. You can continue right away and [check exported files](getting-started.md#check-exported-html-files).

Under **Services**, [Crawl Foundry Connect](connect.md#connect) is preselected if your installation supports it. Choose **Connect** to use enabled services without setting up individual keys. Requests, texts and emails for these services then pass through Connect. Below it you can enter your own mail server or choose **My own access** to set up providers yourself. **Later** starts for free.

**Pause** leaves the setup at any page. The dashboard then shows **Continue setup** and opens the same page again. No other page waits for it. Later you find everything under **Settings → Operator → Overview**, one tile per topic, and a click changes just that page.

You can check the one-time code before sending your email address and password. Checking it leaves it valid until it expires or you create the account. You can also give your name and choose English or German. Without a choice the server uses the browser language if supported, then English. If your installation can identify individual visitor addresses, checking the code and creating the account share 30 attempts per visitor per hour. A shared address does not block setup.

Only the signed-in operator can save progress, skip steps, resume setup or change module defaults. Choosing team, agency or platform does not open sign-up, start sales or buy anything. Existing installations are marked complete.

New websites inherit your module selection. Applying it to all websites replaces earlier defaults. Hidden modules keep their data. Their schedules pause and no new purchases or agent runs start on affected websites. Public links stop opening reports while reports are hidden. Each organization keeps its own restrictions.

You can recheck crawling, search suggestions, background work and automatic backups during setup. You can continue while the first backup awaits verification. If backups are unavailable or switched off, check your [backup settings](#back-up-and-update). If a backup is overdue, check that the service is running. If it failed, follow the instructions in the backup notice.

Once connected, you can see which services are available. Depending on what is enabled, [Connect](connect.md) can provide writing assistance and answers from the Gemini app. Your own Gemini key is used directly. Connect can provide account email and notices. Connecting is free. You see the maximum price before each purchase.

Notices about agent runs and backups use the language saved in your operator account. If the account has no language preference, you receive both languages in one email.

## Start, stop and check

```sh
node dist/cf.mjs stop
node dist/cf.mjs start
node dist/cf.mjs status
```

The default services are Caddy, the application, PostgreSQL, the backup service, the worker, the mail worker, the fetch service, the market service and Valkey. Only the local application port is published. After a restart of Docker or the computer they start again unless you stopped them. `status` returns exit code 2 when something needs attention. That includes a new installation without a verified backup.

New standard online installations also start the isolated `suggestions` service with Google Web. You need no account. Keyword research sends the phrase, country and language to Google as you type or start a run. Updates, restores, offline installs, Cloud and Connect do not enable it automatically. If the service fails, the app still starts. Check `services.suggestions` with `status` and run `start` again. [Turn suggestions off or change the source](providers.md#keyword-suggestions).

In the app, **Settings → Operator → System** shows whether jobs, crawls and the page preview are running and what you can do if they are not. You can also switch search suggestions on and off there. Only the operator account can open the page. Jobs and crawls need a signal within the past 45 seconds. Setup and System also check whether the service for suggestions is connected. `status` lists the backup service under `services.backup`. An explicit opt-out shows as `disabled`.

### Interrupted first installation

Check that Docker is running and allow PostgreSQL time to start. Repeat `install` with the same package, directory and settings. The installer can recreate its own incomplete volume only before the first schema setup and only if PostgreSQL confirms that the `crawl` database is missing. A timeout never triggers replacement. If the check fails, keep the directory and volume. Check the PostgreSQL logs. For an empty first installation run `stop` for the old directory so that PostgreSQL no longer restarts, then choose a new directory. For existing data [restore a verified backup](recovery.md) into a new directory.

### When something does not connect

| Message or symptom                                                            | What to do                                                                                                                                                                                               |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker was not found                                                          | Install Docker Desktop, or Docker Engine with the Compose plugin, and open a new terminal.                                                                                                               |
| The Docker engine does not answer                                             | Open Docker Desktop. On Linux start the `docker` service and check that your account may use it.                                                                                                         |
| Port 3100 is already in use                                                   | Stop the other program or install with another port.                                                                                                                                                     |
| Docker has no free network ranges                                             | Remove unused Docker networks or give Docker another address pool.                                                                                                                                       |
| An image download fails                                                       | Check the internet connection and any proxy of Docker, then repeat the same command. It continues where it stopped.                                                                                      |
| The page does not open after installation                                     | Run `node dist/cf.mjs status` and correct the service it names. Repeat `start`.                                                                                                                          |
| A crawl reports that the website is not reachable                             | Open the website from the server. The service only connects to public addresses, so a site in your own network or behind a login cannot be crawled. [Upload its HTML files](getting-started.md) instead. |
| A connection test under **Settings → Operator → Providers** finds no provider | Allow outbound HTTPS on port 443 for the server. Installations from an earlier version enable outside access once, see [SEO data account](#optional-dataforseo-account).                                 |

An optional service that fails its startup check does not stop the app. The app starts without it. Correct the fault and repeat `start`.

### Use your own domain or proxy

To use your own domain, clone the repository, enter the `crawlfoundry` directory and run these commands in place of `node deploy/start.mjs`. Replace `seo.example.org` with your domain. Use a private parent directory and a new installation directory. The later examples on this page use the same `--home`.

```sh
node deploy/start.mjs --check &&
  node deploy/start.mjs --build &&
  node dist/cf.mjs install --home "$HOME/crawl/instance" --origin https://seo.example.org --mode caddy &&
  node dist/cf.mjs status --home "$HOME/crawl/instance"
```

With a public domain Caddy obtains the certificate. Ports 80 and 443 must reach this computer. With an existing HTTPS endpoint, select `--mode nginx`, use the public HTTPS origin and include the generated `nginx-location.conf` in the matching server. Test sessions, live updates and upload size after a proxy change.

### Remove an installation

This permanently deletes the services, the database and the installation directory. Create a backup first if you need the data. The recovery key stays because older backups need it.

```sh
node dist/cf.mjs remove --home "$HOME/crawl/instance" --confirm
```

With published images, run `remove --confirm` through the installer. The volume then only holds the recovery key.

## Crawl public websites

New online self-hosted installations allow public website crawls without a contact address. Members with write access can start **Site Audit → New crawl** for their workspace website. Updates and restarts keep your choice. Offline installs and restores start with crawls off. You can always check uploaded HTML.

Choose one command for the whole installation. Use `--disable` to turn crawls off, `--enable` to turn them on without a contact or `--contact` to turn them on with a public mailbox.

```sh
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --disable
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --enable
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --contact crawler@your-domain.example
```

With [published images](#install-published-images), replace `install` in the Docker command with `crawler --disable`, `crawler --enable` or `crawler --contact ADDRESS`. Keep your `--name` if you chose one.

If the fetch service cannot verify its isolation, installation still finishes and `diagnostics.crawl` stays `false`. Check the container restrictions, including seccomp, and restart the fetch service after fixing them. If you used `site`, [remove the preview](public-https.md#test-static-files-without-the-internet) with `site --disable` before running `crawler --enable`.

Visited websites see only the contact you specify. The service connects only to public addresses and follows robots.txt. See [network limits and host firewall](public-https.md#network-of-the-fetch-service).

## JavaScript rendering

The published Linux x64 package includes [JavaScript rendering](renderer.md). Once the other services are running, the installer checks for two free CPU cores and 1 GiB of free memory. A new download needs 4 GiB of free disk space, including the reserve for the base installation. Only then does the installer download the browser (about 500 MB) pinned by the signed package. Offline it uses only a cached copy. On ARM64 or with too little space, installation continues with HTML checks.

The browser runs without network access and needs a working sandbox. **System → Services** shows the result of the worker’s latest check, made about once a minute. Use `status` for a live check. The browser restarts with Docker. After three failed starts during setup, startup or an update, the installer stops it and saves the reason. Run `start` after correcting the cause, or retry with the next update.

Use `node dist/cf.mjs renderer --home DIR --disable` to keep it off across restarts and updates. Replace `--disable` with `--enable` to check the host again. With the published installer, replace `install` with `renderer --disable` or `renderer --enable`. Updates retain a manually selected image until a package supplies its own. Older versions left no record when switched off. Run `--disable` again after upgrading if you want to keep it off.

## Local ranking maps

Online installs default to [OpenFreeMap](https://openfreemap.org/quick_start/), with no account. Opening the map requests public tiles for the visible area. The tile service sees the IP address and area. Search terms, rankings and result URLs stay in the application. Offline installs and restores start with the background disabled. Markers, history, tables and CSV work without a map service. Changing services never orders a ranking measurement.

Run `node dist/cf.mjs maps --home DIR < map-profile.json` with one of the following profiles. This restarts the web service if running. Reload open tabs afterwards.

- `{"provider":"openfreemap"}` selects public map tiles.
- `{"provider":"off"}` disables external map requests.
- `{"provider":"google","browserKey":"BROWSER_KEY","maximumUsd":"PRICE"}` uses the [Maps Static API](https://developers.google.com/maps/documentation/maps-static/usage-and-billing). Enter the verified maximum USD cost per image as a quoted positive decimal. The app only displays this amount.

For Google, use a separate public [browser key restricted to your website and the Maps Static API](https://developers.google.com/maps/api-security-best-practices). Never supply a server key or URL signing secret. The user confirms each new image. Google receives the center, zoom, image dimensions, IP address and site origin, and the operator pays. Set quotas at the provider.

## Optional DataForSEO account

Enter your DataForSEO login and API password under **Settings → Operator → Providers**, then run the connection test. No command on the server is needed. The market service of a new installation starts working a few seconds after you save the account. Saving the account does not place an order. The app container can reach the internet for the connection test. The database, worker and browser cannot.

If the market service is not running, the app refuses price quotes before any purchase. Run `start` on the server and check `services.market` with `status`.

Installations from an earlier version and restored installations start without the market service. Enable it once:

```sh
printf '{"external":true}' | node dist/cf.mjs providers --home "$HOME/crawl/instance"
```

This replaces the whole selection of optional sources. Add every source you already use, see [Data providers](providers.md). A restored installation needs its account entered again. [Buying SEO data](market-supplier.md) covers permissions, tariffs and receipts.

## Email delivery

For [email via Connect](connect.md#email-via-connect), Resend receives the address and message, including any code, and retains email data for 30 days. Connect stores delivery data and a keyed address digest for 30 days. Blocked addresses stay on the list as digests until unblocked. Use the link in the email within 30 days to undo your own block.

An active Connect link can deliver registration, password and address codes and operator notices without credit. Connect receives the recipient address, language, message type, event ID and the code when needed. It returns a delivery status. Passwords and the browser ticket stay off Connect. If delivery fails, request another code. Without delivery, the operator can help you [recover your account](account.md).

Your own mail server takes precedence. [Customer reports](connect.md#customer-reports) can go through Connect after the recipient agrees. Only your own mail server sends notes and PDFs. [Connect](connect.md#invitations-and-website-transfers) can send invitations and website transfers once it verifies the installation’s public HTTPS address automatically. On a private network or local computer, copy and share the link yourself. Choose **Set up** under **Settings → Operator → Providers → Your own mail server**. The window checks every step at the mail server itself: server and port, the sign-in, the sender and finally a test email to you. It finds the encryption on its own, `STARTTLS` or `TLS`. If it always reports that the server does not answer, an installation from an earlier version may still lack [outside access](#optional-dataforseo-account). Passwords are encrypted and never returned to the browser. Later the same window is the overview. There you change single values or remove the server with **Remove**. **Test email** above the list checks it at any time. Connect can then resume account email.

To send through Resend, enter `smtp.resend.com`, port 465 or 587, the user name `resend`, an API key as password and a sender on a domain verified in Resend.

**Report a problem** sends a bug report or help request to the email address of the operator account. Until SMTP is configured it opens the report in the person's mail program. The report carries the description, the sender's name and email, organization, workspace, page path, version and the last three errors with code and reference. It never carries sessions, keys, cookies or inputs. Each person can send ten reports per hour.

## Let people sign up

New people need an invitation at first. Under **Settings → Operator → Sign-up** you can let everybody create an account.

- Keep sign-up closed, approve each request yourself or ask for an email code. Invitations to an organization work independently. Public sign-up also requires permission to create organizations.
- With [email delivery](#email-delivery) the six-digit code works for 15 minutes and three attempts. Without email delivery you approve requests until mail is available. Check the person's address yourself. If you choose manual approval it stays in effect even with mail. Closing and reopening sign-up keeps your last choice. If you previously allowed sign-up without choosing a method, adding your own mail server enables codes automatically. For Connect, choose sign-up by code explicitly. The list marks email addresses as unverified. Approval does not verify the address. Requests expire after seven days. If the list is still open, expired requests can no longer be approved or declined. A public sign-up code works only while sign-up by code is active.
- Codes, invitations and operator notices use the language saved on the account. A new recipient gets the language of the request.
- The form is protected by a small task that the browser solves on its own. No service of others is involved.
- After several attempts from one address, or for one account, sign-in and sign-up pause for a while.
- Links to terms, privacy policy and a legal notice are optional. Use HTTPS for each link.

If setup warns that everyone shares sign-in limits, your installation cannot tell visitor networks apart. The limit of three code requests per address and network then does not apply. The limit of ten per address in 24 hours still applies. Let the proxy set the header `X-Crawl-Address` to the address of the visitor and set `CF_PROXY_ADDRESS=1`. It must replace a header that the visitor sent. Installations set up with the supplied proxy files do this already.

## Google Search Console and Google Analytics

Google is optional in Cloud. Connecting search data requests read-only access to Search Console. You can connect Google Analytics separately under Visitors.

Under **Settings → Operator → Providers** choose **Set up** at Google. The window leads you in this order:

1. For search data, enable the **Search Console API**. Enable the two Analytics APIs only if you also want Google Analytics.
2. **App:** Enter Crawl Foundry as an app, open it for all Google accounts and publish it. In testing mode Google only admits listed test accounts, and every access ends after seven days.
3. In [Google Auth Platform](https://console.cloud.google.com/auth/clients), open your existing web client or create a web application. Add the exact address shown in Crawl Foundry to the authorized redirect URIs. On HTTPS it ends in `/api/v1/google/callback`. Copy the client ID and secret into the operator settings.
4. Sign in yourself and grant read access for the services you want. The trial leaves your websites unconnected.

Open **Settings → Connections → Google Search** for the website. Select the existing property whose domain or URL prefix matches the website. Check the property and date range after the first import. Repeat the selection for each additional website. Suggestions as you type use a separate service.

If sign-in fails, follow the advice shown when you return. If Google keeps you on its own page, the operator setup flags the missing return after one minute. Check the return address, client ID and test account list. A late return still counts while the sign-in is valid.

Enable the [Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com) for search data. Analytics needs both the [Admin API](https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com) and the [Data API](https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com). The sign-in can request read access for both services at once. If you grant only one, you can still select a property for that service. Renewing a shared sign-in with both permissions keeps the existing website links. Use the same Google account for this. An account that does not see the connected property is refused, and the existing access stays. Removing one account leaves the other working. Google ends all access of a person to this installation at once. Crawl Foundry therefore only asks Google to revoke access when no Google account is connected in the whole installation. Before that, you can remove the access in your Google account, which disconnects every account of that person here. [Provider settings](providers.md) explains when an existing file applies.

## Optional website analytics

If you [measure visitors with Connect](connect.md#measure-visitors-with-connect), skip this step. Visitors’ browsers reach the Connect measurement server directly. Your installation only needs outbound HTTPS and can stay on `localhost`. Local backups include reports already retrieved. Connect runs its Umami database separately.

For measurement on your own server, Umami runs as an additional container with its own database on the existing PostgreSQL server. Set up the owner account first and leave the installation running. Keep the Umami port private. Visitors only need to reach the HTTPS origin of the installation.

**With Docker.** Set `IMAGE` to the [verified image reference](#install-published-images) for your installation. This example uses the default volume `crawlfoundry`. If you named yours differently, change both commands. At `127.0.0.1` you can only test on the same computer. To count visits from other devices, use a publicly reachable HTTPS address for the installation.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" tracking --name crawlfoundry &&
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" status --name crawlfoundry
```

**With an installation directory.** Use the path to your installation.

```sh
node dist/cf.mjs tracking --home "$HOME/crawl/instance" &&
  node dist/cf.mjs status --home "$HOME/crawl/instance"
```

For offline use, load the pinned Linux amd64 image first and append `--offline`. The setup is complete when `tracking.state` is `enabled`, `tracking.authenticated` is `true` and `services.umami` is `healthy`. Select **Crawl Foundry Tracking** in the website’s visitor view. If Connect is preselected, open **Other options** first. Follow the [script and consent instructions](connect.md#set-up-the-script-and-consent) starting at **Copy script**. In this setup, your own installation is the measurement server.

Add `--disable` to the `tracking` command to stop collection on your own server. [Stop measurement through Connect separately](connect.md#pause-purchases-stop-measurement-or-start-over). Encrypted backups still include both local databases. Updates preserve the profile. The package describes all settings in `templates/tracking.md`.

After a [restore](recovery.md), measurement stays off. **Keep the source connected to retain your reports.** Starting with 0.0.3, you can confirm the original counter and replace its script. In Docker preview 0.0.2, leave the source paused to keep your history.

## Website changes through GitHub

One command lets people connect their websites to GitHub projects. Set up the GitHub app in the browser afterwards. [Connect GitHub](repository-read.md#set-up-github-on-your-installation) describes both steps, updates and backups.

```sh
node dist/cf.mjs github --home "$HOME/crawl/instance"
```

Other optional services have their own pages: [JavaScript rendering](renderer.md), [agents with your own model key](agent-key.md), [isolated repository checks](repository-read.md#start-and-stop-the-profile), [data providers](providers.md) and [payments](payments.md#for-operators).

## Back up and update

Docker starts automatic backups on installation and after an update. An explicit opt-out survives updates. The first run follows setup. Further runs start at 02:00 UTC. A missed run starts when the service returns. Each encrypted `.cfb` includes the database, web assets and, if configured, the internal analytics database. The service restores each archive in isolation before keeping seven daily and four older weekly copies in the separate `backups` volume. The time limit grows with the combined database size, from two to 19 hours. The service budgets 5 MiB per second because export, decryption, restore and verification each process the data. Failures leave earlier archives intact. The first retry follows after 15 minutes. The delay doubles after further failures up to six hours. After 36 hours without a verified backup, the worker sends one notice even if the backup service has stopped. The worker must be running. After a restart, the worker allows up to two hours for catch-up. The deadline runs from the first overdue check and survives further restarts. The backup service checks for requests every 20 seconds, even after a connection failure.

**Settings → Operator → System** shows when the last backup was made and checked, when the next one follows and how many are kept. **Back up now** starts one right away. If a backup fails, the reason and the next step are shown there. For a second location the page gives you the matching command.

**Docker preview 0.0.2.** The `providers` command stops the backup service. Wait for any running backup to finish before using it. An interruption may refer to a later run than your last verified copy. Keep that copy, compare the timestamps and use **Back up now** after the change if needed. Check that the new backup passes verification.

If the estimate exceeds 19 hours (about 334 GiB combined), the service alerts you before starting the export. Set up your own backups. Use `backup-export` to copy existing archives to another disk. Schedule `snapshot` for new backups or use [WAL archiving](wal.md).

The service checks for open orders before decrypting an archive and again in the export snapshot. It retries every 15 minutes and alerts you after six hours. Wait for receipts for sales still in progress. For unresolved Connect sales, run `check-recovery` on the original installation and [review the invoice](connect.md#open-sales). Both cases block backups. Paid crawls wait up to 24 hours after dispatch for a receipt. A stopped agent run awaiting a receipt can be backed up if no wallet funds are reserved. After recovery the run stays stopped and the budget stays reserved until you match the receipt with `reconcile-agent`.

If the latest archive is unreadable, the service keeps all earlier archives on this run. Check the key. The service removes interrupted exports before checking free space. A future date triggers one notice per file name. Check the clock and move the file to separate storage. The service leaves it untouched at both locations and never counts it as a daily backup, even when that date arrives. Local verification completes before the optional second copy. If the second destination is full or inaccessible, only the copy is retried. If the disk was absent at startup, reconnect it and run `start` again. Automatic backup errors do not prevent startup or updates. Updates still require their own verified backup and a valid key.

Backups help with mistakes, damaged data and failed updates. Losing the computer also loses its local backups. Use a second location on another device or copy archives there. Keep the recovery key separate. Removing the installation also removes the local archives. You can still back up the entire stopped installation separately.

Choose one command to export the current archives, set a second location for future backups, disable automatic backups or turn them back on with local storage only. Create the private destination on the Docker host first. User 1000 needs write access and the disk must support hard links. Export skips identical archives. A different file with the same name stops the export without being overwritten. Keep the second disk mounted.

```sh
node dist/cf.mjs backup-export --home "$HOME/crawl/instance" --directory /mnt/usb/export
node dist/cf.mjs backup-auto --home "$HOME/crawl/instance" --directory /mnt/usb/daily
node dist/cf.mjs backup-auto --home "$HOME/crawl/instance" --disable
node dist/cf.mjs backup-auto --home "$HOME/crawl/instance"
```

With published images, set `IMAGE` to the installer image and mount the destination directly. Use the same installation name as before. The two commands are alternatives.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v /mnt/usb/export:/copies "$IMAGE" backup-export --directory /copies
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v /mnt/usb/daily:/copies "$IMAGE" backup-auto --directory /copies
```

The service has a 768 MiB memory limit. Before decryption it estimates archive size B from the last backup. If missing or unreadable, B = total database size D + web assets. Building large indexes can require temporary files. Reserve R is the largest of 512 MiB, 10% of D and the estimated size of the largest index in the main database. On one disk allow 2 × B + D + R. On separate disks allow B for storage and B + D + R for verification. Add 64 MiB per disk. The second location needs the actual archive size plus 64 MiB. Verification compares each restored table’s row count with the export snapshot.

Persistent local development checks for PostgreSQL 18 `pg_dump` and `pg_restore`. If available, backups go in `backups` beside `postgres`, with the key in `recovery/developer.key`. Otherwise the status is unavailable.

### Additional manual backups

Protect the installation and the separate recovery key in the neighboring `recovery` directory. Keep another copy of the key away from the archives. A snapshot writes an encrypted archive and restores a temporary copy to verify it.

```sh
node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"
node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"
node dist/cf.mjs check-recovery --home "$HOME/crawl/instance"
```

- `backup` checks the source before export. Among manual commands, only `snapshot` and `verify-backup` also check the restored data.
- `check-recovery` reports `clear` when no open operation blocks a restore. `blocked` names the first reason and the next step. `unknown` indicates missing or inconsistent evidence. Both exit with 2. The command only reads.
- Replace an archive older than 24 hours, even if you verified it recently.
- The package includes systemd examples for daily backups in `templates/`. For signed installations set `CF_RELEASE_PUBLIC_KEY` and `CF_RELEASE_EVIDENCE` there. After an update of a signed package that changes the schema or the protocol, point the timer to the installed version. In a source folder `dist/cf.mjs` stays the right path, also after updates and with several installations.

### Update published images

Before pausing work, the installer checks the space available for the backup, a trial restore and the database changes. If space is short, it shows the required and available amounts in MiB. Free up space and repeat the same command. Keep your backups.

On large installations, the trial restore and the update can each take more than seven minutes. Leave the installer open. If you lose the connection, run the same command with the same package and name. If work is still in progress, wait before trying again. Keep the original installation paused until the installer restarts it. Search and reports may be slower while the final checks and preparations run. Wait for the completion message before starting another update.

The 0.0.6 installer cannot update 0.0.5. For either version, use a newer installer that lists your version. Verify its download against `SHA256SUMS` and check its provenance with `gh attestation verify linux.sh --repo crawlfoundry/crawlfoundry --signer-workflow crawlfoundry/crawlfoundry/.github/workflows/images.yml`. Substitute the EXE or ZIP name before opening it. Stop if a check fails.

On Windows select the running installation and **Check for update**. On Linux and macOS enter the exact installation name from the list. An empty line selects a new installation. Confirm the backup and restart only for the intended name. Keep the file name under `updates/`. If interrupted, repeat with the same installer and name. If the selection is missing, use the command below.

Finish setup, start the installation and settle open orders and reservations. Keep the original installer and a separate copy of the recovery key. Allow time for a restart. Choose a newer version that lists your installation as supported. You can skip intermediate versions. [Check the installer](#check-the-installer) with the **new** image reference, including its full `@sha256:…` digest. Use that same reference for `IMAGE`.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" update --name crawlfoundry --lang en
```

Replace `crawlfoundry` with your existing name if different. Keep the installation running. Before changing the database the installer saves an encrypted backup in the volume’s `updates` folder and restores it in isolation. Keep the printed file name for [recovery](recovery.md#return-to-the-previous-version). Keep a copy on another device.

Allow space for the backup, its decrypted contents and the test restore. The installer checks the size of your data and the finished backup. Completed backups in `updates` stay there even after a failed attempt. Once you have verified a separate copy and no longer need to go back, you can remove older backups from that folder. Always keep the backup for an unfinished update.

The installer names missing services. The update can continue without suggestions (`suggestions`), GitHub (`github`) or page rendering (`renderer`). The same applies to SEO data purchases (`market`) unless you run Cloud or sell through Connect. After the update you can still use `start`, `providers` and `backup`. Run `start` to retry the services.

Exit code 0 means the update finished or you already have this version. If the current installation is stopped, replace `update` with `start` in the command above, keep the same name and omit the language option. Then repeat the check. Check `status` with the new installer and reload open tabs.

For code 1, check the error. If a required service is missing, start it with the previous installer and retry the update. For code 2 or after an interruption, repeat the same command with the same image and name. The installer reuses the recorded backup. Never run the old app on the updated database.

If the installer returns to the previous version after an interruption, it restarts the backup service if it was running before the update. Check that backups are running with `status`.

### Update from source

If you used `git clone`, run these commands in the `crawlfoundry` directory. If Git would have to merge divergent histories, the update stops before the build. With another data directory, add `--home DIR`.

```sh
git pull --ff-only &&
  node deploy/start.mjs --update
```

The second command builds the new package beside the current one. Then it writes a backup, restores it on trial and tests the database changes on that copy. Only afterwards does it change your installation. Crawl Foundry pauses for a few minutes. Data, settings and keys stay.

- If the trial fails, the installed version keeps running with unchanged data.
- If the update stops later, fix the reported cause and repeat the same command. It continues with the same package and the same backup.
- The backup lies in the folder `backups` beside the installation. The command prints its path and the package that belongs to it. With both you can [return to the previous version](recovery.md#return-to-the-previous-version).
- Several installations can share one checkout. `dist` holds a copy of the package you built, started or updated last. A command through `dist/cf.mjs` finds the package of the installation you name with `--home` and continues there.
- The newer source must contain the installed commit. An older source or a separate branch is refused. Without Git an update only works if the newer source brings a higher version or new database steps.
- The package is valid only for this installation in exactly this state. Other installations refuse it.
- The update stops if you changed a service file yourself, and names the file. It also stops when the newer source brings another PostgreSQL image, or another Umami image while visitor tracking is on. Nothing changes then, and the installed version keeps running.
- `node deploy/start.mjs` without `--update` always starts the installed version, also after `git pull`.

Old packages, Docker images and backups stay until you delete them. A package takes about 25 MB in `.build/packages`. Its folder has the name that `source.json` in the directory of the installation lists as `build`. Delete only packages that no installation and no backup you keep needs. The following command removes old images. Docker keeps every image that a running or stopped installation uses, and a restore builds a missing one again from its package. Do not run it while an update is unfinished.

```sh
docker image prune --all --filter "label=org.crawlfoundry.source"
```

Installations older than this command have no record of their commit and their original files. The first update adds it. Until then the following applies.

- The update needs new database steps, a higher version or unchanged programs. Otherwise nothing shows that the source is newer, and the installed version keeps running.
- It takes the original service files from the package you installed with. If that package is missing, check out the commit you installed from, run `corepack pnpm install --frozen-lockfile`, `corepack pnpm build` and `corepack pnpm package`, return to the new commit and repeat the update.
- As long as `dist` holds such an old package, its commands do not find the package of another installation. Update this installation first if several share the folder.

### Install a signed package

The first stable package with an independently verified signing key is pending. A first installation needs a new, separate directory. Use the update command below only with an explicitly supported predecessor. It cannot convert the Docker preview or a source installation to the first signed package.

Before an update, choose an unused archive path outside the installation and keep the prior package. Start the update with the new controller.

Every update replaces the original service files for the base installation, public crawls, JavaScript rendering and isolated agents where enabled. If you edited one of these files, review your changes before updating. The update stops to protect local edits.

```sh
node dist/cf.mjs update --home "$HOME/crawl/instance" --archive "$NEW_ARCHIVE"
```

For signed releases use the [update channel](update-policy.md). It checks an offer before installing it and never updates without your consent. To restore a backup, move to another server or recover after a loss, follow [Restore a backup](recovery.md). A continuous log for recovery between two backups is described in [Recover to a named database point](wal.md).
