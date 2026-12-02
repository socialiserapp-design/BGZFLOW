import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeOwnedFile } from '../../hooks/lib/owned-path.mjs';
import { readBoard, renderProject } from './board.mjs';
import { lintOrchestratorBoard } from './orchestrator-linter.mjs';
import { mirrorTrackerToUserFolder, ensureTrackerServerRunning, buildTrackerHttpUrl } from './tracker-server.mjs';

const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;

function safeStatMtime(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function effectiveRenderedMtime(tracker) {
  if (!tracker?.root || !tracker?.name) return tracker?.mtimeMs || 0;
  const base = path.basename(tracker.name, path.extname(tracker.name));
  const generatedPath = path.join(tracker.root, '.bgzflow', `${base}.generated.html`);
  return Math.max(tracker.mtimeMs || 0, safeStatMtime(generatedPath));
}

/**
 * Resolve the canonical project tracker file, URI, and plain-English markdown link.
 */
export function resolveCanonicalTracker(projectRoot) {
  if (!nonEmpty(projectRoot)) {
    return { name: 'TRACKER.html', filePath: '', fileUri: '', httpUrl: '', markdownLink: '', exists: false, mtimeMs: 0, hasBoard: false };
  }
  let root = '';
  try {
    root = fs.realpathSync.native(projectRoot);
  } catch {
    root = path.resolve(projectRoot);
  }
  const boardFile = path.join(root, '.bgzflow', 'board.json');
  const hasBoard = fs.existsSync(boardFile);
  const board = hasBoard ? readBoard(root) : null;
  const rawName = nonEmpty(board?.primaryTracker) ? board.primaryTracker.trim().replace(/\\/g, '/') : 'TRACKER.html';
  const name = path.basename(rawName) || 'TRACKER.html';
  const filePath = path.join(root, name);
  const exists = fs.existsSync(filePath);
  const mtimeMs = exists ? safeStatMtime(filePath) : 0;
  const fileUri = pathToFileURL(filePath).href;
  const httpUrl = buildTrackerHttpUrl(filePath);
  const markdownLink = `[Open Live Project Tracker](${httpUrl})`;
  return { root, name, filePath, fileUri, httpUrl, markdownLink, exists, mtimeMs, hasBoard };
}

function updateBoardTimestamp(boardPath) {
  try {
    const raw = fs.readFileSync(boardPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      parsed.updatedAt = new Date().toISOString();
      writeOwnedFile(boardPath, JSON.stringify(parsed, null, 2) + '\n');
    }
  } catch {
    // Keep existing board.json if partially written or non-object.
  }
}

/**
 * Automatically refresh board.updatedAt, re-render the canonical HTML tracker, mirror to iCloud, and ensure tracker server.
 */
export function autoRefreshTrackerOnEvent(projectRoot, { force = false } = {}) {
  const tracker = resolveCanonicalTracker(projectRoot);
  if (!tracker.hasBoard) {
    return { updated: false, skipped: true, reason: 'no-board', tracker };
  }
  const boardPath = path.join(tracker.root, '.bgzflow', 'board.json');
  const jobsPath = path.join(tracker.root, '.bgzflow', 'jobs.json');
  const newestDataMs = Math.max(safeStatMtime(boardPath), safeStatMtime(jobsPath));
  const stale = !tracker.exists || newestDataMs > effectiveRenderedMtime(tracker);
  if (!force && !stale) {
    mirrorTrackerToUserFolder(tracker);
    ensureTrackerServerRunning();
    return { updated: false, skipped: true, reason: 'fresh', tracker };
  }
  updateBoardTimestamp(boardPath);
  try {
    const rendered = renderProject(tracker.root, { out: tracker.name });
    const refreshed = resolveCanonicalTracker(tracker.root);
    mirrorTrackerToUserFolder(refreshed);
    ensureTrackerServerRunning();
    return {
      updated: Boolean(rendered?.ok),
      preservedCustomHtml: Boolean(rendered?.preservedCustomHtml),
      tracker: refreshed,
      error: rendered?.ok ? null : 'render-failed',
    };
  } catch (error) {
    return { updated: false, tracker, error: error?.message || 'render-error' };
  }
}

function isMatchingTrackerHref(rawHref, targetName, encodedName) {
  const href = String(rawHref || '').trim().toLowerCase();
  let decoded = href;
  try { decoded = decodeURIComponent(href); } catch { /* keep raw */ }
  const isLocalServer = /^http:\/\/(?:127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+):\d+(?:\/|$)/i.test(href);
  if (isLocalServer) {
    return decoded.endsWith('/' + targetName)
      || decoded.endsWith('\\' + targetName)
      || decoded.includes('/view?path=')
      || decoded.endsWith('-tracker.html');
  }
  return href.endsWith('/' + targetName)
    || href.endsWith('/' + encodedName)
    || decoded.endsWith('/' + targetName)
    || decoded.endsWith('\\' + targetName);
}

/**
 * Check whether an assistant reply contains a clickable markdown link to the canonical tracker.
 */
export function replyHasTrackerLink(assistantText = '', tracker = null) {
  if (typeof assistantText !== 'string' || !assistantText.trim()) return false;
  const targetName = (tracker?.name || 'TRACKER.html').toLowerCase();
  const encodedName = encodeURIComponent(tracker?.name || 'TRACKER.html').toLowerCase();
  const links = assistantText.matchAll(/\[[^\]\r\n]{1,200}\]\(\s*((?:file:\/\/\/|https?:\/\/)[^)\r\n]{1,1000})\)/gi);
  for (const match of links) {
    if (isMatchingTrackerHref(match[1], targetName, encodedName)) return true;
  }
  return false;
}

function refreshIfTrackerStale(projectRoot, orchState) {
  const tracker = resolveCanonicalTracker(projectRoot);
  if (!tracker.hasBoard) return tracker;
  const lastWorkMs = typeof orchState.lastWorkAt === 'string' ? Date.parse(orchState.lastWorkAt) : 0;
  const boardMs = tracker.root ? safeStatMtime(path.join(tracker.root, '.bgzflow', 'board.json')) : 0;
  const jobsMs = tracker.root ? safeStatMtime(path.join(tracker.root, '.bgzflow', 'jobs.json')) : 0;
  const trackerMtime = effectiveRenderedMtime(tracker);
  const staleByWork = Number.isFinite(lastWorkMs) && lastWorkMs > 0 && trackerMtime < lastWorkMs;
  const staleByData = Math.max(boardMs, jobsMs) > trackerMtime;
  if (!tracker.exists || staleByWork || staleByData) {
    autoRefreshTrackerOnEvent(tracker.root, { force: true });
    return resolveCanonicalTracker(tracker.root);
  }
  return tracker;
}

function safeLintTracker(root) {
  try {
    return lintOrchestratorBoard(root);
  } catch {
    return { ok: true, errors: [] };
  }
}

function failTrackerStop(code, tracker, reason) {
  return { ok: false, codes: [code], tracker, reason };
}

/**
 * Enforce compulsory tracker freshness, lint health, and clickable reply link on orchestrator Stop.
 */
export function checkTrackerComplianceOnStop({ projectRoot, orchState, assistantText = '', turnKey = '' } = {}) {
  if (!orchState?.enabled || !orchState.workObservedThisTurn) return { ok: true, bypassed: true, codes: [] };
  if (turnKey && orchState.lastTrackerGateTurnKey === turnKey) return { ok: true, bypassed: true, codes: [] };

  const tracker = refreshIfTrackerStale(projectRoot, orchState);
  if (!tracker.hasBoard && !tracker.exists) {
    return failTrackerStop('TRACKER_MISSING', tracker, `Compulsory tracker check: initialize the project board before finishing (bgz board init) and include ${tracker.markdownLink} in your reply.`);
  }
  if (!tracker.exists) {
    return failTrackerStop('TRACKER_MISSING', tracker, `Compulsory tracker check: render the project tracker (bgz board render) and include ${tracker.markdownLink} in your reply.`);
  }
  const lint = safeLintTracker(tracker.root);
  if (lint.errors?.length) {
    const summary = lint.errors.slice(0, 2).map(e => `${e.code}: ${e.message}`).join(' ');
    return failTrackerStop('TRACKER_LINT_ERROR', tracker, `Compulsory tracker check: fix tracker health errors (${summary}) and include ${tracker.markdownLink} in your reply.`);
  }
  if (!replyHasTrackerLink(assistantText, tracker)) {
    return failTrackerStop('TRACKER_LINK_MISSING', tracker, `Compulsory tracker check: include the clickable project tracker link in your reply: ${tracker.markdownLink}`);
  }
  return { ok: true, bypassed: false, codes: [], tracker };
}
