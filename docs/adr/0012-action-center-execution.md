# Action Center execution · Ausführung im Action Center

Status: Proposed

## English

### Context

The Action Center holds one work package per goal with evidence, a copyable change instruction, assignment, approval and a recheck ([evidence contract](../../packages/contracts/src/evidence.ts), `WorkPackage` and `ManageWork`). Nothing writes to a customer system today. The MCP endpoint is read-only: every grant is `audit:read` with a zero cost cap (`packages/database/src/schema.ts`, `access_grant`, check `read_only`) and every tool carries `readOnlyHint: true` (`apps/server/src/reader-tools.ts`). The only sandbox is the Chromium renderer, which runs without a network behind a Unix socket ([rendering](0006-rendering.md), `deploy/templates/renderer.yaml`). The worker has no egress network (`deploy/templates/compose.yaml`, service `worker`).

The relaunch plan kept repository access, merges and foreign code out of the first agent flow and described a later path: isolated Docker jobs for self-hosting, a MicroVM on separate cloud hosts, gVisor or Firecracker with E2B as candidates, no secret in the sandbox, a model gateway, a Git proxy with short-lived rights on one repository, two network phases, the browser outside, templates with a dependency cache and deletion after the run (relaunch plan §8.8). On 19 December 2026 the product owner decided:

1. One GitHub repository per workspace through a GitHub App with access to selected repositories. Setup is as direct as importing a project on Vercel: choose the repository, the platform detects framework, build, deployment target, content folders, sitemap and domain and compares them with the workspace domain. Crawl Foundry opens draft pull requests and may merge them after approval.
2. Deployment services such as Vercel, Netlify and Railway are read-only. Crawl Foundry reads the preview address and status of a pull request and crawls the preview before a merge. It never deploys. Production changes go live through the merge.
3. The sandbox is built now, operated by us, without a sandbox vendor, directly on the Firecracker MicroVMs named in §8.8, with no Kata or E2B layer and no trial of alternatives. Agents work on the customer repository inside it. In parallel the user's own agent (Claude Code, Codex) works locally through MCP. Both paths share one flow: claim the package, submit a proposal or diff, approval, pull request, merge, recheck.
4. A new website starts only from a template link in the style of the Vercel deploy button. The customer copies the template into their own GitHub account. From then on it is an existing website.

Self-hosting and Cloud run the same code. Self-hosters register their own GitHub App through the manifest flow.

### Decision

**1. One execution flow, three kinds of worker.** A package step is executed by a person, by the user's own agent through MCP or by a platform agent in our sandbox. Every path ends in the same `change_proposal`: an instruction, a patch against a base commit or an existing pull request. Only the platform turns an approved proposal into an external effect. The execution adapter follows the target module contract of §8.8 (`readVersion`, `applyApproved`, `inspectResult`) with GitHub as the first and only target module. Deployment services are not target modules. They are read sources for the preview check.

**2. GitHub App, one repository per workspace.** A `repository_connection` binds one workspace to one repository, one installation, an optional root folder for monorepos and an access level `read`, `pull_request` or `merge`. The installation belongs to the GitHub account and to one Crawl Foundry organization. The binding belongs to the workspace, never to a person, so a departing member does not break it and cannot keep it. The app requests `metadata:read`, `contents:write`, `pull_requests:write`, `checks:read`, `statuses:read` and `deployments:read`. It never requests `workflows`, `administration` or `secrets`, so GitHub itself rejects changes to `.github/workflows`. GitHub grants all app permissions at installation. Crawl Foundry narrows every token to the level the workspace chose.

**3. Detection is a pure function over a read-only snapshot.** One tree read plus a bounded set of files (manifests, lockfiles, framework configs, `vercel.json`, `netlify.toml`, `railway.json`/`railway.toml`, `CNAME`, sitemap configs) and the repository's GitHub deployments produce a detection card. Each line names its value, the file that proves it and a confidence. The detected production domain is compared with the workspace domain. A sample of up to 20 URLs from the last audit is mapped to route files to show a hit rate. A mismatch is shown, never silently corrected.

**4. Sandbox: Firecracker directly, one driver for Cloud and self-host.** The MicroVM system named in plan §8.8 is used as it is, without an orchestration layer in between. Our `sandboxd` drives Firecracker through its API socket. One MicroVM exists per run and is deleted afterwards. No sandbox runs permanently.

| | Self-host (one Linux host with Docker) | Cloud |
|---|---|---|
| Driver | `firecracker` | `firecracker` |
| Host requirement | Linux amd64 with `/dev/kvm` | Dedicated bare-metal hosts with `/dev/kvm` (Hetzner AX), separate from the database host |
| Fallback | `gvisor` (Docker runtime `runsc`) only on machines without `/dev/kvm`, for example cloud VMs without nested virtualization | None. Refused. |

Firecracker itself runs in an unprivileged container that receives only `/dev/kvm`: no network, non-root user in the `kvm` group, `cap_drop: ALL`, `no-new-privileges`, a memory cap above the guest size. This shape was measured on 19 December 2026 on the current EX44 (Ubuntu 24.04, kernel 6.8, VT-x): Firecracker v1.19.0 release binary, CI guest kernel 6.1.155, Ubuntu 24.04 root filesystem converted from squashfs to ext4, 2 vCPU and 1 GiB. Start to systemd login prompt took 873, 874 and 914 ms. Nothing was left behind and the host load did not change. No change to Docker or the host was needed. The Firecracker `jailer` (chroot, namespaces, cgroups, seccomp per VM) is evaluated as an additional layer inside that container before release.

The worker never talks to Docker or Firecracker. `sandboxd` is the only component with that power. It has no network, accepts a narrow typed API over a Unix socket (self-host) or mutual TLS over a private link (Cloud), builds every VM configuration itself from a fixed policy and never passes caller-supplied flags. Startup refuses the `gvisor` fallback when the installation policy is Cloud and refuses it on any host that offers `/dev/kvm`, in the same way the crawler verifies its network isolation before it fetches (`apps/worker/src/gateway/network.ts`, `verifySiteIsolation`).

Why not the alternatives:

| Option | Reason |
|---|---|
| Kata Containers (with Firecracker or Cloud Hypervisor) | An extra layer over containerd with its own snapshotter requirements. Firecracker alone already gives the hardware boundary and the measured start time. |
| E2B infrastructure | A heavy orchestration stack (Terraform, Nomad, Consul) built for large clouds. Firecracker directly is enough for our scale. |
| gVisor as the default | Weaker than a hardware boundary for foreign multi-tenant code. Kept only as the self-host fallback without KVM. |
| Hardened Docker with `runc` | Shared host kernel. Not used for foreign code. |
| Sysbox | No added kernel boundary. |

**5. Sandbox lifecycle.**

1. *Template.* Versioned OCI images per stack (`node`, `static` with Hugo and Jekyll, `python`), pinned by digest in `deploy/templates/images.json`, with Git, the package managers and search tools preinstalled. No credentials, no SSH keys. A build step converts each image into a read-only ext4 root filesystem with a small in-guest agent and pins the guest kernel next to it. Each run gets a copy-on-write layer over that base and a separate writable disk for the workspace.
2. *Snapshot in.* The forge service fetches the base commit with an installation token and serves it through the Git proxy. The sandbox clones from the proxy. It never sees GitHub.
3. *Setup phase with network.* The VM's only network device is a tap interface whose host firewall admits only the broker. Only the broker's HTTP proxy answers. It allows `GET` and `HEAD` to the configured package registries. A dependency cache keyed by workspace, connection, lockfile hash and template digest is attached read-only as a second drive. After a cache miss the cache is captured at the end of the setup phase, before any agent step, and never shared across workspaces.
4. *Agent phase with narrow network.* The registry proxy closes. The sandbox reaches only three broker routes: the model gateway, the Git proxy and the tool route. The browser and the crawler stay outside and are offered as tools.
5. *Collect.* The agent commits to `refs/heads/cf/<run>`. The Git proxy accepts that ref only and stores the push in a quarantine repository owned by the forge service. Nothing reaches GitHub at this point.
6. *Delete.* On completion, failure, cancellation or timeout `sandboxd` stops the VM and deletes its Firecracker container, tap device and disks. A sweeper deletes every sandbox past its deadline and reconciles host state against the database after a restart.

Default limits per run: 2 vCPU, 4 GiB memory, 512 processes, 10 GiB disk, 10 minutes setup, 30 minutes agent phase, 45 minutes in total and 15 minutes without progress. They are startup values and are measured before the Cloud price is set. Acceptance requires a VM ready for commands in under 2 seconds from the start request.

**6. The agent loop runs outside the sandbox.** The platform agent loop runs in a dedicated `agent` worker task. It calls models through the existing provider layer (`app.provider_setting` with sealed keys, `providerHub` in `packages/core/src/provider-settings.ts`, operator spend reserved by `app.reserve_provider_usage`). It uses the sandbox only as an execution target: run a command, read and write files, apply a patch, commit. The same model gateway also serves model calls from inside the sandbox for third-party agents such as Claude Code, with a per-run capability token instead of a key. Each call reserves against the run budget before it is sent.

**7. External agents use the same proposal path.** A new grant extension `work_proposer`, modelled on `market_reader` (`packages/database/src/schema.ts`), adds write tools to an existing workspace grant after explicit consent: read the agenda and repository context, claim a package, submit an instruction, patch or pull request, report progress, release. There is no tool to approve, open a pull request or merge (§8.4).

**8. Merge is a platform effect.** The platform opens a draft pull request after a proposal approval and merges after a merge approval. Production deploys happen through the customer's own pipeline. After the merge the platform waits for the production deployment status when available, then rechecks the live site. Only that recheck can mark the package fixed.

**9. A new website starts from a template link.** The Action Center lists a few maintained templates as links to the Vercel deploy button and to GitHub's "Use this template". The customer creates the repository. Crawl Foundry never creates repositories and never writes initial content.

### Rejected alternatives

- **A sandbox vendor (E2B Cloud, Modal, Daytona, Vercel Sandbox).** Rejected by the product owner and by §8.8. Customer code and repository tokens would leave our control.
- **Kata Containers or the E2B infrastructure around Firecracker.** Kata adds a layer over containerd, E2B a heavy orchestration stack. Firecracker directly is enough and starts in under a second on our hardware.
- **The repository token inside the sandbox, or the agent pushing straight to GitHub.** A push is already an external effect. Customer CI runs on branch pushes with repository secrets. A prompt-injected agent could reach them. The quarantine push keeps everything local until approval.
- **GitHub Actions in the customer repository as the main runner.** Code would run on the customer's runners with their secrets, outside our budget and approval control. It stays a possible later target.
- **Personal access tokens or an OAuth App.** Broad, long-lived user rights instead of per-repository installation tokens that expire after one hour.
- **Deploying through Vercel, Netlify or Railway.** Rejected by the product owner. The merge is the only production path. We read previews only.
- **Building a new website with an agent.** Content creation is out of scope (§9.2). A template link is enough.
- **One approval for "change and merge whenever".** An approval binds one exact change. Anything that moves afterwards needs a new consent.
- **Running the agent loop inside the sandbox with a model key.** The key would be exposed to repository code. The gateway keeps keys outside in both cases.

### Security model

| Topic | Rule |
|---|---|
| Approval binding | A `change_approval` stores actor, membership revision, organization, workspace, connection and its revision, repository ID, base commit, head commit, SHA-256 of the normalized patch, target branch, scope (`pull_request` or `merge`), cost cap, expiry (default 24 hours) and a one-time operation key. Its hash is computed on the server over a canonical JSON encoding of exactly these fields. The browser shows the hash and sends it back. It is checked again immediately before the effect and marked used in the same transaction as the effect intent. Like the HTTPS approvals (`app.https_approval`), each approval is immutable and a renewal is a new row. |
| Who approves | Only an interactive session at level manage (`data.manage_work`, `search_work.sql`). API keys, MCP grants and agents never approve. An approval becomes invalid when the member's revision changes. |
| Merge gate | The merge runs only when all of these hold at the moment of sending: an unused merge approval matching the current proposal, the pull request head equals the approved head commit, the base branch tip equals the approved base commit, every check and status on the head commit has succeeded (required checks from branch protection when readable), the preview check for that head commit passed, the connection still has level `merge`, the module is enabled and the installation is active. The merge call sends the approved head commit as `sha`, so GitHub refuses a moved head. Anything else ends in a visible blocked state and needs a new consent. Branch protection is never bypassed. |
| Installation tokens | Minted only in the forge service, for one repository ID and the permissions of one step, valid for at most one hour, held in memory, never stored, logged, sent to the browser or placed in the sandbox. The app private key is sealed in `app.provider_setting` and opened only by the forge task. |
| Installation binding | The `installation_id` from GitHub's redirect is not trusted. The server checks it with a user access token of the installing person (`GET /user/installations`) and a signed state bound to organization, workspace and actor. One installation belongs to one organization. |
| Git proxy | Smart HTTP per run behind the broker. Fetch is limited to the snapshot of the connected repository. Push is limited to `refs/heads/cf/<run>`, fast-forward only, no deletion, no tags, size-capped. Pushes land in a quarantine repository. The forge service pushes the exact approved commit to GitHub after approval. |
| Diff policy | The backend checks every proposal before it can be approved: changed paths inside the connected root, no `.github/`, CI files, `.env*`, credentials patterns, symlinks, submodules, executable bits, binaries above a cap or lockfile changes without a declared dependency change. Limits on files and bytes. Violations block approval and are shown per file. |
| Model gateway and network | No key in the sandbox. The gateway authenticates the run token, inserts the provider key, enforces model, token and cost caps and records usage. Network phase one reaches only registries through a `GET`-only proxy. Phase two reaches only the gateway, the Git proxy and the tool route. Sandboxes never reach each other, the database, the cache or metadata addresses. |
| Webhooks | `X-Hub-Signature-256` HMAC over the raw body with the app's webhook secret and a constant-time comparison. The delivery ID is stored before the answer, duplicates are ignored. A webhook only wakes a job. The job reads the current state from the API before acting. Without a public address a self-hosted installation polls open pull requests instead. |
| Revocation | `installation.deleted`, `installation.suspend` and `installation_repositories.removed` suspend the connection at once: open approvals are revoked, running sandboxes are deleted, unsent effects are cancelled and sent ones are reconciled. Disconnecting in Crawl Foundry does the same and links to the uninstall page at GitHub. Ending a membership revokes that member's unused approvals and claims. Revoking a grant ends its external runs. Disabling the module withdraws tools and pauses runs. |
| Cost per run | Before a paid run the preview names model, maximum tokens, sandbox minutes, the binding maximum in EUR cents and the payer. The run reserves the maximum in the EUR ledger, each model call reserves against it and the run settles once and releases the rest ([EUR ledger](0004-eur-ledger.md)). The run stops at the cap. A self-host without billing still enforces token and time caps and the operator's provider limits. External agents cost nothing on our side. |
| Untrusted content | Crawled pages, repository files, pull request text, check output and model output are foreign data. They are passed to the model inside marked blocks with the existing warning (`reader-tools.ts`). The model has no tool with an external effect, cannot change the goal, the target repository, the budget or approvals and cannot start purchases. Its summary is shown as plain text. Pull request bodies come from a platform template with the summary quoted. Skills and playbooks are versioned and recorded per run. |
| Uncertain effects | Push, pull request and merge are effect intents with a stable ID, following the protocol in §8.3. An unanswered request becomes `acceptance_unknown` and is reconciled by reading GitHub (branch tip, pull request by head ref, merge commit) before anything is sent again. |

### Consequences

**Self-host.** An optional `execution` profile adds the `agent` and `forge` worker tasks, `sandboxd` and the broker. The host needs `/dev/kvm`. Hosts without it use the `gvisor` fallback and install `runsc`. The operator registers a GitHub App through the manifest flow and needs a public HTTPS address for webhooks or accepts polling. Without the profile the Action Center keeps the copyable instruction, the external agent path and the read-only repository link remain unavailable.

**Cloud.** Sandboxes run only on dedicated bare-metal hosts separate from the database host (plan §12, stage 7). `sandboxd` and the broker run there and reach the `agent` and `forge` tasks over a private encrypted link. Customer-facing sandbox runs start only after our own acceptance test on those hosts. Until then development and acceptance measurements may run on the current EX44 in a separated area without touching its existing services, as agreed with the product owner. One public Crawl Foundry GitHub App serves all organizations.

**Both.** Additive migrations add connection, proposal, approval, run, effect, pull request, preview evidence, webhook and sandbox tables, the `execution` feature and the `work_proposer` grant extension. The existing `WorkPackage.state` keeps describing evidence. Execution state is a separate field. A merge records the package decision `applied`. Only a recheck records `fixed`.

**Decided on 2026-12-19.** One approval covers opening the pull request and merging it once checks and the preview crawl pass. Any move of head or base asks again. The platform agent defaults to Opus 5.5. A sandbox minute starts at 0.5 cent plus model costs with markup, as a measuring hypothesis. The OpenSandbox pilot on the current server (Docker with `runc`, host network, mounted Docker socket, idle) is not a foundation. The other recommendations of the build plan apply: Vercel bypass secret pasted per connection, the merge method the repository allows, own pull requests of MCP agents bound to their head, one repository per workspace, paid sandbox runs started only from the interface, and two maintained templates (Astro, Next.js).

**Open.** Preview protection on Vercel, the `jailer` inside the Firecracker container, start time and density with real templates and Railway and Netlify preview signals are checked before release.

## Deutsch

### Kontext

Das Action Center führt je Ziel ein Arbeitspaket mit Belegen, kopierbarer Änderungsanweisung, Zuweisung, Freigabe und Nachprüfung ([Belegvertrag](../../packages/contracts/src/evidence.ts), `WorkPackage` und `ManageWork`). Heute schreibt nichts in ein Kundensystem. Der MCP-Endpunkt ist lesend: Jeder Grant ist `audit:read` mit Kostengrenze null (`packages/database/src/schema.ts`, `access_grant`, Prüfung `read_only`), und jedes Werkzeug trägt `readOnlyHint: true` (`apps/server/src/reader-tools.ts`). Die einzige Sandbox ist der Chromium-Renderer ohne Netz hinter einem Unix-Socket ([Rendering](0006-rendering.md), `deploy/templates/renderer.yaml`). Der Worker hat kein ausgehendes Netz (`deploy/templates/compose.yaml`, Dienst `worker`).

Der Relaunch-Plan hielt Repository-Zugriff, Merge und fremden Code aus dem ersten Agentenablauf heraus und beschrieb einen späteren Weg: isolierte Docker-Aufträge im Eigenbetrieb, eine MicroVM auf getrennten Cloud-Hosts, gVisor oder Firecracker mit E2B als Kandidaten, kein Secret in der Sandbox, ein Modell-Gateway, ein Git-Proxy mit kurzlebigen Rechten auf ein Repository, zwei Netzphasen, Browser außerhalb, Vorlagen mit Abhängigkeits-Cache und Löschen nach dem Lauf (Relaunch-Plan §8.8). Am 19. Dezember 2026 hat der Produktverantwortliche entschieden:

1. Ein GitHub-Repository je Workspace über eine GitHub-App mit Zugriff auf ausgewählte Repositories. Die Einrichtung ist so direkt wie ein Projektimport bei Vercel: Repository wählen, die Plattform erkennt Framework, Build, Deploy-Ziel, Content-Ordner, Sitemap und Domain und gleicht sie mit der Workspace-Domain ab. Crawl Foundry legt Draft-PRs an und darf nach Freigabe mergen.
2. Deploy-Dienste wie Vercel, Netlify und Railway nur lesend. Crawl Foundry liest Vorschau-Adresse und Status eines PR und crawlt die Vorschau vor dem Merge. Es deployt nie. Live geht eine Änderung über den Merge.
3. Die Sandbox wird jetzt gebaut, von uns betrieben, ohne Sandbox-Anbieter, direkt auf den Firecracker-MicroVMs aus §8.8, ohne Kata- oder E2B-Schicht und ohne Testreihe mit Alternativen. Agenten arbeiten darin am Kunden-Repository. Parallel arbeitet der eigene Agent des Nutzers (Claude Code, Codex) lokal per MCP. Beide Wege teilen einen Ablauf: Paket übernehmen, Vorschlag oder Diff einreichen, Freigabe, PR, Merge, Nachprüfung.
4. Eine neue Website beginnt nur mit einem Vorlagenlink nach dem Muster des Vercel-Deploy-Buttons. Der Kunde kopiert die Vorlage in sein eigenes GitHub-Konto. Danach ist es eine bestehende Website.

Self-Host und Cloud nutzen denselben Code. Self-Hoster legen ihre eigene GitHub-App per Manifest-Ablauf an.

### Entscheidung

**1. Ein Ausführungsablauf, drei Arten von Ausführenden.** Ein Paketschritt wird von einer Person, vom eigenen Agenten des Nutzers über MCP oder von einem Plattform-Agenten in unserer Sandbox erledigt. Jeder Weg endet im selben `change_proposal`: Anweisung, Patch gegen einen Basis-Commit oder bestehender Pull Request. Nur die Plattform macht aus einem freigegebenen Vorschlag eine Außenwirkung. Der Ausführungsadapter folgt dem Zielmodul-Vertrag aus §8.8 (`readVersion`, `applyApproved`, `inspectResult`), mit GitHub als erstem und einzigem Zielmodul. Deploy-Dienste sind keine Zielmodule, sondern Lesequellen für die Vorschauprüfung.

**2. GitHub-App, ein Repository je Workspace.** Eine `repository_connection` bindet einen Workspace an ein Repository, eine Installation, einen optionalen Wurzelordner für Monorepos und eine Zugriffsstufe `read`, `pull_request` oder `merge`. Die Installation gehört dem GitHub-Konto und einer Crawl-Foundry-Organisation. Die Bindung gehört dem Workspace, nie einer Person. Ein ausscheidendes Mitglied zerstört sie nicht und behält sie nicht. Die App fordert `metadata:read`, `contents:write`, `pull_requests:write`, `checks:read`, `statuses:read` und `deployments:read`. Nie `workflows`, `administration` oder `secrets`, daher lehnt GitHub selbst Änderungen an `.github/workflows` ab. GitHub vergibt alle App-Rechte bei der Installation. Crawl Foundry verengt jedes Token auf die Stufe, die der Workspace gewählt hat.

**3. Erkennung ist eine reine Funktion über einen lesenden Schnappschuss.** Ein Baumabruf plus eine begrenzte Menge Dateien (Manifeste, Lockfiles, Framework-Konfiguration, `vercel.json`, `netlify.toml`, `railway.json`/`railway.toml`, `CNAME`, Sitemap-Konfiguration) und die GitHub-Deployments des Repositorys ergeben eine Erkennungskarte. Jede Zeile nennt Wert, belegende Datei und Sicherheit. Die erkannte Produktionsdomain wird mit der Workspace-Domain verglichen. Eine Stichprobe von bis zu 20 URLs des letzten Audits wird auf Routendateien abgebildet und als Trefferquote gezeigt. Eine Abweichung wird angezeigt, nie still korrigiert.

**4. Sandbox: Firecracker direkt, ein Treiber für Cloud und Self-Host.** Das MicroVM-System aus §8.8 wird so verwendet, wie es ist, ohne Orchestrierungsschicht dazwischen. Unser `sandboxd` steuert Firecracker über dessen API-Socket. Je Lauf entsteht eine MicroVM, danach wird sie gelöscht. Keine Sandbox läuft dauerhaft.

| | Self-Host (ein Linux-Host mit Docker) | Cloud |
|---|---|---|
| Treiber | `firecracker` | `firecracker` |
| Voraussetzung | Linux amd64 mit `/dev/kvm` | Eigene Bare-Metal-Hosts mit `/dev/kvm` (Hetzner AX), getrennt vom Datenbankhost |
| Rückfall | `gvisor` (Docker-Laufzeit `runsc`) nur auf Rechnern ohne `/dev/kvm`, etwa Cloud-VMs ohne verschachtelte Virtualisierung | Keiner. Abgelehnt. |

Firecracker selbst läuft in einem unprivilegierten Container, der nur `/dev/kvm` erhält: kein Netz, Nicht-Root-Nutzer in der Gruppe `kvm`, `cap_drop: ALL`, `no-new-privileges`, Speichergrenze über der Gastgröße. Gemessen am 19.12.2026 auf dem heutigen EX44 (Ubuntu 24.04, Kernel 6.8, VT-x): Firecracker v1.19.0 als Release-Binary, CI-Gastkernel 6.1.155, Ubuntu-24.04-Rootfs von squashfs nach ext4 umgewandelt, 2 vCPU und 1 GiB. Vom Start bis zum Login-Prompt mit systemd 873, 874 und 914 ms. Danach blieben keine Reste, die Last war unverändert. Eine Änderung an Docker oder am Host war nicht nötig. Der Firecracker-`jailer` (chroot, Namensräume, cgroups, seccomp je VM) wird vor der Freigabe als zusätzliche Schicht in diesem Container geprüft.

Der Worker spricht nie mit Docker oder Firecracker. Nur `sandboxd` hat diese Macht. Er hat kein Netz, nimmt eine schmale typisierte API über einen Unix-Socket (Self-Host) oder gegenseitiges TLS über eine private Verbindung (Cloud) an, baut jede VM-Konfiguration selbst aus einer festen Richtlinie und reicht keine Parameter des Aufrufers durch. Beim Start lehnt er den Rückfall `gvisor` im Cloud-Profil und auf jedem Host mit `/dev/kvm` ab, so wie der Crawler seine Netzisolation vor dem Abruf prüft (`apps/worker/src/gateway/network.ts`, `verifySiteIsolation`).

Warum nicht die Alternativen:

| Variante | Grund |
|---|---|
| Kata Containers (mit Firecracker oder Cloud Hypervisor) | Zusätzliche Schicht über containerd mit eigenen Snapshotter-Voraussetzungen. Firecracker allein gibt schon die Hardwaregrenze und die gemessene Startzeit. |
| E2B-Infrastruktur | Schwerer Orchestrierungsstack (Terraform, Nomad, Consul) für große Clouds. Firecracker direkt reicht für unseren Umfang. |
| gVisor als Standard | Schwächer als eine Hardwaregrenze für fremden Code vieler Mandanten. Bleibt nur Rückfall im Self-Host ohne KVM. |
| Gehärtetes Docker mit `runc` | Geteilter Hostkernel. Nicht für fremden Code. |
| Sysbox | Keine zusätzliche Kernelgrenze. |

**5. Lebenszyklus der Sandbox.**

1. *Vorlage.* Versionierte OCI-Images je Stack (`node`, `static` mit Hugo und Jekyll, `python`), per Digest in `deploy/templates/images.json` festgelegt, mit Git, Paketmanagern und Suchwerkzeugen. Keine Zugangsdaten, keine SSH-Schlüssel. Ein Bauschritt wandelt jedes Image in ein schreibgeschütztes ext4-Rootfs mit kleinem Gast-Agenten um und legt den Gastkernel daneben fest. Jeder Lauf erhält eine Copy-on-write-Schicht über dieser Basis und eine eigene beschreibbare Platte für den Arbeitsstand.
2. *Schnappschuss hinein.* Der Forge-Dienst holt den Basis-Commit mit einem Installationstoken und stellt ihn über den Git-Proxy bereit. Die Sandbox klont vom Proxy und sieht GitHub nie.
3. *Einrichtungsphase mit Netz.* Einziges Netzgerät der VM ist ein tap-Interface, dessen Host-Firewall nur den Broker zulässt. Nur der HTTP-Proxy des Brokers antwortet. Er erlaubt `GET` und `HEAD` zu den eingestellten Paketregistern. Ein Abhängigkeits-Cache je Workspace, Verbindung, Lockfile-Hash und Vorlagen-Digest hängt schreibgeschützt als zweites Laufwerk an. Nach einem Cache-Fehltreffer wird er am Ende der Einrichtungsphase gesichert, vor jedem Agentenschritt, und nie zwischen Workspaces geteilt.
4. *Agentenphase mit engem Netz.* Der Registerproxy schließt. Die Sandbox erreicht nur drei Broker-Routen: Modell-Gateway, Git-Proxy und Werkzeugroute. Browser und Crawler bleiben außerhalb und stehen als Werkzeuge bereit.
5. *Einsammeln.* Der Agent committet auf `refs/heads/cf/<run>`. Der Git-Proxy nimmt nur diesen Ref an und legt den Push in einem Quarantäne-Repository des Forge-Dienstes ab. Nichts erreicht dabei GitHub.
6. *Löschen.* Bei Abschluss, Fehler, Abbruch oder Zeitüberschreitung stoppt `sandboxd` die VM und löscht ihren Firecracker-Container, das tap-Gerät und die Platten. Ein Aufräumlauf löscht jede Sandbox nach ihrer Frist und gleicht nach einem Neustart den Hoststand mit der Datenbank ab.

Standardgrenzen je Lauf: 2 vCPU, 4 GiB Speicher, 512 Prozesse, 10 GiB Platte, 10 Minuten Einrichtung, 30 Minuten Agentenphase, 45 Minuten gesamt und 15 Minuten ohne Fortschritt. Es sind Startwerte, die vor dem Cloud-Preis gemessen werden. Die Abnahme verlangt eine für Befehle bereite VM in unter 2 Sekunden ab Startauftrag.

**6. Die Agentenschleife läuft außerhalb der Sandbox.** Die Schleife des Plattform-Agenten läuft in einer eigenen Worker-Aufgabe `agent`. Sie ruft Modelle über die vorhandene Anbieterschicht auf (`app.provider_setting` mit versiegelten Schlüsseln, `providerHub` in `packages/core/src/provider-settings.ts`, Betreiberausgaben über `app.reserve_provider_usage`). Die Sandbox dient nur als Ausführungsziel: Befehl ausführen, Dateien lesen und schreiben, Patch anwenden, committen. Dasselbe Modell-Gateway bedient auch Modellaufrufe aus der Sandbox für Fremdagenten wie Claude Code, mit einem Lauf-Token statt eines Schlüssels. Jeder Aufruf reserviert vor dem Versand gegen das Laufbudget.

**7. Externe Agenten nutzen denselben Vorschlagsweg.** Eine neue Grant-Erweiterung `work_proposer` nach dem Muster von `market_reader` (`packages/database/src/schema.ts`) ergänzt einen bestehenden Workspace-Grant nach ausdrücklicher Zustimmung um schreibende Werkzeuge: Agenda und Repository-Kontext lesen, Paket übernehmen, Anweisung, Patch oder Pull Request einreichen, Fortschritt melden, freigeben. Es gibt kein Werkzeug zum Freigeben, PR-Öffnen oder Mergen (§8.4).

**8. Der Merge ist eine Plattform-Wirkung.** Die Plattform öffnet nach einer Vorschlagsfreigabe einen Draft-PR und mergt nach einer Merge-Freigabe. Produktions-Deployments laufen über die Pipeline des Kunden. Nach dem Merge wartet die Plattform, wenn verfügbar, auf den Produktions-Deployment-Status und prüft dann die Live-Website. Nur diese Nachprüfung setzt ein Paket auf behoben.

**9. Eine neue Website beginnt mit einem Vorlagenlink.** Das Action Center zeigt wenige gepflegte Vorlagen als Links zum Vercel-Deploy-Button und zu GitHubs „Use this template“. Der Kunde legt das Repository an. Crawl Foundry legt nie Repositories an und schreibt keine Anfangsinhalte.

### Verworfene Alternativen

- **Sandbox-Anbieter (E2B Cloud, Modal, Daytona, Vercel Sandbox).** Vom Produktverantwortlichen und durch §8.8 abgelehnt. Kundencode und Repository-Tokens verließen unsere Kontrolle.
- **Kata Containers oder die E2B-Infrastruktur um Firecracker.** Kata ergänzt eine Schicht über containerd, E2B einen schweren Orchestrierungsstack. Firecracker direkt reicht und startet auf unserer Hardware in unter einer Sekunde.
- **Repository-Token in der Sandbox oder direkter Push des Agenten zu GitHub.** Ein Push ist schon eine Außenwirkung. Die CI des Kunden läuft bei Branch-Pushes mit Repository-Secrets. Ein per Prompt Injection gesteuerter Agent könnte sie erreichen. Der Quarantäne-Push hält alles bis zur Freigabe lokal.
- **GitHub Actions im Kunden-Repository als Hauptweg.** Code liefe auf den Runnern des Kunden mit dessen Secrets, außerhalb unserer Budget- und Freigabekontrolle. Bleibt ein mögliches späteres Ziel.
- **Persönliche Zugriffstokens oder eine OAuth-App.** Breite, langlebige Nutzerrechte statt Installationstokens je Repository mit einer Stunde Laufzeit.
- **Deploy über Vercel, Netlify oder Railway.** Vom Produktverantwortlichen abgelehnt. Der Merge ist der einzige Weg in die Produktion. Wir lesen nur Vorschauen.
- **Neue Website durch einen Agenten bauen.** Content-Erzeugung liegt außerhalb des Umfangs (§9.2). Ein Vorlagenlink genügt.
- **Eine Freigabe für „ändern und irgendwann mergen“.** Eine Freigabe bindet genau eine Änderung. Was sich danach bewegt, braucht eine neue Zustimmung.
- **Agentenschleife in der Sandbox mit Modellschlüssel.** Der Schlüssel läge offen vor Repository-Code. Das Gateway hält Schlüssel in beiden Fällen außerhalb.

### Sicherheitsmodell

| Thema | Regel |
|---|---|
| Bindung der Freigabe | Eine `change_approval` speichert Akteur, Mitgliedsrevision, Organisation, Workspace, Verbindung samt Revision, Repository-ID, Basis-Commit, Kopf-Commit, SHA-256 des normalisierten Patches, Zielbranch, Umfang (`pull_request` oder `merge`), Kostenobergrenze, Ablauf (Standard 24 Stunden) und eine einmalige Vorgangskennung. Der Server berechnet den Hash über eine kanonische JSON-Kodierung genau dieser Felder. Der Browser zeigt ihn und sendet ihn zurück. Er wird unmittelbar vor der Wirkung erneut geprüft und in derselben Transaktion wie die Wirkungsabsicht als verbraucht markiert. Wie die HTTPS-Freigaben (`app.https_approval`) ist jede Freigabe unveränderlich, eine Erneuerung ist eine neue Zeile. |
| Wer freigibt | Nur eine interaktive Sitzung mit Stufe Verwalten (`data.manage_work`, `search_work.sql`). API-Schlüssel, MCP-Grants und Agenten geben nie frei. Eine Freigabe verfällt, wenn sich die Revision des Mitglieds ändert. |
| Merge-Bedingung | Gemergt wird nur, wenn im Moment des Versands alles zutrifft: eine unverbrauchte Merge-Freigabe zum aktuellen Vorschlag, PR-Kopf gleich freigegebenem Kopf-Commit, Spitze des Basisbranch gleich freigegebenem Basis-Commit, alle Checks und Status auf dem Kopf-Commit erfolgreich (erforderliche Checks aus dem Branchschutz, sofern lesbar), bestandene Vorschauprüfung für diesen Kopf-Commit, Verbindung weiter auf Stufe `merge`, Modul aktiv und Installation aktiv. Der Merge-Aufruf sendet den freigegebenen Kopf-Commit als `sha`, sodass GitHub einen verschobenen Kopf ablehnt. Alles andere endet in einem sichtbaren Sperrzustand und braucht eine neue Zustimmung. Der Branchschutz wird nie umgangen. |
| Installationstokens | Nur im Forge-Dienst erzeugt, für eine Repository-ID und die Rechte eines Schritts, höchstens eine Stunde gültig, nur im Speicher, nie gespeichert, protokolliert, an den Browser gegeben oder in die Sandbox gelegt. Der private App-Schlüssel liegt versiegelt in `app.provider_setting` und wird nur von der Forge-Aufgabe geöffnet. |
| Bindung der Installation | Der `installation_id` aus GitHubs Rücksprung wird nicht vertraut. Der Server prüft sie mit einem Nutzer-Token der installierenden Person (`GET /user/installations`) und einem signierten State, der Organisation, Workspace und Akteur bindet. Eine Installation gehört genau einer Organisation. |
| Git-Proxy | Smart HTTP je Lauf hinter dem Broker. Abruf nur des Schnappschusses des verbundenen Repositorys. Push nur auf `refs/heads/cf/<run>`, nur Fast-Forward, kein Löschen, keine Tags, Größengrenze. Pushes landen in einem Quarantäne-Repository. Der Forge-Dienst überträgt nach der Freigabe genau den freigegebenen Commit zu GitHub. |
| Diff-Regeln | Das Backend prüft jeden Vorschlag vor der Freigabe: geänderte Pfade innerhalb der verbundenen Wurzel, kein `.github/`, keine CI-Dateien, kein `.env*`, keine Zugangsdatenmuster, keine Symlinks, Submodule, ausführbaren Bits, Binärdateien über einer Grenze oder Lockfile-Änderung ohne erklärte Abhängigkeitsänderung. Grenzen für Dateien und Bytes. Verstöße sperren die Freigabe und werden je Datei angezeigt. |
| Modell-Gateway und Netz | Kein Schlüssel in der Sandbox. Das Gateway prüft das Lauf-Token, setzt den Anbieterschlüssel ein, erzwingt Modell-, Token- und Kostengrenzen und bucht den Verbrauch. Netzphase eins erreicht nur Register über einen `GET`-Proxy. Phase zwei erreicht nur Gateway, Git-Proxy und Werkzeugroute. Sandboxen erreichen weder einander noch Datenbank, Cache oder Metadatenadressen. |
| Webhooks | `X-Hub-Signature-256` als HMAC über den Rohinhalt mit dem Webhook-Secret der App, Vergleich in konstanter Zeit. Die Zustellkennung wird vor der Antwort gespeichert, Doppel werden ignoriert. Ein Webhook weckt nur einen Auftrag. Der Auftrag liest vor jeder Handlung den aktuellen Stand über die API. Ohne öffentliche Adresse fragt eine Self-Host-Installation offene PRs stattdessen regelmäßig ab. |
| Widerruf | `installation.deleted`, `installation.suspend` und `installation_repositories.removed` sperren die Verbindung sofort: offene Freigaben werden widerrufen, laufende Sandboxen gelöscht, nicht gesendete Wirkungen abgebrochen und gesendete abgeglichen. Trennen in Crawl Foundry wirkt genauso und verlinkt die Deinstallation bei GitHub. Das Ende einer Mitgliedschaft widerruft unverbrauchte Freigaben und Übernahmen der Person. Ein widerrufener Grant beendet seine externen Läufe. Ein abgeschaltetes Modul zieht Werkzeuge zurück und pausiert Läufe. |
| Kosten je Lauf | Vor einem bezahlten Lauf nennt die Vorschau Modell, maximale Tokens, Sandbox-Minuten, verbindliches Maximum in EUR-Cent und Zahler. Der Lauf reserviert das Maximum im EUR-Buch, jeder Modellaufruf reserviert dagegen, abgerechnet wird einmal mit Freigabe des Rests ([EUR-Buch](0004-eur-ledger.md)). Der Lauf stoppt an der Obergrenze. Ein Self-Host ohne Abrechnung erzwingt trotzdem Token- und Zeitgrenzen und die Anbietergrenzen des Betreibers. Externe Agenten kosten bei uns nichts. |
| Fremde Inhalte | Gecrawlte Seiten, Repository-Dateien, PR-Texte, Check-Ausgaben und Modellausgaben sind fremde Daten. Sie gehen in markierten Blöcken mit dem vorhandenen Warnhinweis (`reader-tools.ts`) an das Modell. Das Modell hat kein Werkzeug mit Außenwirkung, kann weder Ziel, Ziel-Repository, Budget noch Freigaben ändern und keine Käufe auslösen. Seine Zusammenfassung erscheint als reiner Text. PR-Texte entstehen aus einer Plattformvorlage, die Zusammenfassung steht als Zitat darin. Skills und Playbooks sind versioniert und je Lauf festgehalten. |
| Ungewisse Wirkung | Push, PR und Merge sind Wirkungsabsichten mit stabiler Kennung nach dem Protokoll aus §8.3. Eine unbeantwortete Anfrage wird `acceptance_unknown` und wird durch Lesen bei GitHub abgeglichen (Branchspitze, PR zum Kopf-Ref, Merge-Commit), bevor erneut gesendet wird. |

### Folgen

**Self-Host.** Ein optionales Profil `execution` ergänzt die Worker-Aufgaben `agent` und `forge`, `sandboxd` und den Broker. Der Host braucht `/dev/kvm`. Rechner ohne KVM nutzen den Rückfall `gvisor` und installieren `runsc`. Der Betreiber legt eine GitHub-App per Manifest-Ablauf an und braucht für Webhooks eine öffentliche HTTPS-Adresse oder akzeptiert die Abfrage in Abständen. Ohne Profil behält das Action Center die kopierbare Anweisung und den Weg über externe Agenten, die Repository-Verbindung entfällt.

**Cloud.** Sandboxen laufen nur auf eigenen Bare-Metal-Hosts, getrennt vom Datenbankhost (Plan §12, Etappe 7). `sandboxd` und Broker laufen dort und erreichen die Aufgaben `agent` und `forge` über eine private verschlüsselte Verbindung. Sandbox-Läufe für Kunden starten erst nach unserer eigenen Abnahme auf diesen Hosts. Bis dahin dürfen Entwicklung und Abnahme-Messungen auf dem heutigen EX44 in einem abgetrennten Bereich laufen, ohne Eingriff in die vorhandenen Dienste, wie mit dem Produktverantwortlichen abgestimmt. Eine öffentliche Crawl-Foundry-GitHub-App dient allen Organisationen.

**Beide.** Additive Migrationen ergänzen Tabellen für Verbindung, Vorschlag, Freigabe, Lauf, Wirkung, Pull Request, Vorschaubeleg, Webhook und Sandbox, das Modul `execution` und die Grant-Erweiterung `work_proposer`. Das vorhandene `WorkPackage.state` beschreibt weiter den Beleg. Der Ausführungszustand ist ein eigenes Feld. Ein Merge setzt die Paketentscheidung `applied`. Nur eine Nachprüfung setzt `fixed`.

**Entschieden am 19.12.2026.** Eine Freigabe deckt PR und Merge, sobald Checks und Vorschau-Crawl bestanden sind. Jede Bewegung von Kopf oder Basis fragt erneut. Der Plattform-Agent nutzt standardmäßig Opus 5.5. Eine Sandbox-Minute kostet zunächst 0,5 Cent zuzüglich Modellkosten mit Aufschlag, als Messhypothese. Der OpenSandbox-Pilot auf dem heutigen Server (Docker mit `runc`, Host-Netz, eingehängter Docker-Socket, ungenutzt) ist keine Grundlage. Die übrigen Empfehlungen des Bauplans gelten: Vercel-Bypass-Secret je Verbindung, die im Repo erlaubte Merge-Methode, eigene PRs von MCP-Agenten an ihren Kopf gebunden, ein Repo je Workspace, bezahlte Sandbox-Läufe nur aus der Oberfläche und zwei gepflegte Vorlagen (Astro, Next.js).

**Offen.** Vorschauschutz bei Vercel, der `jailer` im Firecracker-Container, Startzeit und Dichte mit echten Vorlagen sowie Vorschausignale von Railway und Netlify werden vor der Freigabe geprüft.
