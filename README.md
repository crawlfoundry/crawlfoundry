# Crawl Foundry

[Website](https://crawlfoundry.com) · [Documentation](https://docs.crawlfoundry.com/getting-started/quickstart) · [Dokumentation auf Deutsch](https://docs.crawlfoundry.com/de/getting-started/quickstart)

Crawl Foundry is a self-hostable SEO platform for agencies and people who work on websites with AI agents. It crawls websites, keeps each finding with its evidence, turns it into a work package and checks after the correction whether it worked. Rankings, keywords, backlinks, analytics and reports use the same data. Everything is available in the web app, over REST and over MCP.

[Get started](docs/public/getting-started.md) · [Deutsch](docs/public/de/getting-started.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Self-host with Docker

With Docker and Node.js 24.15 or a newer 24 release, one command builds, installs and opens Crawl Foundry on [port 3100](http://127.0.0.1:3100).

```sh
git clone https://github.com/crawlfoundry/crawlfoundry.git
cd crawlfoundry
node deploy/start.mjs
```

Enter the one-time code from the terminal and create the owner account. The [installation guide](docs/public/installation.md) covers another port, your own domain, backups, updates and removal. PostgreSQL is the only database. Optional services such as analytics, JavaScript rendering and purchased SEO data start off.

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

To try purchases without a real account, start `corepack pnpm demo` with one or more of these options. All balances, prices and receipts are fictional.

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
