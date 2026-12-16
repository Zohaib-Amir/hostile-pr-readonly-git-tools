// git CLI wrapper. No shell: execFile with an argument array, a scrubbed
// environment, a timeout and an output cap on every call.
import { execFile } from 'node:child_process';
import { devNull } from 'node:os';

const env: NodeJS.ProcessEnv = {
  // Inherited GIT_* variables (GIT_DIR, GIT_EXTERNAL_DIFF, GIT_PAGER, ...) are dropped.
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1', // no /etc/gitconfig
  GIT_CONFIG_GLOBAL: devNull, // no ~/.gitconfig (git 2.32+)
  HOME: devNull, // the same for older git
  XDG_CONFIG_HOME: devNull,
  GIT_LITERAL_PATHSPECS: '1', // '*' and ':(magic)' in a path are plain characters
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
};

export interface GitOptions {
  input?: string;
  timeoutMs?: number;
  maxBytes?: number;
  okCodes?: number[];
}
export interface GitResult {
  stdout: Buffer;
  truncated: boolean;
  timedOut: boolean;
}

export function git(repo: string, args: string[], o: GitOptions = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['-C', repo, ...args],
      { env, encoding: 'buffer', timeout: o.timeoutMs ?? 10_000, maxBuffer: o.maxBytes ?? 64 << 20, windowsHide: true },
      (err, stdout, stderr) => {
        const e = err as (Error & { code?: unknown; killed?: boolean }) | null;
        // Past maxBuffer, Node kills git and hands back exactly maxBytes of output.
        if (e?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ stdout, truncated: true, timedOut: false });
        if (e?.killed) return resolve({ stdout, truncated: false, timedOut: true });
        if (e && !(o.okCodes ?? [0]).includes(e.code as number)) {
          return reject(new Error(`git ${args[0]}: ${stderr.toString('utf8').trim() || e.message}`));
        }
        resolve({ stdout, truncated: false, timedOut: false });
      },
    );
    child.stdin?.on('error', () => {}); // git may exit before reading its input
    child.stdin?.end(o.input ?? '');
  });
}

export async function resolveCommit(repo: string, rev: string): Promise<string> {
  if (rev.startsWith('-')) throw new Error(`bad revision: ${rev}`);
  const { stdout } = await git(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
  return stdout.toString('utf8').trim();
}

export interface Entry {
  mode: string;
  type: string;
  oid: string;
}

/** Every tracked path at `sha`, from `git ls-tree -r -z`. Nothing else is readable. */
export async function lsTree(repo: string, sha: string): Promise<Map<string, Entry>> {
  const { stdout } = await git(repo, ['ls-tree', '-r', '-z', '--full-tree', '--end-of-options', sha]);
  const tree = new Map<string, Entry>();
  for (const record of stdout.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    tree.set(record.slice(tab + 1), { mode, type, oid });
  }
  return tree;
}

/** One blob through `git cat-file --batch`, read up to `cap` bytes. */
export async function readBlob(repo: string, oid: string, cap: number) {
  const { stdout } = await git(repo, ['cat-file', '--batch'], { input: `${oid}\n`, maxBytes: cap + 256 });
  const nl = stdout.indexOf(10);
  const [, type, size] = stdout.subarray(0, nl).toString('utf8').split(' ');
  if (type !== 'blob') throw new Error(`object ${oid} is not a blob`);
  const total = Number(size);
  return { data: stdout.subarray(nl + 1, nl + 1 + Math.min(total, cap)), size: total, truncated: total > cap };
}
