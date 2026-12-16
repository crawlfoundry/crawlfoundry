# Approve an isolated HTTPS test site

[Deutsch](de/https-labor.md) · [Operator guide](installation.md) · [Public HTTPS approval](public-https.md)

This optional profile checks up to 25 HTML pages on one synthetic site that you control. It starts disabled. Public websites and JavaScript rendering remain disabled.

## Prepare the lab

Use a separate test installation. Add an HTML import site such as `garden.example`. Its address must be different from the application's address. The installation operator must be an active owner of the organization with full access. The job price must be zero.

Provide a verified, isolated Linux network with only the browser service, a lab DNS server and the synthetic HTTPS site. Use the same slot from 0 to 31 for all three. The [slot mapping](../packages/contracts/src/fetch.ts) defines their addresses. The browser requires one network interface and a single route to that subnet, without a gateway. Give it only the local worker socket. DNS must resolve the approved hostname to the slot's site address. The certificate must match the name and chain to a CA the browser already trusts.

The CLI does not create the lab network, DNS, certificates or target server. Standard Compose does not enable this profile. Keep the profile disabled until you have verified isolation. For a test with static files, the [isolated HTTP preview](installation.md#check-static-files-over-isolated-http) is available separately.

## Approve and run

Use the owner email and exact organization and workspace IDs. Confirm only a canonical HTTPS origin ending in `.example` or `.test`, without a port, path or trailing slash. Changing the workspace origin invalidates its reader keys.

```sh
node dist/cf.mjs approve-https-lab --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin https://garden.example --slot 4 --minutes 60 --confirm
```

Save the returned JSON privately and keep its `approvalId` for revocation. Set the exact JSON as `CF_HTTPS_PROFILE` only on the isolated browser. Leave `CF_PREVIEW_ORIGIN` and `CF_PREVIEW_SLOT` unset. Start that browser, wait for the worker to report the matching profile and start a site audit in the workspace.

Approval lasts 1 to 1440 minutes. Renewal issues a new ID and requires the new browser profile. Queued and running jobs cannot use a replacement approval. Expiry, owner access loss or a restored installation blocks further requests and publication. Existing reports remain available under their usual access rules.

## Revoke and return to HTML import

```sh
node dist/cf.mjs revoke-https-lab --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --grant "$APPROVAL_ID"
```

Use the latest approval ID, including after expiry. Remove `CF_HTTPS_PROFILE` from the browser and restart it. Reissue reader keys only where needed.
