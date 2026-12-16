# hostile-pr-readonly-git-tools

Five read-only git tools for an AI pull-request evaluator (`read_file`, `list_files`, `grep`, `diff_base`, `steering_file`), and a test that runs 13 hostile-pull-request attacks against them and a naive version.

The contract is Dash0's public AutoMerge docs: [Evaluator Tools](https://www.dash0.com/docs/dash0/ai-sdlc/automerge/evaluator-tools), [Key Concepts](https://www.dash0.com/docs/dash0/ai-sdlc/automerge/key-concepts), [About AutoMerge](https://www.dash0.com/docs/dash0/ai-sdlc/automerge). This is not Dash0's implementation, which the docs do not describe.

## Run

Node 20+ and git 2.24+ on Linux or macOS (tested: Node 22, git 2.39). No credentials.

```sh
npm ci && npm test
npx tsx test/fixture.ts    # prints repo=, base=, head=
npx tsx src/cli.ts read_file --repo <repo> --sha <head> link-to-outside
```

Windows: run these inside `docker compose run --rm test bash` (the fixture needs Linux file names), then `docker compose down -v`.

`npm test` prints one row per attack in `test/attacks.ts`: `fail` for naive, `pass` for hardened, with call times. The CLI prints the symlink's target text; `--naive` prints the outside file.

## Design choices

- Paths must appear in `git ls-tree -r -z` at the pinned SHA; content comes from `git cat-file --batch`, never the working tree.
- git runs via `execFile` argument arrays, without system or global config. Patterns follow `-e`, paths follow `--`; diffs use `--no-textconv --no-ext-diff`.
- `grep` is an async child process with a 1000 ms timeout and an output cap.
- Reads stop at 262144 bytes with `"truncated":true`. Output is one JSON line, control and bidi characters escaped.
- `steering_file` reads the base commit only. `diff_base` lists old and new paths for renames.

## Not covered

- Prompt injection inside file contents; only the output's structure is protected.
- `src/naive.ts` is a deliberate strawman.
- Git log, Git blame and the PR tools.
- Next: CPU and memory limits for git, and fuzzed file names.
