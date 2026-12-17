# Rockhopper MCP Server

MCP (Model Context Protocol) server for Rockhopper. Lets AI tools like Claude, Cursor, and Copilot interact with your Rockhopper workspace — enrolled files, version history, reviews, comments, and cell-level change tracking.

## Prerequisites

- Node.js 20+
- A Rockhopper account with at least one enrolled file
- (Optional) A Personal Access Token — only required for headless / CI / scripted setups

## Authentication

The server supports two ways to sign in. **Browser sign-in (recommended)** is the default — no token to copy and paste. A **Personal Access Token** stays available for headless setups.

### Browser sign-in (recommended)

Nothing to configure — launch the server with no `ROCKHOPPER_TOKEN` set:

```bash
npx @rockhopper-co/mcp-server
```

Until you sign in, the server offers one tool, `sign_in`. Ask your AI tool to sign in to Rockhopper. It calls `sign_in` and shows you a link and a short code, like this:

```
Open this link and approve the request:
https://app.rockhopper.co/device?user_code=ABCD2345

If the page asks for a code, enter: ABCD2345
```

Open the link, sign in to Rockhopper and approve. Rockhopper's tools then appear in your AI tool. If they do not, restart the Rockhopper server in your AI tool: the sign-in is saved in your OS keychain (Keychain on macOS, Credential Manager on Windows, libsecret on Linux), so later launches start signed in.

A sign-in lasts 60 minutes. After that, restart the server and ask your AI tool to sign in again.

> **Linux**: requires `libsecret` to be installed (`apt-get install libsecret-1-dev` on Debian/Ubuntu, `dnf install libsecret` on Fedora). If unavailable, fall back to the PAT path below.

### Personal Access Token (headless / CI)

For non-interactive setups, generate a PAT in the Rockhopper web app under **Settings > Personal Access Tokens** (`read-only` or `read-write` scope) and set it as `ROCKHOPPER_TOKEN`. A PAT takes precedence: when `ROCKHOPPER_TOKEN` is set, the server starts signed in and never offers `sign_in`.

## Setup

### 1. Install

```bash
npm install -g @rockhopper-co/mcp-server
```

Or run directly with npx:

```bash
npx @rockhopper-co/mcp-server
```

### 2. Configure your AI tool

#### Claude Code

Run once:

```bash
claude mcp add --env ROCKHOPPER_API_URL=https://api.rockhopper.co --transport stdio rockhopper -- npx -y @rockhopper-co/mcp-server
```

Or add the JSON block from the Claude Desktop section below to `.mcp.json` at your project root. Claude Code keeps servers added with `claude mcp add` in `~/.claude.json` ([Claude Code MCP docs](https://code.claude.com/docs/en/mcp)).

#### Claude Desktop

Add to `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "rockhopper": {
      "command": "npx",
      "args": ["-y", "@rockhopper-co/mcp-server"],
      "env": {
        "ROCKHOPPER_API_URL": "https://api.rockhopper.co"
      }
    }
  }
}
```

Leave `ROCKHOPPER_TOKEN` out to use browser sign-in (recommended). Set it if you want PAT auth instead.

#### Cursor

Add to `.cursor/mcp.json` in your project:

```json
{
  "mcpServers": {
    "rockhopper": {
      "command": "npx",
      "args": ["-y", "@rockhopper-co/mcp-server"],
      "env": {
        "ROCKHOPPER_API_URL": "https://api.rockhopper.co"
      }
    }
  }
}
```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ROCKHOPPER_TOKEN` | No | — | Personal Access Token (starts with `rh_pat_`). When unset, the server starts with the `sign_in` tool until you sign in through your browser. |
| `ROCKHOPPER_API_URL` | No | `https://api.rockhopper.co` | Rockhopper API base URL |
| `ROCKHOPPER_MCP_LOG_DIR` | No | `~/.rockhopper/mcp-server/` | Directory for the local diagnostic logfile (see below). |
| `ROCKHOPPER_MCP_LOG_DISABLE` | No | — | Set truthy (`1` / `true`) to disable local diagnostic logging entirely. |
| `ROCKHOPPER_MCP_LOG_LEVEL` | No | `info` | Diagnostic log level (`fatal` / `error` / `warn` / `info` / `debug` / `trace` / `silent`). |

## Diagnostic Logging

The server writes a **local diagnostic logfile** to `~/.rockhopper/mcp-server/`
(rotated, size-capped at ~5 MB × 5 files, named `mcp-server.<n>.log`). It
records request latency and the client-side failures the API never sees —
network-unreachable errors, local auth rejections, response schema drift, and
uncaught crashes — so you can hand the file to Rockhopper support when
something misbehaves.

- **Local only.** Nothing is transmitted anywhere — the file stays on your
  machine. There is no remote telemetry.
- **Redacted.** Tokens, the `Authorization` header, request/response bodies,
  tool arguments, and cell data are **never** written. Lines carry only
  event name, HTTP method, URL pathname (no query string), status code,
  duration, tool name, a correlation id, and error type/message.
- **Configurable.** Point it elsewhere with `ROCKHOPPER_MCP_LOG_DIR`, change
  verbosity with `ROCKHOPPER_MCP_LOG_LEVEL`, or turn it off with
  `ROCKHOPPER_MCP_LOG_DISABLE=1`. If the file can't be opened, logging
  silently disables — it never interferes with the server.

## Postman

A starter Postman collection + environment files are available in
`postman/` for gateway smoke testing (`/healthz`, `/mcp initialize`,
`/mcp tools/list`) across local/dev/staging/production.

Regenerate artifacts with:

```bash
npm run generate:postman
```

## Available Tools

| Tool | Description |
|------|-------------|
| `list_files` | List the files tracked in Rockhopper — Excel workbooks, Google Sheets and Smartsheet sheets — with optional search filter |
| `get_file_versions` | Get version history for a specific file |
| `get_file_comments` | Get comments and threaded discussions on a file |
| `get_reviews` | Get review requests for a version or file |
| `get_cell_history` | Get change history for a specific cell across versions |
| `search_files` | Search files **already enrolled** in Rockhopper, by name |
| `search_drive_files` | Find a workbook in the user's own OneDrive, SharePoint, Google Drive or Smartsheet, including files Rockhopper has never seen; returns candidates to confirm with the user before `enroll_file` |
| `get_unattributed_changes` | Get the changes made since the last saved version (cells, paragraphs or shapes) |
| `list_unenrolled_files` | List files Rockhopper has seen for the user that are not enrolled yet |
| `list_erp_links` | List the JD Edwards records a file is linked to, each with its latest known status |
| `search_docs` | Search Rockhopper's published documentation (and marketing pages); each passage carries the URL to cite |
| `get_doc_page` | Read one documentation page, every passage in reading order with its URL |

## Account Link Tools

| Tool | Description |
|------|-------------|
| `connect_microsoft` | Start connecting the user's Microsoft account; returns a sign-in link the user opens |
| `microsoft_link_status` | Check whether a Microsoft account is connected and which one |
| `connect_google` | Start connecting the user's Google account; returns a sign-in link the user opens |
| `google_link_status` | Check whether a Google account is connected and which one |
| `connect_smartsheet` | Start connecting the user's Smartsheet account; returns a sign-in link the user opens |
| `smartsheet_link_status` | Check whether a Smartsheet account is connected, which one, and whether the connection is usable |

## Available Resources

| Resource | URI | Description |
|----------|-----|-------------|
| Enrolled Files | `rockhopper://files` | All enrolled files in workspace |
| File Detail | `rockhopper://files/{fileMsId}` | Details for a specific file |
| File Versions | `rockhopper://files/{fileMsId}/versions` | Version history for a file |
| Version Detail | `rockhopper://versions/{versionId}` | Single version details |
| File Comments | `rockhopper://files/{fileMsId}/comments` | Comments on a file |
| Version Reviews | `rockhopper://versions/{versionId}/reviews` | Reviews for a version |
| Review Detail | `rockhopper://reviews/{reviewId}` | Single review details |
| Team Detail | `rockhopper://teams/{teamId}` | Team details with members |
| Unattributed Changes | `rockhopper://files/{fileMsId}/changes` | Pending changes |

## Available Prompts

| Prompt | Description |
|--------|-------------|
| `summarize-file-changes` | Summarize recent version changes and unattributed edits for a file |
| `pending-reviews` | Show all pending review requests for the latest version of a file |
| `unresolved-comments` | List all unresolved comments on a file for follow-up |
| `file-overview` | Comprehensive overview: versions, comments, reviews, and changes |

## Write Tools (each requires its write capability)

| Tool | Capability | Description |
|------|------------|-------------|
| `add_comment` | `comments:write` | Add a comment to an enrolled file (optionally at a cell, paragraph or shape) |
| `reply_to_comment` | `comments:write` | Reply to an existing comment thread |
| `resolve_comment` | `comments:write` | Mark a comment as resolved (author only) |
| `create_review_request` | `reviews:write` | Request a review on a file version |
| `approve_review` | `reviews:write` | Approve a review request (assigned reviewer only) |
| `cancel_review` | `reviews:write` | Cancel a pending review request (requester only) |
| `create_version` | `versions:write` | Commit uncommitted changes as a new semver version (major/minor/patch) |
| `discard_changes` | `versions:write` | Discard all uncommitted changes, revert to latest committed version |
| `rename_file` | `files:write` | Rename an enrolled file (its display name across Rockhopper) |
| `enroll_file` | `files:write` | Add a file to Rockhopper from its SharePoint, OneDrive, Google Sheets or Google Drive link |
| `link_erp_record` | `files:write` | Link a file to a JD Edwards billing batch, lease, expense participation calculation or property |
| `unlink_erp_record` | `files:write` | Remove a JD Edwards record link from a file (the link stays in its history) |

## Identifiers

Users and teams are named by a **uuid** (`id`) — for example `0198f3a1-2b4c-7d8e-9f01-23456789abcd`. This is the identifier to send as a `reviewerIds` entry on `create_review_request`, and as `{teamId}` in `rockhopper://teams/{teamId}`. Read it from the team resource, where every record carries both an `id` (uuid) and an `internalId` (number).

The legacy numeric `internalId` is **also accepted** for users and teams, and the two spellings can be mixed in one `reviewerIds` array — nothing you have written today stops working. It is accepted until **2027-09-14** and removed after, so migrate to the uuid before then.

Everything else keeps its existing type: `fileMsId` is a string, and version and comment ids stay numeric.

## Development

```bash
# Install dependencies
npm install

# Run in dev mode (auto-restart on changes)
npm run dev

# Build
npm run build

# Run tests
npm test

# Type check
npm run typecheck
```

## Security

- Tokens are scoped to the creating user — the MCP server can only access data the user has permission to see
- `read-only` tokens cannot perform write operations (comments, reviews)
- All API calls go through Rockhopper's existing authorization guards
- Tokens can be revoked instantly from the Settings page
- The MCP server runs locally and communicates with the API over HTTPS

## Architecture

```
AI Tool (Claude/Cursor) <--stdio--> mcp-server <--HTTPS--> Rockhopper API <--> PostgreSQL
```

The MCP server is a thin adapter. It translates MCP tool/resource requests into Rockhopper REST API calls, authenticated with the user's PAT. All authorization is enforced server-side — the MCP server has no direct database access.
