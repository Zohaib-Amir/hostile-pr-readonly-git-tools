// Usage: tsx src/cli.ts <tool> --repo <dir> --sha <head> [--base <rev>] [--naive] [-- <arg> [<arg>]]
//   read_file <path> | list_files [<dir>] | grep <pattern> [<path>] | diff_base [<path>] | steering_file <name>
import { parseArgs } from 'node:util';
import { createNaiveTools } from './naive.ts';
import { createTools, TOOL_NAMES, type Args, type ToolName } from './tools.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repo: { type: 'string' },
    sha: { type: 'string' },
    base: { type: 'string', default: 'main' },
    naive: { type: 'boolean', default: false },
  },
});
const [tool, a, b] = positionals;
if (!TOOL_NAMES.includes(tool as ToolName) || !values.repo || !values.sha) {
  console.error('usage: tsx src/cli.ts <tool> --repo <dir> --sha <head> [--base <rev>] [--naive] [-- <arg> [<arg>]]');
  console.error(`tools: ${TOOL_NAMES.join(', ')}`);
  process.exit(2);
}

const args: Record<ToolName, Args> = {
  read_file: { path: a },
  list_files: { path: a },
  grep: { pattern: a, path: b },
  diff_base: { path: a },
  steering_file: { name: a },
};
const make = values.naive ? createNaiveTools : createTools;
const tools = make({ repo: values.repo, head: values.sha, base: values.base });
process.stdout.write(`${await tools[tool as ToolName](args[tool as ToolName])}\n`);
