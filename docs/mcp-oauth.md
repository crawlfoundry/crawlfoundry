# Connect MCP Clients with OAuth 2.1 or Read Keys

Crawl Foundry exposes its read-only MCP endpoint at `<your-origin>/mcp`. You can connect compatible MCP clients either interactively with **OAuth 2.1** (one-click sign-in and approval) or manually with a **static read key**.

## Option 1: One-Click Connection via OAuth 2.1 (Recommended)

Clients supporting the MCP Authorization Specification (such as Claude, ChatGPT, and Cursor) discover OAuth configuration automatically from `/mcp`.

1. Copy the **MCP server endpoint (OAuth 2.1)** (`https://<your-host>/mcp`) from **Settings -> Access**.
2. Add it as a remote MCP server in your client without setting custom headers.
3. Your client discovers the metadata endpoints (`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`), registers dynamically via `/oauth/register`, and opens the Crawl Foundry authorization screen in your browser.
4. Sign in with an owner account, select the **Organization**, **Website**, **Validity**, and optional read permissions (`market:read` and saved metrics), and click **Approve connection**.
5. No `X-Crawl-Client` header or manual Bearer token copy is required.

### Security Guarantees

- Authorization Code Flow with mandatory PKCE `S256` and exact `redirect_uri` verification.
- Tokens are bound to `<your-origin>/mcp` (`resource` parameter) and rejected on other endpoints or resources.
- Access tokens expire after 15 minutes (`900` seconds) and are renewed transparently via rotating refresh tokens (`cfor_*`).
- Reusing a rotated refresh token immediately revokes the entire token chain and underlying connection.
- Owner revocation in **Settings -> Access** or changing/removing the owner's role or membership revokes access immediately.

## Option 2: Static Read Key

For headless scripts, CI tools, or clients without OAuth support:

1. In **Settings -> Access**, choose **MCP · Streamable HTTP**, enter an exact **Client name** (`[A-Za-z0-9._-]+`), select permissions and validity, and create the key.
2. Configure the client with:
   - URL: `<your-origin>/mcp`
   - Header `Authorization: Bearer <cfk_...>`
   - Header `X-Crawl-Client: <Client name>` (must match `clientInfo.name` in MCP `initialize` when sent)
