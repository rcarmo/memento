# Access Management

Memento manages principals dynamically in `control.sqlite`. The canonical knowledge repository remains Git Markdown; access policy, credential verifiers and access activity are control-plane state.

## Bootstrap

Set the container master key before starting managed access:

```text
MEMENTO_ADMIN_MASTER_KEY=nenhuma
```

`nenhuma` is acceptable only for the initial trusted-LAN bootstrap. Replace it with a strong container secret before exposing Memento beyond that environment.

At first startup with a master key, configured environment principals are imported without changing their bearer credentials. The historical `piclaw-workspace` principal is migrated to `sandbox` and receives:

```text
reader, proposer, curator, admin
```

Existing client keychain references keep working because the token is preserved and identity is resolved server-side.

After bootstrap, dynamic control-database principals are authoritative. Environment-backed principals remain an import and emergency-recovery source, not the normal management interface.

## Separate Administration From Curation

Use a dedicated principal for onboarding and credential management. Do not give its token to the agents that search or curate memory every day.

| Profile | Roles | Read | Write | Use |
|---|---|---|---|---|
| `*-admin` | `admin`, `reader` | `/` | none | create principals, rotate credentials and change access policy |
| `*-curator` | `reader`, `proposer`, `curator` | the namespaces it manages | the same managed namespaces | review, apply and directly curate content |
| ordinary agent | `reader`, optionally `proposer` | its working namespaces plus shared read-only namespaces | its own namespace when proposing | search, read and propose changes |

Roles are explicit rather than inherited. An administrator needs `reader` for status and ordinary inspection, but does not need `curator` or content write prefixes. A curator should have only the namespaces it manages, such as `/skills/`, `/work/` or `/public/`. Ordinary agents normally read shared namespaces and write only below their own prefix.

Deployments may set `authorization.protected_read_prefixes`, commonly to `/work/`, `/personal/` and `/infrastructure/`. For non-admins, a broad `/` read grant then covers only unprotected namespaces. Add an equal or nested prefix explicitly when that principal should read protected content. The `admin` role bypasses this mask; it does not imply `reader`, `proposer` or `curator` actions. The Principals view warns when a non-admin broad reader needs explicit protected grants.

The web form's **Administrator** preset includes curator roles and shared content writes for operators who deliberately combine both jobs. For a dedicated onboarding principal, remove `proposer` and `curator`, then clear the write-prefix field before creating it.

## Web UI

The Go runtime serves the access manager at `/admin` and `/admin/namespaces` on the same origin as MCP. Use the same Graph, Editor, Proposals and Admin navigation on each page. Without a managed access store these routes return 503. Admin requires the `admin` role whether the caller uses a browser session or an explicit bearer. Responses are `no-store` and `nosniff`. Activity shows the latest 50 events.

Editor, Proposals and Admin use one sign-in page at `/login`. Open **Sign in** from a section and enter your existing Memento token. Memento returns you to the page you opened, including file and proposal links, and reuses the session across sections according to your permissions. Lock clears the page, ends the browser session and ignores outstanding replies. The credential reveal stays open until you confirm that you saved the token. The [browser audit](evidence/ui-audit-2026-09-20.md) exercises the access boundary against a disposable Go instance.

The form starts with editable presets:

| Preset | Roles | Read | Write |
|---|---|---|---|
| Shared reader | `reader` | `/skills/`, `/public/` | none |
| Scratch curator | `reader`, `proposer`, `curator` | `/scratch/<name>/`, `/skills/`, `/public/` | `/scratch/<name>/` |
| Work instance | `reader`, `proposer` | `/work/`, `/skills/`, `/public/` | `/work/` |
| Personal instance | `reader`, `proposer` | `/personal/`, `/skills/`, `/public/` | `/personal/` |
| Infrastructure instance | `reader`, `proposer` | `/infrastructure/`, `/skills/`, `/public/` | `/infrastructure/` |
| Curator | `reader`, `proposer`, `curator` | `/` | shared writable namespaces |
| Administrator | curator roles plus `admin` | `/` | shared writable namespaces |

Every write prefix must be inside a readable prefix. Broad root access and `admin` are visibly called out before creation. When protected namespaces are configured, review any broad-root warning and add only the intended protected read prefixes.

### One human admin token

If you don't have an administrator token, set `MEMENTO_LAN_SETUP=1` in the daemon environment (or in the env file passed to `--env-file`) and restart. Managed access must be enabled. Only turn this on on a trusted LAN: the first person who reaches **Admin** from the LAN can claim the token. If you use a reverse proxy, restrict access at the proxy before enabling setup. Memento checks the direct connection's peer, not forwarding headers.

Open **Admin** by its LAN IP address (or a hostname listed in `mcp.allowed_origins`) and choose **Claim human token**. Save the token when it appears, then choose **Sign in** to use it on the shared login page. The reveal supports clipboard copy, a legacy copy fallback, manual selection and text download. Escape cannot close it, and the close button stays disabled until you confirm that the credential was saved.

The first successful claim closes setup, including after a restart. Remove the environment setting once you have signed in. If `human-admin` already exists, use an existing administrator to manage the token; LAN setup will not replace, re-enable or overwrite that principal.

After sign-in, Memento creates a random `HttpOnly`, `SameSite=Strict` browser session cookie for Editor, Proposals and Admin. JavaScript never receives the session value. The default absolute lifetime is 12 hours and the idle timeout is 2 hours; successful API use extends the idle deadline. The status check in an open tab detects expiry without keeping an idle session alive. Lock and logout delete the session. Rotation, revocation, disable and delete invalidate it immediately. Restarting Memento also clears in-memory browser sessions. Configure `MEMENTO_BROWSER_SESSION_TTL`, `MEMENTO_BROWSER_SESSION_IDLE` and `MEMENTO_BROWSER_SESSION_SECURE` when the deployment needs different limits or HTTPS-only cookies.

If you already have an administrator token, the existing **Principals → Create human token** path works without enabling LAN setup.

`human-admin` is a normal managed principal using the Administrator preset. The name confers no privileges. Use **Manage human token** to review or edit its grants, rotate a lost token or revoke it. Rotation invalidates the previous token immediately. Keep it separate from agent credentials: it is an administrator bearer, not a browser-only secret.

If the first LAN reveal was lost and no human token exists to use, stop the service and back up the state. Run this explicit offline recovery command with the same config and secret file:

```sh
memento-go --env-file /run/secrets/memento.env --config /etc/memento/config.json reset-human-setup --principal human-admin
```

The command removes `human-admin`, its credential and the one-time claim marker in one transaction, leaving every other principal unchanged. It records an `operator-recovery` audit event. Restart with `MEMENTO_LAN_SETUP=1` before opening Admin again. This is a local operator command, not an HTTP endpoint.

An authenticating reverse proxy can pass a bearer in a separate header. Set `MEMENTO_PROXY_AUTH_HEADER` to a non-`Authorization` header and `MEMENTO_TRUSTED_PROXY_CIDRS` to the exact proxy addresses or prefixes that may set it. Both settings are required together. Memento accepts that header only when the direct TCP peer is trusted; it ignores forwarded-address headers and never trusts a client-provided value from another peer. Configure the proxy to strip that header from client requests and set its own value only after authenticating the user. Forward the public `Host`, add the exact HTTPS origin to `mcp.allowed_origins`, and set `MEMENTO_BROWSER_SESSION_SECURE=1` for HTTPS. The header must contain `Bearer <token>` for an existing Memento principal. Lock ends the Memento session; revisiting the site through a proxy that still authenticates you can sign you back in. Ordinary Authorization headers and agent/MCP bearer authentication keep their existing behaviour.

### Namespaces and effective access

In **Principals**, use **Edit access** to set roles and grants for one principal. In **Namespaces**, choose a prefix to edit exact grants across principals and see effective access at that boundary. Inherited grants and protected subtrees can differ deeper in the tree. The **Scratch curator** preset confines direct writes to the named scratch prefix; its shared reads do not allow writes to `/skills/` or `/public/`.

Create a namespace to make an empty prefix available in the grant editor. Rename transfers exact grants to the new prefix. Remove drops those grants, provided each affected principal keeps a read grant. Neither operation moves or deletes repository files. Root, protected and overlapping prefixes cannot be renamed or removed in this view. The namespace catalogue does not grant access.

A save checks that the current credential still belongs to an administrator and that the directory version has not changed. If another session changes access first, reload and review the current grants before saving again. Activity shows the namespace changes and their affected principal updates.

**View scoped graph** opens the graph with the selected principal's visibility applied to the first data request. Its Admin link returns to the same principal after sign-in. This is diagnostic simulation on the trusted graph endpoint; it does not sign in as that principal or carry credentials to other sections.

## MCP Tools

Access tools use the existing `/mcp` endpoint and the existing client configuration. They are added to tool discovery only when the authenticated principal has the explicit `admin` role:

```text
access_principal_list
access_principal_create
access_principal_update
access_principal_rename
access_principal_disable
access_principal_enable
access_credential_rotate
access_principal_revoke
access_principal_delete
access_audit_list
```

Non-admin principals cannot discover or invoke these tools. Server-side authorization is always enforced independently of discovery. MCP create and rotate calls require an `idempotency_key`; a replay is rejected because a one-time credential cannot safely be returned twice.

`access_principal_create` takes `name`, `roles`, `read_prefixes`, `write_prefixes` and `idempotency_key` inside the MCP `params.arguments` object. Namespace prefixes are repository paths such as `/skills/`, not resource URIs such as `memory://skills`, and every write prefix must sit inside a read prefix. The tool description repeats this contract so clients that lose the structured schema during catalog projection can still construct a valid call; an empty call returns the complete missing-field list rather than stopping at `name`.

These are direct MCP tools on the normal `/mcp` endpoint. They are added for managed administrators regardless of the configured regular memory-tool surface; they are not operations accepted by `memory_execute`. A client using an MCP proxy can discover and call them through that proxy. The `/admin` page is the browser alternative over `/admin/api/*`.

## Onboard Principals Through A Separate Profile

Create the dedicated administrator with the bootstrap credential or another existing administrator. Save the returned credential immediately: create and rotate responses show it only once.

For Piclaw, store ordinary and administrator credentials under different keychain names. Import them from permission-restricted temporary files rather than putting either token on a command line:

```bash
chmod 600 /path/to/memento.token /path/to/memento-admin.token
piclaw keychain set memento/example/agent \
  --type token --secret-file /path/to/memento.token
piclaw keychain set memento/example/admin \
  --type token --secret-file /path/to/memento-admin.token
rm -f /path/to/memento.token /path/to/memento-admin.token
```

Keep the ordinary Piclaw workspace's `.pi/mcp.json` limited to its ordinary principal:

```json
{
  "mcpServers": {
    "memento": {
      "url": "http://memento.example:18081/mcp",
      "auth": "bearer",
      "bearerTokenKeychain": "memento/example/agent",
      "bearerTokenEnv": "PICLAW_MCP_MEMENTO_TOKEN",
      "lifecycle": "lazy",
      "directTools": false
    }
  }
}
```

Use another Piclaw workspace or operator-only session for administration. Its `.pi/mcp.json` contains only the administrator profile:

```json
{
  "mcpServers": {
    "memento-admin": {
      "url": "http://memento.example:18081/mcp",
      "auth": "bearer",
      "bearerTokenKeychain": "memento/example/admin",
      "bearerTokenEnv": "PICLAW_MCP_MEMENTO_ADMIN_TOKEN",
      "lifecycle": "lazy",
      "directTools": false
    }
  }
}
```

Do not combine these entries in an ordinary agent workspace. Piclaw only decrypts keychain entries referenced by that runtime's configuration, so the administrator token stays out of the ordinary agent's process and tool output. `directTools: false` keeps each server behind Piclaw's MCP proxy; it does not remove Memento's admin-only tools.

Plain Pi uses the same runtime split. Its ordinary workspace has only:

```json
{
  "mcpServers": {
    "memento": {
      "url": "http://memento.example:18081/mcp",
      "auth": "bearer",
      "bearerTokenEnv": "MEMENTO_TOKEN",
      "lifecycle": "lazy",
      "directTools": false
    }
  }
}
```

A separate operator workspace has only:

```json
{
  "mcpServers": {
    "memento-admin": {
      "url": "http://memento.example:18081/mcp",
      "auth": "bearer",
      "bearerTokenEnv": "MEMENTO_ADMIN_TOKEN",
      "lifecycle": "lazy",
      "directTools": false
    }
  }
}
```

Launch the ordinary Pi process with only `MEMENTO_TOKEN` and the operator process with only `MEMENTO_ADMIN_TOKEN`. Supply each through a shell keychain, service manager or secret launcher. Never paste an administrator token into chat, tool arguments, tool output, committed configuration or logs. Delete temporary credential files after keychain import; rotate the credential if its one-time value was exposed. Disable and revoke profiles that are no longer needed, then delete them if their retained audit history is no longer required operationally.

Use the administrator profile only long enough to create, update, rotate, revoke or remove principals. Put each newly issued credential into that principal's own keychain entry, verify its reported roles and namespace visibility, then return to the ordinary or curator profile.

## Credentials

Create and rotate operations return a bearer credential exactly once. Memento stores only an HMAC verifier. The UI provides a copyable Piclaw profile using a keychain reference; it never places the token in `.pi/mcp.json`.

Losing a credential requires rotation. Rotation invalidates the previous credential. Revocation invalidates it and disables the principal. **Issue replacement** creates a fresh credential; use **Enable** separately to restore access. Deletion requires the principal to be disabled and revoked first; the tombstoned record and activity remain in the control database.

The final enabled administrator cannot remove, disable or revoke its own admin access.

## Master Key

The master key encrypts a random verifier key. It does not encrypt each bearer token because bearer plaintext is never retained. Credential verification uses HMAC with that verifier key.

Master-key rotation is deliberately not a web or MCP operation. Run an explicit one-shot container command with both keys supplied as secrets:

```bash
MEMENTO_ADMIN_PREVIOUS_MASTER_KEY='old value' \
MEMENTO_ADMIN_MASTER_KEY='new strong value' \
memento-go --config /etc/memento/config.json rotate-master-key
```

Then start the normal service with only `MEMENTO_ADMIN_MASTER_KEY`. The command re-encrypts the verifier key atomically; principal credentials remain valid.

If managed access records exist and the configured key is wrong, startup fails closed.

## Backup And Recovery

Back up `control.sqlite` together with the Git repository and keep the master key in the container secret manager. A database backup without the key cannot authenticate managed principals. The bootstrap environment principals provide the deliberate emergency recovery path.
