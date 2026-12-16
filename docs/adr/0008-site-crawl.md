# One-click site crawl · Crawl mit einem Klick

## English

**Decision.** A member with write access to a workspace crawls the website stored in that workspace with **New crawl**. One dialog chooses the page limit (up to 5,000, 500 preselected), the mode (crawl website, sitemap only, URL list or uploaded HTML files) and optional paths and click depth. No owner proof, operator command, network profile, per-run confirmation or approval window is required. Owner proof through Search Console or a verification file stays optional and shows **Owner confirmed**. It no longer unlocks a page limit or a function.

**Why.** The earlier chain needed an operator command, an owner proof, a static gateway profile per origin, a separate network approval and a confirmation valid for one minute. Nobody could crawl their own website without the operator. Comparable SEO tools crawl any public website on request. The safety of a crawl comes from what the crawler may reach and how it behaves, not from a proof that the person owns the website.

**How.** `app.claim_site_crawl` keeps one internal site approval per member and workspace. Its authority hashes the member's current write authority, the workspace domain and the approval. Any change to role, membership, access revision or domain ends it. The existing pin trigger, run checks and journal checks use it unchanged. The worker builds the origin from the workspace and checks the job before every DNS query and request. One fetch service (`CF_SITE_CRAWL=1`) serves the origins of all jobs, so different websites crawl in parallel. The worker heartbeat reports it through `app.mark_site_crawl`.

**What stays.**

- Server-side tenant scope and write permission in PostgreSQL. Readers, other workspaces and other organizations are refused.
- Only `https://` plus the workspace domain. Redirects stay on the same origin.
- SSRF protection: every DNS answer must be a public unicast address outside the installation. One private, reserved, metadata or mapped answer refuses the whole name. Connections go to the validated IPv4 literal only (IP pinning against DNS rebinding).
- robots.txt and Crawl-delay, the per-host pool with throttling and pauses, and a user agent with the operator's contact.
- One active run per website across all organizations and 100 public starts per host and UTC day.
- The isolated fetch service stays the only component with network access. It runs without capabilities, with no-new-privileges and seccomp. Operators also drop private, link-local and metadata ranges in the host firewall.

**Trade-offs.** A member can crawl a third-party website by entering it as the workspace website. This matches common SEO crawlers. robots.txt, the host pool, the daily host limit and the contact in the user agent bound the effect. Owner file checks and audit series still use the operator profile gateway.

## Deutsch

**Entscheidung.** Ein Mitglied mit Schreibrecht crawlt die im Workspace hinterlegte Website mit **Neuer Crawl**. Ein Dialog wählt Seitenlimit (bis 5.000, Vorauswahl 500), Modus (Website crawlen, nur Sitemap, URL-Liste oder HTML-Dateien hochladen) und optional Pfade und Klicktiefe. Inhabernachweis, Betreiberbefehl, Netzprofil, Bestätigung je Lauf und Freigabefenster entfallen. Der Inhabernachweis über Search Console oder Prüfdatei bleibt optional und zeigt **Inhaber bestätigt**. Er schaltet weder Seitenlimit noch Funktion frei.

**Warum.** Die frühere Kette verlangte Betreiberbefehl, Inhabernachweis, ein statisches Gateway-Profil je Origin, eine getrennte Netzfreigabe und eine Bestätigung mit einer Minute Gültigkeit. Ohne Betreiber konnte niemand die eigene Website crawlen. Vergleichbare SEO-Werkzeuge crawlen jede öffentliche Website auf Anfrage. Die Sicherheit eines Crawls folgt daraus, was der Crawler erreichen darf und wie er sich verhält, nicht aus einem Nachweis der Inhaberschaft.

**Wie.** `app.claim_site_crawl` führt je Mitglied und Workspace eine interne Website-Freigabe. Ihre Berechtigung ist ein Hash aus aktuellem Schreibrecht, Workspace-Domain und Freigabe. Jede Änderung an Rolle, Mitgliedschaft, Zugriffsrevision oder Domain beendet sie. Pin-Trigger, Laufprüfung und Journalprüfung nutzen sie unverändert. Der Worker bildet die Origin aus dem Workspace und prüft den Auftrag vor jeder DNS-Abfrage und jeder Anfrage. Ein Abrufdienst (`CF_SITE_CRAWL=1`) bedient die Origins aller Aufträge, verschiedene Websites laufen also parallel. Der Worker meldet ihn per Herzschlag über `app.mark_site_crawl`.

**Was bleibt.**

- Mandantengrenze und Schreibrecht prüft PostgreSQL. Leser, fremde Workspaces und fremde Organisationen werden abgelehnt.
- Nur `https://` plus Workspace-Domain. Weiterleitungen bleiben auf derselben Origin.
- SSRF-Schutz: Jede DNS-Antwort muss eine öffentliche Unicast-Adresse außerhalb der Installation sein. Eine private, reservierte, Metadaten- oder gemappte Antwort sperrt den ganzen Namen. Verbindungen gehen nur an das geprüfte IPv4-Literal (IP-Pinning gegen DNS-Rebinding).
- robots.txt und Crawl-delay, der Host-Pool mit Drosselung und Pausen und ein User-Agent mit Kontakt des Betreibers.
- Ein laufender Crawl je Website über alle Organisationen und 100 öffentliche Starts je Host und UTC-Tag.
- Der isolierte Abrufdienst bleibt die einzige Komponente mit Netzzugang. Er läuft ohne Capabilities, mit no-new-privileges und seccomp. Betreiber sperren private, link-lokale und Metadaten-Bereiche zusätzlich in der Host-Firewall.

**Abwägung.** Ein Mitglied kann eine fremde Website crawlen, indem es sie als Workspace-Website einträgt. Das entspricht üblichen SEO-Crawlern. robots.txt, Host-Pool, Tagesgrenze je Host und Kontakt im User-Agent begrenzen die Wirkung. Prüfdatei und Prüfserien nutzen weiter das Gateway mit Betreiberprofil.
