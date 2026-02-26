# ws-mcp

An [MCP](https://modelcontextprotocol.io/) server that gives LLMs full visibility into your [ws-cli](https://github.com/camggould/ws-cli) workspace tree.

Ask your AI assistant things like:

- *"What projects have I abandoned? Summarize where I left off on each one."*
- *"Which workspaces have uncommitted git changes?"*
- *"Find everything I was working on related to authentication."*

The server traverses your workspace tree, reads metadata, checks git status, parses saved browser tabs, and exposes it all through MCP tools — no database, no state of its own.

## Prerequisites

- **Node.js** >= 18
- **[ws-cli](https://github.com/camggould/ws-cli)** installed and configured (provides the workspace tree that this server reads)

## Installation

```bash
git clone https://github.com/camggould/ws-mcp.git
cd ws-mcp
npm install
```

## Registering with an MCP Client

### Claude Code (per-project)

Add a `.mcp.json` file to any project directory:

```json
{
  "mcpServers": {
    "ws-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/ws-mcp/src/server.js"]
    }
  }
}
```

### Claude Code (global)

```bash
claude mcp add --global ws-mcp node /absolute/path/to/ws-mcp/src/server.js
```

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "ws-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/ws-mcp/src/server.js"]
    }
  }
}
```

### Any MCP-compatible client

ws-mcp uses **stdio transport** — pipe stdin/stdout to `node src/server.js`.

## Tools

### `list_workspaces`

List all workspaces with metadata. Filter by status, staleness, or tags.

| Parameter | Type | Description |
|---|---|---|
| `status` | `string` | Filter by status: `active`, `paused`, `archived`, `abandoned` |
| `stale_days` | `number` | Only show workspaces not opened in this many days |
| `tags` | `string` | Comma-separated tags to filter by (matches any) |

```
list_workspaces({})
list_workspaces({ status: "active" })
list_workspaces({ stale_days: 30, tags: "coding,research" })
```

**Returns:** Array of `{ name, status, last_opened, created, tags, path }`.

---

### `get_workspace`

Deep-dive into a single workspace. Returns everything the server knows.

| Parameter | Type | Description |
|---|---|---|
| `name` | `string` | Workspace name (e.g. `"my-project"` or `"parent/child"`) |

```
get_workspace({ name: "ws/cli" })
```

**Returns:**
- **meta** — status, tags, created/last opened dates
- **git** — branch, dirty/clean, ahead/behind remote, modified/untracked/staged file counts
- **tabs** — saved browser tabs from last session (count + URLs)
- **tab_history** — session count, first/last session timestamps, unique URL count across all sessions
- **has_beads** — whether the workspace has a beads task tracker
- **days_since_opened** / **stale** — staleness indicator (stale = 30+ days)
- **notes** — full `workspace.md` content

---

### `get_workspace_tree`

Full parent-child hierarchy as a nested JSON tree. No parameters.

```
get_workspace_tree({})
```

**Returns:** Nested tree with `{ name, children[], meta?, path? }` at each node.

---

### `find_stale_workspaces`

Identify workspaces you may have forgotten about, sorted by most stale first.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `days` | `number` | `14` | Days without activity to consider stale |

```
find_stale_workspaces({ days: 7 })
```

**Returns:** Array of `{ name, status, last_opened, days_since, tags }`.

---

### `search_workspaces`

Full-text search across workspace names, tags, `workspace.md` notes, and saved tab URLs.

| Parameter | Type | Description |
|---|---|---|
| `query` | `string` | Search query (case-insensitive substring match) |

```
search_workspaces({ query: "authentication" })
```

**Returns:** Array of `{ workspace, status, matches[] }` where each match includes the field name and matching value/context.

---

### `summarize_all`

High-level dashboard across all workspaces. No parameters.

```
summarize_all({})
```

**Returns:**
- **total_workspaces** — count
- **by_status** — breakdown (`{ active: 3, paused: 1, ... }`)
- **recently_active** — workspaces opened in the last 7 days
- **stale_30_plus_days** — workspaces untouched for 30+ days

## How It Works

```
┌──────────────┐     stdio      ┌──────────┐     reads      ┌──────────────────┐
│  MCP Client  │ ◄────────────► │  ws-mcp  │ ──────────────► │  ~/Workspaces/   │
│  (Claude,    │   JSON-RPC     │  server  │                 │  .workspace.yaml │
│   Cursor,    │                │          │                 │  tabs.json       │
│   etc.)      │                │          │                 │  tabs-history.jsonl│
└──────────────┘                └──────────┘                 │  workspace.md    │
                                     │                       │  .git/           │
                                     ▼                       └──────────────────┘
                              ~/.config/ws/
                              config.json
```

1. Reads `~/.config/ws/config.json` to find the workspaces root (defaults to `~/Workspaces`)
2. Recursively walks the directory tree, following symlinks, looking for `.workspace.yaml` marker files
3. Parses workspace metadata (YAML), saved tabs (`tabs.json`), tab history (`tabs-history.jsonl`), and notes (`workspace.md`)
4. Runs `git status` on workspaces that are git repos (via [simple-git](https://github.com/steveukx/git-js))
5. Exposes everything through MCP tools over stdio transport

The server is stateless — it reads directly from the filesystem that ws-cli manages. No database, no cache, no background processes.

## Development

```bash
# Run with auto-reload on file changes
npm run dev

# Run directly
npm start
```

## Dependencies

| Package | Purpose |
|---|---|
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) | MCP server framework |
| [simple-git](https://github.com/steveukx/git-js) | Git status checks |
| [js-yaml](https://github.com/nodeca/js-yaml) | Workspace metadata parsing |
| [fast-glob](https://github.com/mrmlnc/fast-glob) | File pattern matching |
| [zod](https://github.com/colinhacks/zod) | Tool parameter validation |

## Related

- **[ws-cli](https://github.com/camggould/ws-cli)** — the CLI tool that creates and manages the workspace tree this server reads

## License

MIT
