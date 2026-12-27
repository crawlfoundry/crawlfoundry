# Install and operate Crawl Foundry

This page is for the person who runs the server. It covers installation, optional services, backups and updates. For the first steps in the app see [Getting started](getting-started.md).

## Install with one command

You need Node.js 24.15 or a newer 24 release and Docker with Linux containers on x64. That is Docker Desktop, or Docker Engine with the Compose plugin and an account that may use it. The first start downloads packages and base images and builds the services, which takes several minutes.

```sh
git clone https://github.com/crawlfoundry/crawlfoundry.git
cd crawlfoundry
node deploy/start.mjs
```

The command checks Docker, builds the package, installs the services and opens `http://127.0.0.1:3100`. Enter the one-time code from the terminal within 15 minutes with your email address and a password. You are then the operator, and the next page adds your first website. Keep the code private. Run `node dist/cf.mjs code` for a replacement.

- Port 3100 is taken: `node deploy/start.mjs --port 3200`. The port is fixed after installation.
- Another data directory: add `--home DIR` here and to every later command. The default is `.local/crawlfoundry` in the checkout, with the recovery key next to it in `.local/recovery`.
- `node deploy/start.mjs --check` only tests Node.js and Docker. `--no-browser` leaves the browser closed. `--offline` requires all base images to be present.

On Windows, `deploy/start.ps1` runs the same steps. If Docker Desktop is installed but closed, both variants open it.

Next, [let members crawl public websites](#crawl-public-websites) and [create a backup](#back-up-and-update).

## Install published images

This path needs only Docker, on x64 or ARM. It becomes available with the first published release. Replace `VERSION` with that release.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/crawlfoundry/crawlfoundry:VERSION install
```

The installer downloads the images, starts the services and prints the address and the one-time code. Data, settings and keys live in the Docker volume `crawlfoundry`. Access to the Docker socket gives the installer full control over Docker, so check the signature named in the release first.

- Other commands use the same prefix, for example `status`, `stop`, `start` or `code`.
- Buy SEO data from your balance at Crawl Foundry: add `--connect CODE` to `install`. [Connect](connect.md#connect-while-installing) explains where the code comes from.
- Another address: add `--origin http://127.0.0.1:3200` to `install`. A second installation needs its own `--name NAME` in every command.
- Copy the recovery key out of the volume before you store data. Mount a private directory with `-v "$HOME/crawl-backups:/backups"` before the image name and run `recovery-key --directory /backups`. Backups work the same way with `backup --archive /backups/DATE.cfb`. The installer refuses a path that is not mounted, because its container is deleted after every command.
- Umami, JavaScript rendering and a build from source currently need x64.

## Start, stop and check

```sh
node dist/cf.mjs stop
node dist/cf.mjs start
node dist/cf.mjs status
```

The default services are Caddy, the application, PostgreSQL, the worker, the mail worker, the fetch service, the market service and Valkey. Only the local application port is published. After a restart of Docker or the computer they start again unless you stopped them. `status` returns exit code 2 when something needs attention. That includes a new installation without a verified backup.

In the app, **Settings → Operator → System** shows the same state. Only the operator account can open it. A service counts as ready when it reported within the past 45 seconds.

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

For a server with its own domain run the steps separately. Use a private parent directory and a new installation directory. The later examples on this page use the same `--home`.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm package
node dist/cf.mjs install --home "$HOME/crawl/instance" --origin https://seo.example.org --mode caddy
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

The fetch service starts without network access. Checks of uploaded HTML work right away. Enable crawls of public websites once for the whole installation.

```sh
node dist/cf.mjs crawler --home "$HOME/crawl/instance" --contact crawler@your-domain.example
```

Every member with write access can then start **Site Audit → New crawl** for the website of their workspace. Visited sites see the contact address in the user agent. The service only connects to public addresses and follows robots.txt. [Network of the fetch service](public-https.md#network-of-the-fetch-service) describes the limits and the additional host firewall. Turn it off with `--disable`. A restored installation starts without it.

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

Email delivery stays off until the operator account configures an SMTP server under **Settings → Operator → Providers**. Enter a public SMTP host, port, `STARTTLS` or `TLS`, optional credentials and a sender address, save, and use **Send test email**. Passwords are encrypted and never returned to the browser. **Remove SMTP settings** disables email delivery again.

To send through Resend, enter `smtp.resend.com`, port 465 with `TLS` or 587 with `STARTTLS`, the user name `resend`, an API key as password and a sender on a domain verified in Resend.

**Report a problem** in the top bar sends a bug report or help request to the email address of the operator account. Until SMTP is configured it opens the report in the person's mail program. The report carries the description, the sender's name and email, organization, workspace, page path, version and the last three errors with code and reference. It never carries sessions, keys, cookies or inputs. Each person can send ten reports per hour.

## Let people sign up

New people need an invitation at first. Under **Settings → Operator → Sign-up** you can let everybody create an account.

- With a [mail server](#email-delivery) a new person confirms the address with a code of six digits. It works for 15 minutes and five attempts.
- Without a mail server you approve every account. Nobody has proven the address then, so ask the person first.
- The form is protected by a small task that the browser solves on its own. No service of others is involved.
- After several attempts from one address, or for one account, sign-in and sign-up pause for a while.
- Under **Legal pages** you enter the links to your terms and your privacy policy. Without them the form shows no such note.

Behind a proxy of your own, every visitor seems to come from the same address. Let the proxy set the header `X-Crawl-Address` to the address of the visitor and set `CF_PROXY_ADDRESS=1`. It must replace a header that the visitor sent. Installations set up with the supplied proxy files do this already.

## Google Search Console and Google Analytics

Create an OAuth web client in the Google Cloud console with the redirect address `https://YOUR-ORIGIN/api/v1/google/callback`. Store `clientId`, `clientSecret` and `testing` in the private provider file as described under [Data providers](providers.md). Members then sign in with Google in the app and choose their property. The app asks for read access only.

## Optional website analytics

Umami runs as one additional container with its own database on the existing PostgreSQL server. Set up the owner account first and leave the installation running. Keep the Umami port private. Visitors only need to reach the HTTPS origin of the installation.

```sh
node dist/cf.mjs tracking --home "$HOME/crawl/instance"
node dist/cf.mjs status --home "$HOME/crawl/instance"
```

For offline use, load the pinned Linux amd64 image first and append `--offline`. The setup is complete when `tracking.state` is `enabled`, `tracking.authenticated` is `true` and `services.umami` is `healthy`. In the website's visitor view select **Crawl Foundry Tracking**, install the generated snippet with consent handling and verify a page view after consent.

Add `--disable` to stop collection. Encrypted backups still include both databases. Updates preserve the profile. After a restore, enable it again, reconnect each website and replace its snippet. The package describes all settings in `templates/tracking.md`.

## Website changes through GitHub

One command lets people connect their websites to GitHub projects. Set up the GitHub app in the browser afterwards. [Connect GitHub](repository-read.md#set-up-github-on-your-installation) describes both steps, updates and backups.

```sh
node dist/cf.mjs github --home "$HOME/crawl/instance"
```

Other optional services have their own pages: [JavaScript rendering](renderer.md), [agents with your own model key](agent-key.md), [isolated repository checks](repository-read.md#start-and-stop-the-profile), [data providers](providers.md) and [payments](payments.md#for-operators).

## Back up and update

Protect the installation and the separate recovery key in the neighboring `recovery` directory. Keep another copy of the key away from the archives. A snapshot writes an encrypted archive and restores a temporary copy to verify it.

```sh
node dist/cf.mjs snapshot --home "$HOME/crawl/instance" --directory "$HOME/crawl/archives"
node dist/cf.mjs verify-backup --home "$HOME/crawl/instance" --archive "$ARCHIVE"
node dist/cf.mjs check-recovery --home "$HOME/crawl/instance"
```

- `backup` checks the source before export. Only `snapshot` and `verify-backup` also check the restored data.
- `check-recovery` reports `clear` when no open operation blocks a restore. `blocked` names the first reason and the next step. `unknown` indicates missing or inconsistent evidence. Both exit with 2. The command only reads.
- Replace an archive older than 24 hours, even if you verified it recently.
- The package includes systemd examples for daily backups in `templates/`. For signed installations set `CF_RELEASE_PUBLIC_KEY` and `CF_RELEASE_EVIDENCE` there. After an update that changes the schema or the protocol, point the timer to the installed version.

Before an update, choose an unused archive path outside the installation and keep the prior package. Start the update with the new controller.

```sh
node dist/cf.mjs update --home "$HOME/crawl/instance" --archive "$NEW_ARCHIVE"
```

For signed releases use the [update channel](update-policy.md). It checks an offer before installing it and never updates without your consent. To restore a backup, move to another server or recover after a loss, follow [Restore a backup](recovery.md). A continuous log for recovery between two backups is described in [Recover to a named database point](wal.md).
