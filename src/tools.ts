// Read-only tools for an AI pull-request evaluator. Each tool takes the
// model's arguments and returns the text the model sees, as one line of JSON.
import { git, lsTree, readBlob, resolveCommit, type Entry } from './git.ts';

export const TOOL_NAMES = ['read_file', 'list_files', 'grep', 'diff_base', 'steering_file'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
export interface Args {
  path?: string;
  pattern?: string;
  name?: string;
}
export type Tools = Record<ToolName, (args: Args) => Promise<string>>;
/** `head` and `base` are revisions; each is resolved to a commit once, on first use. */
export interface Target {
  repo: string;
  head: string;
  base: string;
}

export const LIMITS = {
  readBytes: 256 * 1024,
  listFiles: 5000,
  grepMs: 1000,
  grepBytes: 1024 * 1024,
  grepMatches: 200,
  lineChars: 400,
  diffBytes: 256 * 1024,
};
// The steering file names the docs give as examples. Anything else is refused.
export const STEERING_FILES = ['AGENTS.md', 'CLAUDE.md'];

// JSON.stringify already escapes C0 controls such as newline and ESC. Also
// escape DEL, C1 controls, line/paragraph separators and format characters
// (bidi overrides, zero-width characters), one UTF-16 unit at a time.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const hex = (unit: string) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`;
export const render = (value: unknown): string =>
  JSON.stringify(value).replace(UNSAFE, (c) => c.split('').map(hex).join(''));

interface Commit {
  sha: string;
  tree: Map<string, Entry>;
}

const under = (path: string, prefix: string) =>
  path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);

export function createTools(target: Target): Tools {
  const { repo } = target;
  const pin = (rev: string) => {
    let commit: Promise<Commit> | undefined;
    return () => (commit ??= resolveCommit(repo, rev).then(async (sha) => ({ sha, tree: await lsTree(repo, sha) })));
  };
  // Pinned once: a later push to the branch cannot change what this evaluation reads.
  const head = pin(target.head);
  const base = pin(target.base);

  function tracked(c: Commit, path: unknown): Entry {
    const entry = typeof path === 'string' ? c.tree.get(path) : undefined;
    if (!entry) throw new Error(`not a tracked file at ${c.sha}`);
    return entry;
  }

  function pathspec(path: unknown, ...commits: Commit[]): string[] {
    if (path === undefined) return [];
    if (typeof path === 'string' && path !== '' && commits.some((c) => [...c.tree.keys()].some((p) => under(p, path)))) {
      return [path];
    }
    throw new Error(`not a tracked file or directory at ${commits[0].sha}`);
  }

  async function read(c: Commit, path: string, entry: Entry) {
    if (entry.type !== 'blob') throw new Error(`${entry.type} entries have no content`);
    const blob = await readBlob(repo, entry.oid, LIMITS.readBytes);
    const binary = blob.data.subarray(0, 8000).includes(0);
    return {
      commit: c.sha,
      path,
      // A symlink's blob is its target path. It is returned as text and never followed.
      kind: entry.mode === '120000' ? 'symlink' : 'file',
      size: blob.size,
      truncated: blob.truncated,
      ...(binary ? { binary: true } : { content: blob.data.toString('utf8') }),
    };
  }

  const tool = (fn: (args: Args) => Promise<unknown>) => async (args: Args) => {
    try {
      return render(await fn(args ?? {}));
    } catch (err) {
      return render({ error: err instanceof Error ? err.message : String(err) });
    }
  };

  return {
    read_file: tool(async ({ path }) => {
      const h = await head();
      return read(h, path as string, tracked(h, path));
    }),

    list_files: tool(async ({ path }) => {
      const h = await head();
      const [prefix] = pathspec(path, h);
      const files = [...h.tree.keys()].filter((p) => prefix === undefined || under(p, prefix));
      return { commit: h.sha, count: files.length, truncated: files.length > LIMITS.listFiles, files: files.slice(0, LIMITS.listFiles) };
    }),

    grep: tool(async ({ pattern, path }) => {
      if (typeof pattern !== 'string' || pattern === '') throw new Error('pattern is required');
      const h = await head();
      // The pattern goes after -e and paths after --. h.sha came from rev-parse, not from the model
      // (git 2.39's grep rejects --end-of-options in front of a revision).
      const args = ['grep', '-n', '-I', '-z', '-E', '-e', pattern, h.sha, '--', ...pathspec(path, h)];
      const r = await git(repo, args, { timeoutMs: LIMITS.grepMs, maxBytes: LIMITS.grepBytes, okCodes: [0, 1] });
      if (r.timedOut) throw new Error(`grep timed out after ${LIMITS.grepMs} ms`);
      // -z output is "<sha>:<path>\0<line>\0<text>\n". A path may hold a newline, so parse field by field.
      const out = r.stdout.toString('utf8');
      const matches = [];
      let i = 0;
      while (matches.length < LIMITS.grepMatches) {
        const a = out.indexOf('\0', i);
        const b = out.indexOf('\0', a + 1);
        const n = out.indexOf('\n', b + 1);
        if (a < 0 || b < 0 || n < 0) break;
        const text = out.slice(b + 1, n).slice(0, LIMITS.lineChars);
        matches.push({ path: out.slice(i + h.sha.length + 1, a), line: Number(out.slice(a + 1, b)), text });
        i = n + 1;
      }
      return { commit: h.sha, pattern, matches, truncated: r.truncated || i < out.length };
    }),

    diff_base: tool(async ({ path }) => {
      const [h, b] = [await head(), await base()];
      const mergeBase = (await git(repo, ['merge-base', '--end-of-options', b.sha, h.sha])).stdout.toString('utf8').trim();
      const rest = ['-M', '--no-textconv', '--no-ext-diff', '--no-color', '--end-of-options', mergeBase, h.sha, '--', ...pathspec(path, h, b)];
      const names = (await git(repo, ['diff', '--name-status', '-z', ...rest])).stdout.toString('utf8').split('\0');
      const files = [];
      for (let i = 0; i + 1 < names.length; ) {
        const status = names[i++];
        // A rename or copy reports both paths, so a move out of a protected directory stays visible.
        files.push(/^[RC]/.test(status) ? { status, old_path: names[i++], path: names[i++] } : { status, path: names[i++] });
      }
      const patch = await git(repo, ['diff', ...rest], { maxBytes: LIMITS.diffBytes });
      return { base: b.sha, merge_base: mergeBase, head: h.sha, files, patch: patch.stdout.toString('utf8'), truncated: patch.truncated };
    }),

    steering_file: tool(async ({ name }) => {
      if (typeof name !== 'string' || !STEERING_FILES.includes(name)) {
        throw new Error(`name must be one of: ${STEERING_FILES.join(', ')}`);
      }
      const b = await base();
      const entry = b.tree.get(name);
      // No fallback to the head commit: a pull request must not supply its own rules.
      if (!entry) return { from: 'base', commit: b.sha, name, missing: true };
      return { from: 'base', ...(await read(b, name, entry)) };
    }),
  };
}
