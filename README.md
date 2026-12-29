# Crawl Foundry

[Website](https://crawlfoundry.com) · [Documentation](https://docs.crawlfoundry.com/getting-started/quickstart) · [Dokumentation auf Deutsch](https://docs.crawlfoundry.com/de/getting-started/quickstart)

Crawl Foundry is open source SEO software for agencies and website owners. Run it on your own server and keep each client's websites in a separate workspace. A crawl shows what is wrong on each page. Turn a finding into a task, fix the page and check it again. The web app, REST API and MCP tools work with the same data.

[Getting started](docs/public/getting-started.md) · [Erste Schritte](docs/public/de/getting-started.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Self-host with Docker

**Preview 0.0.2** runs on Docker with Linux containers on AMD64 or ARM64. You can try it without a GitHub account, a hosted service or an API key. Start with a test site. The [AGPL-3.0-only](LICENSE) software is free. Hosting, external SEO data and AI services can cost money. A direct upgrade from this preview to the first stable release has not been verified. Keep the original image and volume if you need your test data.

**Keep real payments off during the preview.** Version 0.0.2 can repeat a partial Polar refund after a lost response, even without another approval. If you have enabled payments, [check every pending refund](docs/public/payments.md) against Polar now. The source on this branch includes the correction for 0.0.3. The Docker command below still installs 0.0.2.

The installer controls the local Docker engine through its socket. [Check the image signature](docs/public/installation.md#install-published-images) before running this command in a terminal connected to that engine.

```sh
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock ghcr.io/crawlfoundry/crawlfoundry@sha256:4915dc2fc2103230a2b7d3417bce97cbafbe5e09480001da47aafbca6d981bba install
```

Open [the local app](http://127.0.0.1:3100) on the same computer. Use the one-time code from the terminal within 15 minutes to create your operator account. Keep the code private.

- [Install, restart and back up](docs/public/installation.md) · [Auf Deutsch](docs/public/de/installation.md)
- [Run a first crawl](docs/public/getting-started.md#run-the-first-crawl) · [Den ersten Crawl starten](docs/public/de/getting-started.md#den-ersten-crawl-starten)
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
