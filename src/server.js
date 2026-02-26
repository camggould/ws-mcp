#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  loadWsConfig,
  findAllWorkspaces,
  getWorkspaceStatus,
  buildTree,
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

// ─── Start server ───────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('ws-mcp server error:', err);
  process.exit(1);
});
