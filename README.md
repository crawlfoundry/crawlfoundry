# Crawl Foundry

[Website](https://crawlfoundry.com) · [Documentation](https://docs.crawlfoundry.com/getting-started/quickstart) · [Dokumentation auf Deutsch](https://docs.crawlfoundry.com/de/getting-started/quickstart)

Crawl Foundry is open source SEO software for agencies and website owners. Run it on your own server and keep each client's websites in a separate workspace. A crawl shows what is wrong on each page. Turn a finding into a task, fix the page and check it again. The web app, REST API and MCP tools work with the same data.

[Getting started](docs/public/getting-started.md) · [Erste Schritte](docs/public/de/getting-started.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Self-host with Docker

**Preview 0.0.6** runs on your computer. No Cloud account or API key required. [Download for Windows](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/CrawlFoundry-Setup.exe) · [Download for macOS](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/CrawlFoundry-macOS.zip) · [Download for Linux](https://github.com/crawlfoundry/crawlfoundry/releases/download/v0.0.6-preview.1/linux.sh) · [All files on GitHub](https://github.com/crawlfoundry/crawlfoundry/releases/tag/v0.0.6-preview.1)

- **Windows** — Download and open `CrawlFoundry-Setup.exe`. It checks Docker Desktop and offers to install any missing prerequisites.
- **macOS** — Unzip `CrawlFoundry-macOS.zip` and open `CrawlFoundry.command`. Follow the prompts in Terminal.
- **Linux** — Download `linux.sh`. Open a terminal in your download folder and run `bash linux.sh`. On supported Ubuntu and Debian versions you can choose to install Docker during setup.

Already running 0.0.5 or 0.0.6? Keep your current installer and recovery key. Use a newer release that explicitly supports [updating published images](docs/public/installation.md#update-published-images). The 0.0.6 installer cannot upgrade 0.0.5.

Wait for the local address and one-time code. If storage or port 3100 is in use, setup can offer a separate installation. Open the address shown (normally [Crawl Foundry](http://127.0.0.1:3100)) on the same computer and enter the code within 15 minutes. Keep it private. Create your operator account and add a test site. [Connect](docs/public/connect.md#connect) is optional.

Docker keeps the data on this computer in volumes, separate from your downloads. Keep those volumes and the original image. A direct upgrade to the first stable release has not been verified. The [AGPL-3.0-only](LICENSE) software is free. Hosting, external SEO data and AI services can cost money.

**Keep real payments off during the preview.** If upgrading an installation that used payments, [check pending refunds](docs/public/payments.md) first.

<details>
<summary>Manual Docker installation with Linux containers (AMD64 or ARM64)</summary>

The installer controls the local Docker engine through its socket. [Check the image signature](docs/public/installation.md#install-published-images) before running this command in a terminal connected to that engine.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd install
```

</details>

- [Install, restart and back up](docs/public/installation.md) · [Auf Deutsch](docs/public/de/installation.md)
- [Run a first crawl](docs/public/getting-started.md#run-the-first-crawl) · [Den ersten Crawl starten](docs/public/de/getting-started.md#den-ersten-crawl-starten)
- [Search and website chat](docs/public/chat.md) · [Suche und Website-Chat](docs/public/de/chat.md)
- [Build from source](docs/public/installation.md#install-with-one-command) on Linux AMD64 with Git, Docker and Node.js 24.15 or a later 24.x with Corepack. This path keeps its own installation directory.

## Develop

Use the Node version from `.node-version` with Corepack on x64 Windows or Linux and run as an ordinary user.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev:local
```

Open [the local app](http://127.0.0.1:3101). The terminal shows the private path to the one-time setup code. Data stays in `CrawlFoundry/developer` under the local application data directory. [Contributing](CONTRIBUTING.md) describes updates, checks and the optional local services.

## Try the demo

```sh
corepack pnpm dev
```

Open [the demo](http://127.0.0.1:3100), choose **Open demo** and select **garten.example**. Every start creates a temporary database with fictional data. Ctrl+C removes it. Anyone with access to this computer can choose a sample profile.

To try a purchase with fictional balances, prices and receipts, run `corepack pnpm build` first. Then run `corepack pnpm demo` with one or more of these options and open the address shown in the terminal. The simulation chooses an available port.

| Option                | Simulates                                |
| --------------------- | ---------------------------------------- |
| `--simulate-keywords` | Keyword metrics and ranking measurements |
| `--simulate-market`   | Domain and backlink snapshots            |
| `--simulate-payments` | Top-ups and refunds through Polar        |

## Where to find what

| Folder                     | Content                                                    |
| -------------------------- | ---------------------------------------------------------- |
| [docs/public](docs/public) | Guides for people who use or operate Crawl Foundry         |
| [docs](docs)               | Rules and interfaces for contributors                      |
| [docs/adr](docs/adr)       | Architecture decisions                                     |
| `apps`                     | Web app, server, worker, renderer and the agent client     |
| `packages`                 | Contracts, rules, database, interface parts, SEO knowledge |
| `deploy`                   | Installer, updates, backups and service templates          |

The application uses the [GNU Affero General Public License, version 3](LICENSE). The name and logo are covered by [the trademark policy](TRADEMARKS.md).
