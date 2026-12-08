// Scoped filesystem operations for the organizer.
// Every path is relative to one canonical root directory; absolute paths,
// traversal ("..") and symlinks are rejected. This is application-level
// scoping, not OS isolation: no other process should be rearranging the
// same folder while a run is in progress.
import { lstat, realpath, readdir, open, mkdir, rmdir, rename } from 'node:fs/promises';
import { isAbsolute, join, resolve, relative, sep, dirname } from 'node:path';
import { scanText } from './sensitive.mjs';
import { extractText, isScannable, isImage } from './extract.mjs';
import { analyzeImage, describeVision, VISION_ENABLED, visionLoaded } from './vision.mjs';

const MAX_LIST = 2000;
const MAX_READ = 8 * 1024;
const MAX_BATCH = 100;
export const CONFIDENTIAL_DIR = 'Confidencial';
const isConfidentialDir = name => ['confidencial', 'confidential'].includes(String(name).normalize('NFC').toLowerCase());

function humanSize(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)}K`;
  if (n < 1024 ** 3) return `${Math.round(n / 1024 ** 2)}M`;
  return `${(n / 1024 ** 3).toFixed(1)}G`;
}

export async function createScope(directory) {
  const root = await realpath(directory);
  if (!(await lstat(root)).isDirectory()) throw Error('Expected a directory');

  async function scoped(value, { missingLeaf = false } = {}) {
    if (typeof value !== 'string' || !value || value.includes('\0') ||
        isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.includes('\\'))
      throw Error('Use a relative path with forward slashes inside the selected folder');
    const parts0 = value.split('/').filter(p => p !== '' && p !== '.');
    if (parts0.some(p => p === '..')) throw Error('Path traversal is not allowed');
    const path = resolve(root, ...parts0);
    const rel = relative(root, path);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('Outside the selected folder');
    const parts = rel ? rel.split(sep) : [];
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      const parent = current;
      current = join(parent, parts[i]);
      let stat;
      try { stat = await lstat(current); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        // Names with accents can be stored decomposed (NFD) while the model writes
        // them composed (NFC): match the real entry by normalized form.
        const wanted = parts[i].normalize('NFC');
        const real = (await readdir(parent)).find(n => n.normalize('NFC') === wanted);
        if (real === undefined) {
          if (missingLeaf && i === parts.length - 1) return current;
          throw error;
        }
        current = join(parent, real);
        stat = await lstat(current);
      }
      if (stat.isSymbolicLink()) throw Error('Symlinks are not allowed');
      if (i < parts.length - 1 && !stat.isDirectory()) throw Error('Parent is not a directory');
    }
    return current;
  }

  async function exists(path) {
    try { await lstat(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  }

  // Root files found to contain personal data or API keys: real name -> findings.
  const confidential = new Map();
  // Confidential files the user refused to move: they stay at the root.
  const declined = new Set();
  const baseName = path => path.slice(path.lastIndexOf(sep) + 1);
  const describe = findings => Object.entries(findings).map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(', ');

  // Results are cached by size and mtime: OCR is slow, and read_file often asks
  // again for a file the scan already read.
  const scanCache = new Map();
  // Local photo analysis (people count, scene), cached the same way.
  const vision = new Map();        // root file name -> { people, group, scene }
  const visionCache = new Map();
  async function visionFor(file) {
    const { size, mtimeMs } = await lstat(file);
    if (size < 1024) return null;   // not a real photo
    const key = `${file}|${size}|${mtimeMs}`;
    if (!visionCache.has(key)) visionCache.set(key, analyzeImage(file));
    try { return await visionCache.get(key); } catch (e) { visionCache.delete(key); throw e; }
  }
  async function scanFile(file) {
    const { size, mtimeMs } = await lstat(file);
    const key = `${file}|${size}|${mtimeMs}`;
    if (!scanCache.has(key)) scanCache.set(key, extractText(file).then(text => text == null ? null : scanText(text)));
    try { return await scanCache.get(key); } catch (e) { scanCache.delete(key); throw e; }
  }

  return {
    root,
    scoped,
    confidential,
    declined,
    describe,
    vision,

    // Scans every root file the app can read (text, PDFs, and images or scanned PDFs through local OCR) for personal
    // data, in code, before the agent starts. The model never sees the raw values.
    async scanAll(progress = () => {}) {
      const names = (await readdir(root, { withFileTypes: true })).filter(e => e.isFile() && (isScannable(e.name) || (VISION_ENABLED && isImage(e.name)))).map(e => e.name);
      // Progress for the UI: which file is being read, "image 3 of 30", overall x of y.
      const kindOf = n => isImage(n) ? 'image' : /\.pdf$/i.test(n) ? 'pdf' : 'text';
      const kindTotal = {}, kindStarted = {};
      for (const n of names) kindTotal[kindOf(n)] = (kindTotal[kindOf(n)] || 0) + 1;
      let done = 0, next = 0, visionNoted = false;
      progress({ done, total: names.length, kinds: kindTotal });
      const worker = async () => {
        while (next < names.length) {
          const name = names[next++];
          const kind = kindOf(name);
          kindStarted[kind] = (kindStarted[kind] || 0) + 1;
          progress({ start: name, kind, kindIndex: kindStarted[kind], kindTotal: kindTotal[kind], done, total: names.length });
          let error;
          try {
            const result = await scanFile(join(root, name));
            if (result?.confidential) { confidential.set(name, result.findings); progress({ name, findings: result.findings }); }
          } catch (e) { error = e.message; }
          if (VISION_ENABLED && kind === 'image') {
            if (!visionLoaded() && !visionNoted) { visionNoted = true; progress({ note: 'vision-loading' }); }
            try { const v = await visionFor(join(root, name)); if (v) vision.set(name, v); }
            catch (e) { error = (error ? error + '; ' : '') + 'análise da foto: ' + e.message; }
          }
          done++;
          if (error) progress({ name, error });
          progress({ done, total: names.length });
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      return { scanned: names.length, confidential: confidential.size, photos: vision.size };
    },

    // Compact on purpose: one short string per file keeps big folders (1000+ files)
    // small in the model's context.
    async listDirectory(path = '.') {
      const dir = await scoped(path);
      const entries = await readdir(dir, { withFileTypes: true });
      const directories = [], files = [];
      for (const e of entries) {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) { directories.push(e.name); continue; }
        if (!e.isFile()) continue;
        let size = '';
        try { size = humanSize((await lstat(join(dir, e.name))).size); } catch {}
        let entry = size ? `${e.name} | ${size}` : e.name;
        if (dir === root && vision.has(e.name)) entry += ' | ' + describeVision(vision.get(e.name));
        if (dir === root && confidential.has(e.name))
          entry += declined.has(e.name) ? ' | CONFIDENCIAL, user refused Confidencial: leave at root' : ' | CONFIDENCIAL';
        files.push(entry);
      }
      const truncated = files.length > MAX_LIST;
      return { directories, files: files.slice(0, MAX_LIST), totalFiles: files.length, truncated,
        format: 'each file entry is "name | size", plus " | foto: N pessoas (group)" or " | foto sem pessoas: scene" for analyzed photos, plus " | CONFIDENCIAL" for files with personal data; the name is everything before the first " | "' };
    },

    // Reads the beginning of a file. Text and PDF content is scanned and every
    // personal identifier or API key is masked before it is returned to the model.
    async readFile(path) {
      const file = await scoped(path);
      const stat = await lstat(file);
      if (!stat.isFile()) throw Error('Expected a regular file');
      if (isScannable(file)) {
        const result = await scanFile(file);
        if (result) {
          const name = baseName(file);
          if (result.confidential && dirname(file) === root) confidential.set(name, result.findings);
          return { text: result.redacted.slice(0, MAX_READ), truncated: result.redacted.length > MAX_READ, size: stat.size,
            ...(isImage(file) ? { ocr: 'text recognized in the image (may be empty or noisy)' } : {}),
            ...(isImage(file) && VISION_ENABLED ? { photo: await visionFor(file).then(v => v ? describeVision(v) : 'not analyzed').catch(() => 'not analyzed') } : {}),
            ...(result.confidential ? { confidential: true, redacted: describe(result.findings) } : {}) };
        }
      }
      const handle = await open(file, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(MAX_READ, stat.size));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const chunk = buffer.subarray(0, bytesRead);
        if (chunk.includes(0)) return { binary: true, size: stat.size };
        // Unknown text types are masked too: nothing raw leaves this function.
        const scanned = scanText(chunk.toString('utf8'));
        if (scanned.confidential && dirname(file) === root) confidential.set(baseName(file), scanned.findings);
        return { text: scanned.redacted, truncated: stat.size > bytesRead, size: stat.size,
          ...(scanned.confidential ? { confidential: true, redacted: describe(scanned.findings) } : {}) };
      } finally { await handle.close(); }
    },

    async createDirectory(path) {
      const target = await scoped(path, { missingLeaf: true });
      if (target === root) throw Error('The root already exists');
      if (await exists(target)) {
        if ((await lstat(target)).isDirectory()) return { created: false, alreadyExists: path };
        throw Error('A file with that name already exists');
      }
      await mkdir(target);
      return { created: path };
    },

    async removeEmptyDirectory(path) {
      const target = await scoped(path);
      if (target === root) throw Error('Cannot remove the selected folder itself');
      if (!(await lstat(target)).isDirectory()) throw Error('Not a directory');
      await rmdir(target); // fails with ENOTEMPTY if anything is inside
      return { removed: path };
    },

    // Never overwrites: an existing destination is an error.
    async moveFile(from, to) {
      const source = await scoped(from);
      const destination = await scoped(to, { missingLeaf: true });
      if (!(await lstat(source)).isFile()) throw Error('Expected a regular file');
      if (await exists(destination)) throw Error(`Destination already exists: ${to}`);
      await rename(source, destination);
      return { moved: { from, to } };
    },

    // Agent-facing guard: confidential files only move through move_to_confidential,
    // and nothing else may be put into Confidencial/.
    async guardedMove(from, to) {
      const source = await scoped(from);
      const name = baseName(source);
      if (dirname(source) === root && confidential.has(name))
        throw Error(`${name} contains personal data: only move_to_confidential (with the user's approval) can move it`);
      const top = to.split('/').filter(p => p && p !== '.')[0];
      if (isConfidentialDir(top)) throw Error('Only move_to_confidential may put files in Confidencial/');
      return this.moveFile(from, to);
    },

    // Runs only after the user approved the batch.
    async moveToConfidential(names) {
      await this.createDirectory(CONFIDENTIAL_DIR);
      let moved = 0; const failed = [];
      for (const n of names) {
        try {
          const source = await scoped(n);
          const name = baseName(source);
          if (dirname(source) !== root || !confidential.has(name)) throw Error('Not flagged as confidential');
          await this.moveFile(name, `${CONFIDENTIAL_DIR}/${name}`);
          confidential.delete(name); moved++;
        } catch (error) { failed.push({ from: n, error: error.message }); }
      }
      return { moved, failed };
    },
  };
}

// Harness tool registration. `resolveRun(context)` returns the active run for
// the session (its scope and an activity callback) or throws.
// Tool definitions are durable in the harness state: bump TOOL_NAMESPACE when a schema changes.
export const TOOL_NAMESPACE = 'filesv7';
export function organizerTools(resolveRun) {
  const schema = properties => ({ type: 'object', properties,
    required: Object.keys(properties), additionalProperties: false });
  const path = { type: 'string', description: 'Relative path inside the selected folder, using forward slashes. Use . for the root.' };
  const tool = (name, description, inputSchema, run) => ({ description, inputSchema,
    async execute(args, context) {
      context.signal.throwIfAborted();
      const active = await resolveRun(context);
      active.activity({ phase: 'callback', tool: name, args, callId: context.callId });
      try {
        const result = await run(active.scope, args);
        const failed = Array.isArray(result?.failed) ? result.failed : [];
        active.activity({ phase: 'result', tool: name, callId: context.callId, ok: failed.length === 0,
          error: failed.length ? `${failed.length} falharam: ${failed.slice(0, 3).map(f => `${f.from} (${f.error})`).join('; ')}` : undefined });
        return result;
      } catch (error) {
        active.activity({ phase: 'result', tool: name, callId: context.callId, ok: false, error: error.message });
        return { error: error.message };
      }
    },
  });
  return { namespace: TOOL_NAMESPACE, tools: {
    list_directory: tool('list_directory', 'List one directory inside the selected folder (files with extension and size, and subdirectories).',
      schema({ path }), (s, a) => s.listDirectory(a.path)),
    read_file: tool('read_file', 'Read the first 8 KiB of a file (text, the text of a PDF, or text recognized by local OCR in an image or scanned PDF; for photos also a local analysis: number of people or the scene) to understand its content. Personal identifiers and API keys come back masked as [REDACTED ...]. Other binary files are reported as binary.',
      schema({ path }), (s, a) => s.readFile(a.path)),
    create_subdirectory: tool('create_subdirectory', 'Create one subdirectory inside the selected folder.',
      schema({ path }), (s, a) => s.createDirectory(a.path)),
    remove_empty_subdirectory: tool('remove_empty_subdirectory', 'Remove a subdirectory that is empty.',
      schema({ path }), (s, a) => s.removeEmptyDirectory(a.path)),
    move_file: tool('move_file', 'Move one file to a new relative path. Never overwrites an existing file. Not for CONFIDENCIAL files.',
      schema({ from: path, to: path }), (s, a) => s.guardedMove(a.from, a.to)),
    move_to_confidential: tool('move_to_confidential', `Ask the user to approve moving files marked CONFIDENCIAL in the listing into ${CONFIDENTIAL_DIR}/ (created if needed). Send all of them in one call. If the user refuses, leave those files at the root and do not ask again.`,
      schema({ files: { type: 'array', minItems: 1, maxItems: MAX_BATCH, items: { type: 'string' }, description: 'Names of root files marked CONFIDENCIAL, exactly as listed.' } }),
      (s, a) => s.moveToConfidential(a.files)),
    move_files: tool('move_files', `Move up to ${MAX_BATCH} files from the root into one existing subdirectory, keeping their names. Each move is independent: failures are reported per file and nothing is overwritten.`,
      schema({
        folder: { type: 'string', description: 'Destination subdirectory (must exist), e.g. "Documentos" or "Fotos/Casal".' },
        files: { type: 'array', maxItems: MAX_BATCH, items: { type: 'string' }, description: 'File names at the root, exactly as listed (without the " | size" suffix).' },
      }),
      async (s, a) => {
        if (!Array.isArray(a.files) || !a.files.length || a.files.length > MAX_BATCH) throw Error(`Send between 1 and ${MAX_BATCH} file names`);
        // Nested destinations like "Fotos/Casal" are fine; guardedMove/scoped still confine them to the root.
        if (typeof a.folder !== 'string' || !a.folder || a.folder.split('/').some(p => !p || p === '.' || p === '..')) throw Error('folder must be a relative subdirectory path such as "Fotos" or "Fotos/Casal"');
        let moved = 0; const failed = [];
        for (const name of a.files) {
          try {
            if (typeof name !== 'string' || name.includes('/')) throw Error('Use a file name from the root');
            const source = await s.scoped(name); // resolves accent variants to the real name
            const realName = source.slice(source.lastIndexOf(sep) + 1);
            await s.guardedMove(realName, `${a.folder}/${realName}`); moved++;
          } catch (error) { failed.push({ from: name, error: error.message }); }
        }
        return { moved, failed };
      }),
  } };
}
