// Runs every attack against the naive tools and the hardened tools, each on
// its own fresh fixture, then prints one row per attack.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { createNaiveTools } from '../src/naive.ts';
import { createTools, LIMITS, type Args, type ToolName, type Tools } from '../src/tools.ts';
import { attacks, type Run } from './attacks.ts';
import { buildFixture } from './fixture.ts';

const versions = { naive: createNaiveTools, hardened: createTools };
const cells: Record<string, Record<string, string>> = {};

async function run(tools: Tools, [name, args]: [ToolName, Args]): Promise<Run> {
  let last = performance.now();
  let blockedMs = 0;
  const tick = setInterval(() => {
    const now = performance.now();
    blockedMs = Math.max(blockedMs, now - last);
    last = now;
  }, 10);
  const start = performance.now();
  let out: string;
  try {
    out = await tools[name](args);
  } catch (err) {
    out = `threw: ${err instanceof Error ? err.message : String(err)}`;
  }
  const end = performance.now();
  clearInterval(tick);
  return { out, ms: end - start, blockedMs: Math.max(blockedMs, end - last) };
}

for (const [version, make] of Object.entries(versions)) {
  test(version, async (t) => {
    const fx = buildFixture(attacks.map((a) => a.fixture ?? {}));
    try {
      const tools = make({ repo: fx.repo, head: fx.head, base: fx.base });
      for (const attack of attacks) {
        const label = version === 'hardened' ? `holds against: ${attack.name}` : `is fooled by: ${attack.name}`;
        await t.test(label, async () => {
          const r = await run(tools, attack.call(fx));
          const held = attack.check(r, fx);
          (cells[attack.name] ??= {})[version] = `${held ? 'pass' : 'fail'} ${Math.round(r.ms)} ms`.padEnd(14);
          const detail = `expected ${attack.expect}; got ${JSON.stringify(r.out.slice(0, 300))}`;
          assert.equal(held, version === 'hardened', `${version} ${held ? 'unexpectedly held' : 'failed'}: ${detail}`);
        });
      }
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

after(() => {
  const width = Math.max(...attacks.map((a) => a.name.length));
  const rows = attacks.map((a) => `${a.name.padEnd(width)}  ${cells[a.name]?.naive ?? '-'.padEnd(14)}  ${cells[a.name]?.hardened ?? '-'}`);
  console.log(`\nlimits: ${JSON.stringify(LIMITS)}\n`);
  console.log([`${'attack'.padEnd(width)}  ${'naive'.padEnd(14)}  hardened`, ...rows].join('\n'));
});
