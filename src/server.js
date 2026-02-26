#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  loadWsConfig,
  findAllWorkspaces,
  getWorkspaceStatus,
  buildTree,
  listBeadsTasks,
  getBeadsAcrossWorkspaces,
} from './workspaces.js';

const server = new McpServer({
  name: 'ws-mcp',
  version: '0.1.0',
});

// ─── Tool: list_workspaces ──────────────────────────────────────────────

server.tool(
  'list_workspaces',
  'List all workspaces with their metadata. Optionally filter by status or staleness.',
  {
    status: z
      .enum(['active', 'paused', 'archived', 'abandoned'])
      .optional()
      .describe('Filter by workspace status'),
    stale_days: z
      .number()
      .optional()
      .describe('Only show workspaces not opened in this many days'),
    tags: z
      .string()
      .optional()
      .describe('Comma-separated tags to filter by (matches any)'),
  },
  async ({ status, stale_days, tags }) => {
    const config = loadWsConfig();
    let workspaces = findAllWorkspaces(config.root);

    if (status) {
      workspaces = workspaces.filter((ws) => ws.meta?.status === status);
    }

    if (stale_days) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - stale_days);
      const cutoffStr = cutoff.toISOString().split('T')[0];
      workspaces = workspaces.filter((ws) => {
        const lastOpened = ws.meta?.last_opened || ws.meta?.created;
        return lastOpened && lastOpened < cutoffStr;
      });
    }

    if (tags) {
      const filterTags = tags.split(',').map((t) => t.trim().toLowerCase());
      workspaces = workspaces.filter((ws) =>
        (ws.meta?.tags || []).some((t) => filterTags.includes(t.toLowerCase()))
      );
    }

    const summary = workspaces.map((ws) => ({
      name: ws.name,
      status: ws.meta?.status || 'unknown',
      last_opened: ws.meta?.last_opened || 'never',
      created: ws.meta?.created,
      tags: ws.meta?.tags || [],
      path: ws.path,
    }));

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(summary, null, 2),
        },
      ],
    };
  }
);

// ─── Tool: get_workspace ────────────────────────────────────────────────

server.tool(
  'get_workspace',
  'Get detailed status of a specific workspace including git status, saved tabs, tab history summary, notes, and staleness.',
  {
    name: z
      .string()
      .describe(
        'Workspace name (e.g., "my-project" or "parent/child" for sub-workspaces)'
      ),
  },
  async ({ name }) => {
    const config = loadWsConfig();
    const allWs = findAllWorkspaces(config.root);
    const ws = allWs.find(
      (w) => w.name === name || w.name.endsWith('/' + name)
    );

    if (!ws) {
      return {
        content: [
          {
            type: 'text',
            text: `Workspace "${name}" not found. Use list_workspaces to see available workspaces.`,
          },
        ],
      };
    }

    const status = await getWorkspaceStatus(ws.path);

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(status, null, 2),
        },
      ],
    };
  }
);

// ─── Tool: get_workspace_tree ───────────────────────────────────────────

server.tool(
  'get_workspace_tree',
  'Get the full workspace hierarchy as a tree structure. Shows parent-child relationships between workspaces.',
  {},
  async () => {
    const config = loadWsConfig();
    const tree = buildTree(config.root);

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(tree, null, 2),
        },
      ],
    };
  }
);

// ─── Tool: find_stale_workspaces ────────────────────────────────────────

server.tool(
  'find_stale_workspaces',
  'Find workspaces that have not been opened recently. Useful for identifying abandoned or forgotten projects.',
  {
    days: z
      .number()
      .default(14)
      .describe('Number of days without activity to consider stale (default: 14)'),
  },
  async ({ days }) => {
    const config = loadWsConfig();
    const allWs = findAllWorkspaces(config.root);

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffStr = cutoff.toISOString().split('T')[0];

    const stale = [];
    for (const ws of allWs) {
      const lastOpened = ws.meta?.last_opened || ws.meta?.created;
      if (!lastOpened || lastOpened >= cutoffStr) continue;

      const daysSince = Math.floor(
        (Date.now() - new Date(lastOpened).getTime()) / (1000 * 60 * 60 * 24)
      );

      stale.push({
        name: ws.name,
        status: ws.meta?.status,
        last_opened: lastOpened,
        days_since: daysSince,
        tags: ws.meta?.tags || [],
      });
    }

    stale.sort((a, b) => b.days_since - a.days_since);

    return {
      content: [
        {
          type: 'text',
          text:
            stale.length > 0
              ? JSON.stringify(stale, null, 2)
              : `No workspaces stale for ${days}+ days.`,
        },
      ],
    };
  }
);

// ─── Tool: search_workspaces ────────────────────────────────────────────

server.tool(
  'search_workspaces',
  'Search across all workspace metadata, notes, and tab history for a query string. Searches workspace names, tags, workspace.md content, and saved tab titles/URLs.',
  {
    query: z.string().describe('Search query (case-insensitive substring match)'),
  },
  async ({ query }) => {
    const config = loadWsConfig();
    const allWs = findAllWorkspaces(config.root);
    const q = query.toLowerCase();
    const results = [];

    for (const ws of allWs) {
      const matches = [];

      // Search name
      if (ws.name.toLowerCase().includes(q)) {
        matches.push({ field: 'name', value: ws.name });
      }

      // Search tags
      for (const tag of ws.meta?.tags || []) {
        if (tag.toLowerCase().includes(q)) {
          matches.push({ field: 'tag', value: tag });
        }
      }

      // Search notes
      const status = await getWorkspaceStatus(ws.path);
      if (status?.notes?.toLowerCase().includes(q)) {
        // Extract matching line for context
        const lines = status.notes.split('\n');
        const matchingLines = lines
          .filter((l) => l.toLowerCase().includes(q))
          .slice(0, 3);
        matches.push({
          field: 'notes',
          value: matchingLines.join('\n'),
        });
      }

      // Search saved tabs
      if (status?.tabs?.urls) {
        for (const url of status.tabs.urls) {
          if (url.toLowerCase().includes(q)) {
            matches.push({ field: 'tab_url', value: url });
          }
        }
      }

      if (matches.length > 0) {
        results.push({
          workspace: ws.name,
          status: ws.meta?.status,
          matches,
        });
      }
    }

    return {
      content: [
        {
          type: 'text',
          text:
            results.length > 0
              ? JSON.stringify(results, null, 2)
              : `No results for "${query}".`,
        },
      ],
    };
  }
);

// ─── Tool: summarize_all ────────────────────────────────────────────────

server.tool(
  'summarize_all',
  'Get a high-level summary of all workspaces: counts by status, stale projects, recent activity. Designed for asking "where do things stand across all my projects?"',
  {},
  async () => {
    const config = loadWsConfig();
    const allWs = findAllWorkspaces(config.root);

    const byStatus = {};
    const stale = [];
    const recent = [];
    const now = Date.now();

    for (const ws of allWs) {
      const status = ws.meta?.status || 'unknown';
      byStatus[status] = (byStatus[status] || 0) + 1;

      const lastOpened = ws.meta?.last_opened || ws.meta?.created;
      if (lastOpened) {
        const daysSince = Math.floor(
          (now - new Date(lastOpened).getTime()) / (1000 * 60 * 60 * 24)
        );

        if (daysSince > 30) {
          stale.push({ name: ws.name, days: daysSince, status });
        }
        if (daysSince <= 7) {
          recent.push({ name: ws.name, days: daysSince, status });
        }
      }
    }

    stale.sort((a, b) => b.days - a.days);
    recent.sort((a, b) => a.days - b.days);

    const summary = {
      total_workspaces: allWs.length,
      by_status: byStatus,
      recently_active: recent,
      stale_30_plus_days: stale,
    };

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(summary, null, 2),
        },
      ],
    };
  }
);

// ─── Tool: list_beads ──────────────────────────────────────────────────

server.tool(
  'list_beads',
  'List tasks from a workspace\'s beads issue tracker. Supports filtering by status, priority, type, and label. Returns tasks sorted by priority then creation date.',
  {
    workspace: z
      .string()
      .describe('Workspace name (e.g. "ws/mcp" or "betterlife")'),
    status: z
      .enum(['open', 'in_progress', 'blocked', 'closed'])
      .optional()
      .describe('Filter by issue status'),
    priority: z
      .number()
      .int()
      .min(0)
      .max(4)
      .optional()
      .describe('Filter by priority: 0=critical, 1=high, 2=normal, 3=low, 4=trivial'),
    type: z
      .enum(['bug', 'feature', 'task', 'epic', 'chore'])
      .optional()
      .describe('Filter by issue type'),
    label: z
      .string()
      .optional()
      .describe('Filter by label (exact match)'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .default(50)
      .describe('Maximum number of issues to return (default: 50)'),
  },
  async ({ workspace, status, priority, type, label, limit }) => {
    const config = loadWsConfig();
    const allWs = findAllWorkspaces(config.root);
    const ws = allWs.find(
      (w) => w.name === workspace || w.name.endsWith('/' + workspace)
    );

    if (!ws) {
      return {
        content: [
          {
            type: 'text',
            text: `Workspace "${workspace}" not found. Use list_workspaces to see available workspaces.`,
          },
        ],
      };
    }

    const tasks = listBeadsTasks(ws.path, { status, priority, type, label, limit });

    if (tasks === null) {
      return {
        content: [
          {
            type: 'text',
            text: `Workspace "${workspace}" does not have a beads task tracker.`,
          },
        ],
      };
    }

    return {
      content: [
        {
          type: 'text',
          text:
            tasks.length > 0
              ? JSON.stringify(
                  { workspace: ws.name, count: tasks.length, issues: tasks },
                  null,
                  2
                )
              : `No issues found matching filters in workspace "${workspace}".`,
        },
      ],
    };
  }
);

// ─── Tool: get_beads_across_workspaces ─────────────────────────────────

server.tool(
  'get_beads_across_workspaces',
  'Aggregate beads task counts across multiple workspaces. Shows per-workspace breakdown and totals. Scope to a parent prefix (e.g. "ws" for ws/* workspaces) or omit for all.',
  {
    parent: z
      .string()
      .optional()
      .describe(
        'Only include workspaces under this parent prefix (e.g. "ws"). Omit for all workspaces.'
      ),
    status: z
      .enum(['open', 'in_progress', 'blocked', 'closed'])
      .optional()
      .describe(
        'Only show workspaces that have at least one issue with this status'
      ),
  },
  async ({ parent, status }) => {
    const config = loadWsConfig();
    let allWs = findAllWorkspaces(config.root);

    if (parent) {
      const prefix = parent.endsWith('/') ? parent : parent + '/';
      allWs = allWs.filter(
        (w) => w.name === parent || w.name.startsWith(prefix)
      );

      if (allWs.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: `No workspaces found under parent "${parent}".`,
            },
          ],
        };
      }
    }

    const result = getBeadsAcrossWorkspaces(allWs);

    if (result.aggregate.workspaces_with_beads === 0) {
      return {
        content: [
          {
            type: 'text',
            text: parent
              ? `No workspaces under "${parent}" have a beads task tracker.`
              : 'No workspaces have a beads task tracker.',
          },
        ],
      };
    }

    if (status) {
      result.workspaces = result.workspaces.filter(
        (w) => (w.by_status[status] || 0) > 0
      );
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ─── Start server ───────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('ws-mcp server error:', err);
  process.exit(1);
});
