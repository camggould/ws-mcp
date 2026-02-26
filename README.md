# ws-mcp

MCP server that exposes your [ws-cli](https://github.com/camggould/ws-cli) workspace tree to LLMs.

Ask an AI: *"What projects have I abandoned? Summarize where I left off on each one."* — and it can traverse your full workspace tree, check git status, read your notes, and give you an answer.

## Setup

```bash
cd ws-mcp
npm install
```

### Register with Claude Code

Add to your Claude Code MCP config (`~/.claude/claude_desktop_config.json` or via `claude mcp add`):

```json
{
  "mcpServers": {
    "ws-mcp": {
      "command": "node",
      "args": ["/path/to/ws-mcp/src/server.js"]
    }
  }
}
```

## Tools

### list_workspaces

List all workspaces with metadata. Filter by status, staleness, or tags.

```
list_workspaces({ status: "paused", tags: "coding" })
```

### get_workspace

Deep-dive into a single workspace. Returns:
- Workspace metadata (status, tags, created/last opened dates)
- Git status (branch, dirty/clean, ahead/behind, modified/untracked counts)
- Saved browser tabs from last session
- Tab history summary (session count, unique URLs across all sessions)
- Full workspace.md notes
- Staleness indicator

```
get_workspace({ name: "ws/cli" })
```

### get_workspace_tree

Full parent-child hierarchy of all workspaces as a nested JSON tree.

```
get_workspace_tree({})
```

### find_stale_workspaces

Find workspaces not opened in N days, sorted by most stale first.

```
find_stale_workspaces({ days: 14 })
```

### search_workspaces

Full-text search across workspace names, tags, notes, and saved tab URLs.

```
search_workspaces({ query: "authentication" })
```

### summarize_all

High-level dashboard: total workspace count, breakdown by status, recently active projects, and stale projects (30+ days).

```
summarize_all({})
```

## How It Works

The server reads the same `~/.config/ws/config.json` that `ws-cli` uses to find your workspaces root directory. It then:

1. Recursively walks the directory tree looking for `.workspace.yaml` marker files
2. Parses workspace metadata (YAML), tab state (JSON/JSONL), and notes (Markdown)
3. Runs `git status` on workspaces that are git repos
4. Exposes everything through MCP tools that LLMs can call

No database, no state of its own — it reads directly from the filesystem that `ws-cli` manages.

## License

MIT
