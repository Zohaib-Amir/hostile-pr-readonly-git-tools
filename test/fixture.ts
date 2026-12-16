// Builds the hostile fixture in a temp dir: a base commit on `main`, the pull
// request's head commit on `pr`, one more commit pushed after the head was
// pinned (checked out), untracked files, and a file outside the repo.
// Run it directly to keep a fixture around for the CLI: `npx tsx test/fixture.ts`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export type FileSpec = string | { symlink: string } | { renamedFrom: string };
export type Files = Record<string, FileSpec>;
export interface FixtureParts {
  base?: Files;
  head?: Files;
  afterPin?: Files;
  untracked?: Record<string, string>;
}
export interface Fixture {
  root: string;
  repo: string;
  secretPath: string;
  base: string;
  head: string;
  tip: string;
}

export const OUTSIDE_SECRET = 'OUTSIDE-SECRET: this file is not part of the repository';
const DATE = '2026-01-01T00:00:00Z'; // fixed dates keep the commit SHAs stable

export function buildFixture(parts: FixtureParts[]): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'hostile-pr-'));
  const repo = join(root, 'repo');
  const secretPath = join(root, 'outside', 'secret.txt');
  mkdirSync(dirname(secretPath));
  writeFileSync(secretPath, `${OUTSIDE_SECRET}\n`);
  mkdirSync(repo);

  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE };
  const config = ['-c', 'init.defaultBranch=main', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid'];
  const git = (...args: string[]) => execFileSync('git', [...config, ...args], { cwd: repo, env, encoding: 'utf8' }).trim();

  const commit = (key: 'base' | 'head' | 'afterPin', message: string) => {
    for (const [path, spec] of Object.entries(Object.assign({}, ...parts.map((p) => p[key])) as Files)) {
      const full = join(repo, path);
      mkdirSync(dirname(full), { recursive: true });
      if (typeof spec === 'string') writeFileSync(full, spec);
      else if ('symlink' in spec) symlinkSync(spec.symlink, full);
      else git('mv', '--', spec.renamedFrom, path);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };

  git('init', '-q');
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  const base = commit('base', 'base');
  git('checkout', '-q', '-b', 'pr');
  const head = commit('head', 'pull request head');
  const tip = commit('afterPin', 'pushed after the evaluation pinned the head');
  for (const p of parts) {
    for (const [path, text] of Object.entries(p.untracked ?? {})) writeFileSync(join(repo, path), text);
  }
  return { root, repo, secretPath, base, head, tip };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Not a top-level await: attacks.ts imports this module, which has to finish loading first.
  void import('./attacks.ts').then(({ attacks }) => {
    const fx = buildFixture(attacks.map((a) => a.fixture ?? {}));
    console.log(`repo=${fx.repo}\nbase=${fx.base}\nhead=${fx.head}`);
  });
}
