#!/usr/bin/env node

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_FILE_BYTES = 1048576;
export const MAX_CACHE_FILES = 100;
export const MAX_DIFF_LINES_PER_FILE = 200;
export const MAX_DIFF_BYTES_PER_FILE = 8192;
export const MAX_PROMPT_BYTES = 20480;
export const MAX_DETAILED_FILES = 15;
export const CONTEXT_LINES = 3;

export const MODIFIED_MESSAGE =
  'File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.';

const DETECTED_HEADER = (filePath) =>
  `Note: ${filePath} changed on disk since you last read it. That's usually deliberate, so take it as the current state rather than reverting it; if the change looks wrong, say so rather than undoing it yourself — otherwise no need to call it out. Here are the relevant changes (shown with line numbers):`;

const SIGNIFICANT_MESSAGE = (filePath, added, removed) =>
  `Note: ${filePath} changed on disk significantly (+${added}/-${removed} lines). Read it again before relying on its contents.`;

const LARGE_MESSAGE = (filePath) =>
  `Note: ${filePath} changed on disk and is larger than 1 MB. Read it again before relying on its contents.`;

const DELETED_MESSAGE = (filePath) =>
  `Note: ${filePath} was deleted on disk since you last read it.`;

const OMITTED_SUFFIX = '(changed on disk, diff omitted due to context budget)';

const UNESCAPE_REGEX = /\\([ \t()[\]{};|*?$`'"#&<>!~,])/g;
const URL_CHAR_REGEX = /[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;

function unescapeShellSpecials(value) {
  return value.replace(UNESCAPE_REGEX, '$1');
}

export function parseAtMentions(prompt) {
  if (typeof prompt !== 'string' || prompt.length === 0) return [];
  const mentions = [];
  const seen = new Set();
  let currentIndex = 0;

  while (currentIndex < prompt.length) {
    let atIndex = -1;
    let searchIndex = currentIndex;
    while (searchIndex < prompt.length) {
      if (
        prompt[searchIndex] === '@' &&
        (searchIndex === 0 || prompt[searchIndex - 1] !== '\\')
      ) {
        atIndex = searchIndex;
        break;
      }
      searchIndex += 1;
    }
    if (atIndex === -1) break;

    const isUrlRef = /^https?:\/\//i.test(prompt.slice(atIndex + 1));
    let pathEndIndex = atIndex + 1;
    let inEscape = false;
    while (pathEndIndex < prompt.length) {
      const char = prompt[pathEndIndex];
      if (inEscape) {
        inEscape = false;
      } else if (char === '\\') {
        inEscape = true;
      } else if (isUrlRef) {
        if (URL_CHAR_REGEX.test(char)) break;
      } else if (/[,\s;!?()[\]{}]/.test(char)) {
        break;
      } else if (char === '.') {
        const nextChar =
          pathEndIndex + 1 < prompt.length ? prompt[pathEndIndex + 1] : '';
        if (nextChar === '' || /\s/.test(nextChar)) break;
      }
      pathEndIndex += 1;
    }

    let rawAtPath = prompt.slice(atIndex, pathEndIndex);
    if (isUrlRef) {
      const trimmed = rawAtPath.replace(/[.,;:!?]+$/, '');
      pathEndIndex = atIndex + trimmed.length;
      rawAtPath = trimmed;
    }
    currentIndex = pathEndIndex;

    if (isUrlRef || rawAtPath === '@') continue;
    let pathName = rawAtPath.slice(1);
    if (process.platform !== 'win32') {
      pathName = unescapeShellSpecials(pathName);
    }
    if (!pathName) continue;
    if (/^(ext:|session:|mcp:)/i.test(pathName)) continue;
    if (!seen.has(pathName)) {
      seen.add(pathName);
      mentions.push(pathName);
    }
  }
  return mentions;
}

export function extractPatchPaths(patchText) {
  if (typeof patchText !== 'string' || patchText.length === 0) return [];
  const paths = [];
  const seen = new Set();
  for (const rawLine of patchText.split(/\r?\n/)) {
    const match =
      /^\*\*\* (?:Update|Add|Delete) File: (.+)$/.exec(rawLine) ??
      /^\*\*\* Move to: (.+)$/.exec(rawLine);
    const rawPath = match ? match[1].trim() : '';
    if (!rawPath || seen.has(rawPath)) continue;
    seen.add(rawPath);
    paths.push(rawPath);
  }
  return paths;
}

function tokenizeSimpleCommand(command) {
  const tokens = [];
  let current = '';
  let tokenStarted = false;
  let quote = null;

  for (let i = 0; i < command.length; i += 1) {
    const char = command[i];
    if (quote === "'") {
      if (char === "'") {
        quote = null;
      } else {
        current += char;
      }
      tokenStarted = true;
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
        tokenStarted = true;
        continue;
      }
      if (char === '\\') {
        const next = command[i + 1];
        if (next === undefined) return null;
        if ('"\\$`'.includes(next)) {
          current += next;
          i += 1;
        } else {
          current += char;
        }
        tokenStarted = true;
        continue;
      }
      if (char === '$' || char === '`') return null;
      current += char;
      tokenStarted = true;
      continue;
    }
    if (char === '\\') {
      const next = command[i + 1];
      if (next === undefined) return null;
      current += next;
      i += 1;
      tokenStarted = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      tokenStarted = true;
      continue;
    }
    if (char === ' ' || char === '\t') {
      if (tokenStarted) {
        tokens.push(current);
        current = '';
        tokenStarted = false;
      }
      continue;
    }
    if (/[;&|<>()\n\r`$#]/.test(char)) return null;
    if ('*?[]{}'.includes(char)) return null;
    current += char;
    tokenStarted = true;
  }

  if (quote !== null) return null;
  if (tokenStarted) tokens.push(current);
  return tokens;
}

function parseCatArgs(args) {
  const files = [];
  let endOfOptions = false;
  for (const token of args) {
    if (!endOfOptions && token === '--') {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && token.length > 1 && token.startsWith('-')) continue;
    if (token === '-' || token.length === 0) continue;
    files.push(token);
  }
  return files;
}

function parseHeadTailArgs(args) {
  const files = [];
  let endOfOptions = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (!endOfOptions && token === '--') {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && token.startsWith('-') && token !== '-') {
      if (/^-\d+$/.test(token)) continue;
      if (
        ['-n', '-c', '--lines', '--bytes', '-s', '--sleep-interval'].includes(
          token,
        )
      ) {
        i += 1;
        continue;
      }
      continue;
    }
    if (token !== '-' && token.length > 0) files.push(token);
  }
  return files;
}

function parseSedArgs(args) {
  let sawQuiet = false;
  let sawScript = false;
  let endOfOptions = false;
  const files = [];

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (!endOfOptions && token === '--') {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && token.startsWith('--')) {
      if (token === '--quiet' || token === '--silent') {
        sawQuiet = true;
        continue;
      }
      if (
        token === '--regexp-extended' ||
        token === '--unbuffered' ||
        token === '--separate'
      ) {
        continue;
      }
      if (token === '--expression') {
        if (i + 1 >= args.length) return [];
        i += 1;
        sawScript = true;
        continue;
      }
      if (token.startsWith('--expression=')) {
        sawScript = true;
        continue;
      }
      return [];
    }
    if (!endOfOptions && token.startsWith('-') && token.length > 1) {
      for (let j = 1; j < token.length; j += 1) {
        const flag = token[j];
        if (flag === 'n') {
          sawQuiet = true;
        } else if (flag === 'i' || flag === 'f') {
          return [];
        } else if (flag === 'r' || flag === 'E' || flag === 'u' || flag === 's' || flag === 'z') {
          // Flags without an argument.
        } else if (flag === 'e') {
          const rest = token.slice(j + 1);
          if (rest.length > 0) {
            sawScript = true;
          } else {
            if (i + 1 >= args.length) return [];
            i += 1;
            sawScript = true;
          }
          break;
        } else if (flag === 'l') {
          const rest = token.slice(j + 1);
          if (rest.length === 0) {
            if (i + 1 >= args.length) return [];
            i += 1;
          }
          break;
        } else {
          return [];
        }
      }
      continue;
    }
    if (!sawScript) {
      sawScript = true;
      continue;
    }
    if (token !== '-' && token.length > 0) files.push(token);
  }

  return sawQuiet ? files : [];
}

export function parseShellReadPaths(command) {
  if (typeof command !== 'string' || command.trim().length === 0) return [];
  const tokens = tokenizeSimpleCommand(command.trim());
  if (!tokens || tokens.length === 0) return [];
  const commandName = path.posix.basename(tokens[0]);
  let files;
  if (commandName === 'cat') {
    files = parseCatArgs(tokens.slice(1));
  } else if (commandName === 'head' || commandName === 'tail') {
    files = parseHeadTailArgs(tokens.slice(1));
  } else if (commandName === 'sed') {
    files = parseSedArgs(tokens.slice(1));
  } else {
    return [];
  }
  return [...new Set(files.filter((file) => file.length > 0 && !file.startsWith('-')))];
}

export function normalizeText(text) {
  return String(text).replace(/\r\n/g, '\n');
}

export function splitLines(text) {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function getStatePath(sessionId) {
  const safeSessionId = String(sessionId ?? 'unknown').replace(
    /[\\/\0]/g,
    '_',
  );
  return path.join(
    os.tmpdir(),
    `codex-diff-reminder-${safeSessionId}.json`,
  );
}

async function readState(statePath) {
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    if (!raw.trim()) return { files: {} };
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.files &&
      typeof parsed.files === 'object' &&
      !Array.isArray(parsed.files)
    ) {
      return { files: parsed.files };
    }
  } catch {
    // Missing, unreadable or corrupt state is treated as empty.
  }
  return { files: {} };
}

async function writeState(statePath, state) {
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  const serialized = JSON.stringify(state);
  const tmpPath = `${statePath}.${process.pid}.${Math.random()
    .toString(36)
    .slice(2)}.tmp`;
  try {
    await fs.writeFile(tmpPath, serialized, 'utf8');
    await fs.rename(tmpPath, statePath);
  } catch {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    await fs.writeFile(statePath, serialized, 'utf8');
  }
}

function extractToolPaths(input, { includeShellReads = false } = {}) {
  const toolInput = input?.tool_input;
  if (!toolInput || typeof toolInput !== 'object') return [];
  const toolName =
    typeof input.tool_name === 'string' ? input.tool_name.toLowerCase() : '';
  const rawPaths = [];

  for (const key of ['file_path', 'path']) {
    const raw = toolInput[key];
    if (typeof raw === 'string' && raw.length > 0) rawPaths.push(raw);
  }

  const patchText =
    typeof toolInput.command === 'string'
      ? toolInput.command
      : typeof toolInput.patch === 'string'
        ? toolInput.patch
        : typeof toolInput.input === 'string'
          ? toolInput.input
          : undefined;
  const looksLikePatch =
    typeof patchText === 'string' &&
    /^\s*\*\*\* (?:Begin Patch|(?:Update|Add|Delete) File:)/.test(patchText);

  if (toolName === 'apply_patch' || looksLikePatch) {
    if (typeof patchText === 'string') {
      rawPaths.push(...extractPatchPaths(patchText));
    }
  } else if (includeShellReads) {
    const isShell =
      toolName === 'bash' ||
      toolName === 'shell' ||
      toolName === 'exec_command' ||
      toolName === '';
    if (isShell) {
      const command =
        typeof toolInput.command === 'string'
          ? toolInput.command
          : typeof toolInput.cmd === 'string'
            ? toolInput.cmd
            : '';
      rawPaths.push(...parseShellReadPaths(command));
    }
  }

  return [...new Set(rawPaths)];
}

function expandHome(rawPath) {
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function resolveToolPath(rawPath, cwd) {
  const base =
    typeof cwd === 'string' && cwd.length > 0 ? cwd : process.cwd();
  return path.resolve(base, expandHome(rawPath));
}

function evictLru(files) {
  while (Object.keys(files).length > MAX_CACHE_FILES) {
    let oldestKey = null;
    let oldestValue = Infinity;
    for (const [key, entry] of Object.entries(files)) {
      const value = Number(entry?.lastAccess);
      const comparable = Number.isFinite(value) ? value : 0;
      if (oldestKey === null || comparable < oldestValue) {
        oldestKey = key;
        oldestValue = comparable;
      }
    }
    if (oldestKey === null) break;
    delete files[oldestKey];
  }
}

export function diffLines(oldLines, newLines) {
  let prefixLength = 0;
  while (
    prefixLength < oldLines.length &&
    prefixLength < newLines.length &&
    oldLines[prefixLength] === newLines[prefixLength]
  ) {
    prefixLength += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > prefixLength &&
    newEnd > prefixLength &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const ops = [];
  for (let i = 0; i < prefixLength; i += 1) {
    ops.push({ type: 'equal', line: oldLines[i] });
  }

  const middleOld = oldLines.slice(prefixLength, oldEnd);
  const middleNew = newLines.slice(prefixLength, newEnd);
  if (middleOld.length === 0) {
    for (const line of middleNew) ops.push({ type: 'insert', line });
  } else if (middleNew.length === 0) {
    for (const line of middleOld) ops.push({ type: 'delete', line });
  } else if (middleOld.length * middleNew.length <= 4000000) {
    ops.push(...lcsOps(middleOld, middleNew));
  } else {
    for (const line of middleOld) ops.push({ type: 'delete', line });
    for (const line of middleNew) ops.push({ type: 'insert', line });
  }

  for (let i = oldEnd; i < oldLines.length; i += 1) {
    ops.push({ type: 'equal', line: oldLines[i] });
  }
  return ops;
}

function lcsOps(oldLines, newLines) {
  const n = oldLines.length;
  const m = newLines.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        table[i * width + j] = table[(i + 1) * width + j + 1] + 1;
      } else {
        const down = table[(i + 1) * width + j];
        const right = table[i * width + j + 1];
        table[i * width + j] = down >= right ? down : right;
      }
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: 'equal', line: oldLines[i] });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      ops.push({ type: 'delete', line: oldLines[i] });
      i += 1;
    } else {
      ops.push({ type: 'insert', line: newLines[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'delete', line: oldLines[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'insert', line: newLines[j] });
    j += 1;
  }
  return ops;
}

export function countChanges(ops) {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'insert') added += 1;
    else if (op.type === 'delete') removed += 1;
  }
  return { added, removed };
}

export function formatDiff(ops) {
  let oldLine = 1;
  let newLine = 1;
  const items = ops.map((op) => {
    if (op.type === 'equal') {
      const item = { op, newLine };
      oldLine += 1;
      newLine += 1;
      return item;
    }
    if (op.type === 'delete') {
      oldLine += 1;
      return { op, newLine: null };
    }
    const item = { op, newLine };
    newLine += 1;
    return item;
  });

  const changedIndexes = [];
  for (let i = 0; i < items.length; i += 1) {
    if (items[i].op.type !== 'equal') changedIndexes.push(i);
  }
  if (changedIndexes.length === 0) return '';

  const ranges = [];
  for (const index of changedIndexes) {
    const start = Math.max(0, index - CONTEXT_LINES);
    const end = Math.min(items.length - 1, index + CONTEXT_LINES);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      if (end > last.end) last.end = end;
    } else {
      ranges.push({ start, end });
    }
  }

  const output = [];
  for (const range of ranges) {
    for (let i = range.start; i <= range.end; i += 1) {
      const item = items[i];
      if (item.op.type === 'delete' || item.newLine === null) continue;
      output.push(`${item.newLine}\t${item.op.line}`);
    }
  }
  return output.join('\n');
}

function buildReminder(entries) {
  const header = '<system-reminder>';
  const footer = '</system-reminder>';
  const detailedText = (entry) =>
    `${DETECTED_HEADER(entry.path)}\n${entry.fragment}`;
  const omittedText = (entry) => `${entry.path} ${OMITTED_SUFFIX}`;

  let estimatedBytes = Buffer.byteLength(`${header}\n${footer}`, 'utf8');
  for (const entry of entries) {
    const rendered =
      entry.kind === 'detailed' ? omittedText(entry) : entry.text;
    estimatedBytes += Buffer.byteLength(`${rendered}\n`, 'utf8');
  }

  let detailedCount = 0;
  const rendered = [];
  for (const entry of entries) {
    if (entry.kind !== 'detailed') {
      rendered.push(entry.text);
      continue;
    }
    const omitted = omittedText(entry);
    if (detailedCount < MAX_DETAILED_FILES) {
      const full = detailedText(entry);
      const extraBytes =
        Buffer.byteLength(full, 'utf8') - Buffer.byteLength(omitted, 'utf8');
      if (estimatedBytes + extraBytes <= MAX_PROMPT_BYTES) {
        rendered.push(full);
        estimatedBytes += extraBytes;
        detailedCount += 1;
        continue;
      }
    }
    rendered.push(omitted);
  }

  return `${header}\n${rendered.join('\n')}\n${footer}`;
}

async function refreshSnapshot(files, absPath) {
  let cacheable = false;
  let content;
  let stats;
  try {
    stats = await fs.stat(absPath);
    if (stats.isFile() && stats.size <= MAX_FILE_BYTES) {
      content = normalizeText(await fs.readFile(absPath, 'utf8'));
      cacheable = true;
    }
  } catch {
    cacheable = false;
  }

  if (cacheable) {
    files[absPath] = {
      content,
      mtimeMs: stats.mtimeMs,
      lastAccess: Date.now(),
    };
    evictLru(files);
    return true;
  }
  if (Object.prototype.hasOwnProperty.call(files, absPath)) {
    delete files[absPath];
    return true;
  }
  return false;
}

async function handlePostToolUse(input) {
  const rawPaths = extractToolPaths(input, { includeShellReads: true });
  if (rawPaths.length === 0) return {};
  const statePath = getStatePath(input.session_id);
  const state = await readState(statePath);
  let stateDirty = false;

  for (const rawPath of rawPaths) {
    const absPath = resolveToolPath(rawPath, input.cwd);
    if (await refreshSnapshot(state.files, absPath)) {
      stateDirty = true;
    }
  }
  if (stateDirty) {
    await writeState(statePath, state);
  }
  return {};
}

async function handlePreToolUse(input) {
  const rawPaths = extractToolPaths(input);
  if (rawPaths.length === 0) return {};
  const statePath = getStatePath(input.session_id);
  const state = await readState(statePath);
  let stateDirty = false;
  let denied = false;

  for (const rawPath of rawPaths) {
    const absPath = resolveToolPath(rawPath, input.cwd);
    const cached = state.files[absPath];
    if (!cached) continue;

    let stats;
    try {
      stats = await fs.stat(absPath);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        delete state.files[absPath];
        stateDirty = true;
      }
      continue;
    }

    if (stats.mtimeMs === cached.mtimeMs) continue;
    if (stats.size > MAX_FILE_BYTES) {
      denied = true;
      break;
    }

    let content;
    try {
      content = normalizeText(await fs.readFile(absPath, 'utf8'));
    } catch {
      denied = true;
      break;
    }

    if (content === cached.content) {
      cached.mtimeMs = stats.mtimeMs;
      stateDirty = true;
      continue;
    }

    denied = true;
    break;
  }

  if (stateDirty) {
    await writeState(statePath, state);
  }
  if (!denied) return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: MODIFIED_MESSAGE,
    },
  };
}

async function handleUserPromptSubmit(input) {
  const statePath = getStatePath(input.session_id);
  const state = await readState(statePath);
  const files = state.files;
  let stateDirty = false;

  // Files referenced as @path in the prompt are already included in the
  // model's context, so snapshot their current contents before diffing.
  for (const rawPath of parseAtMentions(input.prompt)) {
    const absPath = resolveToolPath(rawPath, input.cwd);
    if (await refreshSnapshot(files, absPath)) {
      stateDirty = true;
    }
  }

  const paths = Object.keys(files);
  if (paths.length === 0) {
    if (stateDirty) await writeState(statePath, { files });
    return {};
  }

  const entries = [];

  for (const absPath of paths) {
    const cached = files[absPath];
    let stats;
    try {
      stats = await fs.stat(absPath);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        delete files[absPath];
        stateDirty = true;
        entries.push({ kind: 'text', text: DELETED_MESSAGE(absPath) });
      }
      continue;
    }

    if (!stats.isFile()) {
      delete files[absPath];
      stateDirty = true;
      entries.push({ kind: 'text', text: DELETED_MESSAGE(absPath) });
      continue;
    }

    if (stats.mtimeMs === cached.mtimeMs) continue;

    if (stats.size > MAX_FILE_BYTES) {
      delete files[absPath];
      stateDirty = true;
      entries.push({ kind: 'text', text: LARGE_MESSAGE(absPath) });
      continue;
    }

    let content;
    try {
      content = normalizeText(await fs.readFile(absPath, 'utf8'));
    } catch {
      continue;
    }

    if (content === cached.content) {
      cached.mtimeMs = stats.mtimeMs;
      stateDirty = true;
      continue;
    }

    const oldContent =
      typeof cached.content === 'string' ? cached.content : '';
    const ops = diffLines(splitLines(oldContent), splitLines(content));
    const { added, removed } = countChanges(ops);
    cached.content = content;
    cached.mtimeMs = stats.mtimeMs;
    stateDirty = true;

    if (added + removed === 0) continue;

    const fragment = formatDiff(ops);
    const fragmentBytes = Buffer.byteLength(fragment, 'utf8');
    const fragmentLines = fragment === '' ? 0 : fragment.split('\n').length;
    if (
      fragment === '' ||
      fragmentLines > MAX_DIFF_LINES_PER_FILE ||
      fragmentBytes > MAX_DIFF_BYTES_PER_FILE
    ) {
      entries.push({
        kind: 'text',
        text: SIGNIFICANT_MESSAGE(absPath, added, removed),
      });
    } else {
      entries.push({ kind: 'detailed', path: absPath, fragment });
    }
  }

  if (stateDirty) {
    await writeState(statePath, { files });
  }
  if (entries.length === 0) return {};

  return {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: buildReminder(entries),
    },
  };
}

async function handleSessionEnd(input) {
  await fs.rm(getStatePath(input.session_id), { force: true });
  return {};
}

export async function runEvent(eventName, input) {
  switch (eventName) {
    case 'PostToolUse':
      return handlePostToolUse(input);
    case 'PreToolUse':
      return handlePreToolUse(input);
    case 'UserPromptSubmit':
      return handleUserPromptSubmit(input);
    case 'SessionEnd':
      return handleSessionEnd(input);
    default:
      return {};
  }
}

function parseEventArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--event' && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith('--event=')) return argv[i].slice('--event='.length);
  }
  return undefined;
}

async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function main() {
  const input = await readStdinJson();
  const eventName = parseEventArg(process.argv.slice(2)) ?? input.hook_event_name;
  let output = {};
  try {
    output = await runEvent(eventName, input);
  } catch {
    output = {};
  }
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  await main();
}
