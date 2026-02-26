import fs from 'fs';
import path from 'path';
import os from 'os';
import yaml from 'js-yaml';
import { simpleGit } from 'simple-git';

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
  status.has_beads = fs.existsSync(path.join(wsPath, '.beads'));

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
