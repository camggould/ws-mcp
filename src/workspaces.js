import fs from 'fs';
import path from 'path';
import os from 'os';
import { createRequire } from 'node:module';
import yaml from 'js-yaml';
import { simpleGit } from 'simple-git';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const WS_MARKER = '.workspace.yaml';
const TABS_FILE = 'tabs.json';
const TABS_HISTORY_FILE = 'tabs-history.jsonl';

/**
 * Load the ws-cli config to find the workspaces root.
 */
export function loadWsConfig() {
  const configPath = path.join(os.homedir(), '.config', 'ws', 'config.json');
  if (!fs.existsSync(configPath)) {
    return { root: path.join(os.homedir(), 'Workspaces') };
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  config.root = (config.root || '~/Workspaces').replace(/^~/, os.homedir());
  return config;
}

/**
 * Recursively find all workspaces under a directory.
 */
export function findAllWorkspaces(rootDir) {
  const workspaces = [];
  if (!fs.existsSync(rootDir)) return workspaces;
  walk(rootDir, rootDir, workspaces);
  return workspaces;
}

function walk(dir, root, results) {
  const markerPath = path.join(dir, WS_MARKER);
  if (fs.existsSync(markerPath)) {
    const meta = yaml.load(fs.readFileSync(markerPath, 'utf-8'));
    results.push({
      name: path.relative(root, dir) || meta?.name || path.basename(dir),
      path: dir,
      meta,
    });
  }

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try { isDir = fs.statSync(entryPath).isDirectory(); } catch { continue; }
    }
    if (!isDir) continue;
    if (entry.name.startsWith('.') && entry.name !== '.ws') continue;
    if (entry.name === 'node_modules') continue;
    walk(entryPath, root, results);
  }
}

/**
 * Get detailed status for a single workspace.
 */
export async function getWorkspaceStatus(wsPath) {
  const meta = readMeta(wsPath);
  if (!meta) return null;

  const status = { meta, path: wsPath };

  // Git status
  try {
    const git = simpleGit(wsPath);
    const isRepo = await git.checkIsRepo();
    if (isRepo) {
      const gitStatus = await git.status();
      status.git = {
        branch: gitStatus.current,
        ahead: gitStatus.ahead,
        behind: gitStatus.behind,
        dirty: !gitStatus.isClean(),
        modified: gitStatus.modified.length,
        untracked: gitStatus.not_added.length,
        staged: gitStatus.staged.length,
      };
    }
  } catch {
    status.git = null;
  }

  // Saved tabs
  const tabs = readTabs(wsPath);
  status.tabs = {
    saved_count: tabs.length,
    urls: tabs.map((t) => t.url),
  };

  // Tab history summary
  const history = readTabsHistory(wsPath);
  status.tab_history = {
    session_count: history.length,
    first_session: history[0]?.timestamp || null,
    last_session: history[history.length - 1]?.timestamp || null,
    total_unique_urls: new Set(history.flatMap((h) => h.tabs.map((t) => t.url))).size,
  };

  // Beads summary
  status.beads = getBeadsSummary(wsPath);

  // Staleness
  const lastOpened = meta.last_opened || meta.created;
  if (lastOpened) {
    const days = Math.floor(
      (Date.now() - new Date(lastOpened).getTime()) / (1000 * 60 * 60 * 24)
    );
    status.days_since_opened = days;
    status.stale = days > 30;
  }

  // Workspace.md content
  const docPath = path.join(wsPath, 'workspace.md');
  if (fs.existsSync(docPath)) {
    status.notes = fs.readFileSync(docPath, 'utf-8');
  }

  return status;
}

/**
 * Build the workspace tree structure.
 */
export function buildTree(rootDir) {
  const workspaces = findAllWorkspaces(rootDir);
  const tree = { name: 'root', children: [] };

  for (const ws of workspaces) {
    const parts = ws.name.split(path.sep);
    let node = tree;
    for (let i = 0; i < parts.length; i++) {
      let child = node.children.find((c) => c.name === parts[i]);
      if (!child) {
        child = { name: parts[i], children: [] };
        node.children.push(child);
      }
      if (i === parts.length - 1) {
        child.meta = ws.meta;
        child.path = ws.path;
      }
      node = child;
    }
  }

  return tree;
}

function readMeta(wsPath) {
  const markerPath = path.join(wsPath, WS_MARKER);
  if (!fs.existsSync(markerPath)) return null;
  return yaml.load(fs.readFileSync(markerPath, 'utf-8'));
}

function readTabs(wsPath) {
  const tabsPath = path.join(wsPath, TABS_FILE);
  if (!fs.existsSync(tabsPath)) return [];
  try { return JSON.parse(fs.readFileSync(tabsPath, 'utf-8')); } catch { return []; }
}

function readTabsHistory(wsPath) {
  const histPath = path.join(wsPath, TABS_HISTORY_FILE);
  if (!fs.existsSync(histPath)) return [];
  return fs.readFileSync(histPath, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

// ─── Beads (task tracker) integration ─────────────────────────────────

const PRIORITY_LABELS = ['critical', 'high', 'normal', 'low', 'trivial'];

function openBeadsDb(wsPath) {
  const dbPath = path.join(wsPath, '.beads', 'beads.db');
  if (!fs.existsSync(dbPath)) return null;
  try {
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

/**
 * Get a beads summary for a workspace (counts by status and priority).
 * Returns null if no beads database exists.
 */
export function getBeadsSummary(wsPath) {
  const db = openBeadsDb(wsPath);
  if (!db) return null;
  try {
    const byStatus = db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM issues
      WHERE deleted_at IS NULL
      GROUP BY status
    `).all();

    const byPriority = db.prepare(`
      SELECT priority, COUNT(*) AS count
      FROM issues
      WHERE deleted_at IS NULL
        AND status IN ('open', 'in_progress', 'blocked')
      GROUP BY priority
    `).all();

    const { total } = db.prepare(`
      SELECT COUNT(*) AS total FROM issues WHERE deleted_at IS NULL
    `).get();

    return {
      total_issues: total,
      by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.count])),
      open_by_priority: Object.fromEntries(
        byPriority.map((r) => [PRIORITY_LABELS[r.priority] ?? r.priority, r.count])
      ),
    };
  } finally {
    db.close();
  }
}

/**
 * List individual beads tasks for a workspace, with optional filters.
 * Returns null if no beads database exists.
 */
export function listBeadsTasks(wsPath, { status, priority, type, label, limit = 50 } = {}) {
  const db = openBeadsDb(wsPath);
  if (!db) return null;

  try {
    const conditions = ['i.deleted_at IS NULL'];
    const params = {};

    if (status) { conditions.push('i.status = @status'); params.status = status; }
    if (priority !== undefined && priority !== null) {
      conditions.push('i.priority = @priority'); params.priority = priority;
    }
    if (type) { conditions.push('i.issue_type = @type'); params.type = type; }

    const WHERE = conditions.join(' AND ');
    params.limit = limit;

    let sql;
    if (label) {
      params.label = label;
      sql = `
        SELECT DISTINCT i.id, i.title, i.description, i.status, i.priority,
               i.issue_type, i.assignee, i.created_at, i.updated_at
        FROM issues i
        JOIN labels l ON l.issue_id = i.id
        WHERE ${WHERE} AND l.label = @label
        ORDER BY i.priority ASC, i.created_at ASC
        LIMIT @limit
      `;
    } else {
      sql = `
        SELECT i.id, i.title, i.description, i.status, i.priority,
               i.issue_type, i.assignee, i.created_at, i.updated_at
        FROM issues i
        WHERE ${WHERE}
        ORDER BY i.priority ASC, i.created_at ASC
        LIMIT @limit
      `;
    }

    const rows = db.prepare(sql).all(params);

    // Batch-fetch labels for returned issues
    let labelMap = {};
    if (rows.length > 0) {
      const placeholders = rows.map(() => '?').join(',');
      const ids = rows.map((r) => r.id);
      const labelRows = db.prepare(
        `SELECT issue_id, label FROM labels WHERE issue_id IN (${placeholders})`
      ).all(...ids);
      for (const lr of labelRows) {
        (labelMap[lr.issue_id] ||= []).push(lr.label);
      }
    }

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description || null,
      status: r.status,
      priority: r.priority,
      priority_label: PRIORITY_LABELS[r.priority] ?? String(r.priority),
      type: r.issue_type,
      assignee: r.assignee || null,
      labels: labelMap[r.id] || [],
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
  } finally {
    db.close();
  }
}

/**
 * Aggregate beads task counts across multiple workspaces.
 */
export function getBeadsAcrossWorkspaces(workspaces) {
  const results = [];
  const aggregate = {
    by_status: {},
    open_by_priority: {},
    total_open: 0,
    workspaces_with_beads: 0,
  };

  for (const ws of workspaces) {
    const db = openBeadsDb(ws.path);
    if (!db) continue;

    try {
      const byStatus = db.prepare(`
        SELECT status, COUNT(*) AS count
        FROM issues WHERE deleted_at IS NULL GROUP BY status
      `).all();

      const byPriority = db.prepare(`
        SELECT priority, COUNT(*) AS count
        FROM issues
        WHERE deleted_at IS NULL AND status IN ('open', 'in_progress', 'blocked')
        GROUP BY priority
      `).all();

      const wsStatusMap = Object.fromEntries(byStatus.map((r) => [r.status, r.count]));
      const wsPriorityMap = Object.fromEntries(
        byPriority.map((r) => [PRIORITY_LABELS[r.priority] ?? r.priority, r.count])
      );
      const openCount =
        (wsStatusMap.open || 0) + (wsStatusMap.in_progress || 0) + (wsStatusMap.blocked || 0);

      results.push({
        workspace: ws.name,
        by_status: wsStatusMap,
        open_by_priority: wsPriorityMap,
        open_total: openCount,
      });

      aggregate.workspaces_with_beads++;
      aggregate.total_open += openCount;
      for (const [k, v] of Object.entries(wsStatusMap)) {
        aggregate.by_status[k] = (aggregate.by_status[k] || 0) + v;
      }
      for (const [k, v] of Object.entries(wsPriorityMap)) {
        aggregate.open_by_priority[k] = (aggregate.open_by_priority[k] || 0) + v;
      }
    } finally {
      db.close();
    }
  }

  results.sort((a, b) => b.open_total - a.open_total);
  return { aggregate, workspaces: results };
}
