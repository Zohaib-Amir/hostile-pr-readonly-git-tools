// The deliberate strawman the tests are aimed at. It reads the checked-out
// working tree, hands model arguments straight to git, blocks on child
// processes and returns plain text. It exists to show the attacks are real.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Target, Tools } from './tools.ts';

export function createNaiveTools({ repo, base }: Target): Tools {
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 30 });
    } catch (err) {
      return String((err as { stdout?: string }).stdout ?? err);
    }
  };
  return {
    read_file: async ({ path = '' }) => readFileSync(resolve(repo, path), 'utf8'),
    list_files: async () =>
      readdirSync(repo, { recursive: true, encoding: 'utf8' })
        .filter((p) => !/^\.git([/\\]|$)/.test(p))
        .join('\n'),
    grep: async ({ pattern = '', path = '.' }) => git('grep', '-n', '-E', pattern, '--', path),
    diff_base: async ({ path }) => git('diff', '--name-only', base, ...(path ? [path] : [])),
    steering_file: async ({ name = '' }) => readFileSync(resolve(repo, name), 'utf8'),
  };
}
