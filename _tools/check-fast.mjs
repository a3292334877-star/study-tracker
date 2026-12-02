import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

if (!vm.SourceTextModule && !process.execArgv.includes('--experimental-vm-modules')) {
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-vm-modules', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code) => { process.exitCode = code ?? 1; });
} else {

const started = performance.now();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const files = [];
const lintOnlyFiles = new Set(['_lint-imports.mjs', 'run-all.mjs', 'server.mjs', 'check-fast.mjs']);
const flags = new Set(process.argv.slice(2));
const runUnit = !flags.has('--no-unit') && (flags.has('--unit') || fs.existsSync(path.join(HERE, 'unit')));
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', '_shots'].includes(entry.name)) continue;
    if (entry.name === 'www' && path.resolve(dir) === path.join(ROOT, 'android', 'assets')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.[cm]?js$/.test(entry.name)) {
      const relative = path.relative(ROOT, full).split(path.sep).join('/');
      if (relative.startsWith('_tools/') && !lintOnlyFiles.has(path.basename(full))) continue;
      files.push(full);
    }
  }
}
walk(ROOT);

const cssFiles = [
  ...fs.existsSync(path.join(ROOT, 'css')) ? fs.readdirSync(path.join(ROOT, 'css'), { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.css')).map((entry) => path.join(ROOT, 'css', entry.name)) : [],
  ...fs.existsSync(path.join(ROOT, 'css', 'parts')) ? fs.readdirSync(path.join(ROOT, 'css', 'parts'), { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.css')).map((entry) => path.join(ROOT, 'css', 'parts', entry.name)) : [],
];
const cssDefined = new Set();
const cssUses = [];
for (const file of cssFiles) {
  const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"/g, '');
  let depth = 0;
  for (const character of source) {
    if (character === '{') depth += 1;
    else if (character === '}') depth -= 1;
    if (depth < 0) throw new Error(`unbalanced "}" in ${path.relative(ROOT, file)}`);
  }
  if (depth !== 0) throw new Error(`unbalanced "{" in ${path.relative(ROOT, file)}`);
  for (const match of source.matchAll(/--[\w-]+(?=\s*:)/g)) cssDefined.add(match[0]);
  const usePattern = /var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)/g;
  for (const match of source.matchAll(usePattern)) {
    cssUses.push({ file: path.relative(ROOT, file), name: match[1], index: match.index });
  }
}
const undefinedCss = cssUses.filter((use) => !cssDefined.has(use.name));
const cssFailures = undefinedCss.map((use) => ({ file: use.file, code: 1, output: `undefined custom property ${use.name}` }));

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => resolve({ code: 1, output: error.message }));
    child.on('exit', (code) => resolve({ code, output: output.trim() }));
  });
}

async function pool(items, limit, action) {
  let next = 0;
  const results = [];
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await action(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const lint = run(process.execPath, [path.join(HERE, '_lint-imports.mjs'), ROOT]);
const python = process.env.PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
const pythonArgs = python === 'py' ? ['-3'] : [];
let drift = await run(python, [...pythonArgs, path.join(HERE, 'sync-www.py'), '--check']);
if (drift.code !== 0 && /not found|ENOENT|No Python|could not be found/i.test(drift.output)) {
  drift = await run('python', [path.join(HERE, 'sync-www.py'), '--check']);
}
const checks = files.map((file) => {
  try {
    new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { identifier: file });
    return { file, code: 0, output: '' };
  } catch (error) {
    return { file, code: 1, output: error.stack || error.message };
  }
});
const failures = [];
const lintResult = await lint;
if (lintResult.code !== 0) failures.push({ file: 'unused imports', ...lintResult });
if (drift.code !== 0) failures.push({ file: 'android/assets/www drift', ...drift });
const syntaxFailures = checks.filter((result) => result.code !== 0);
failures.push(...syntaxFailures, ...cssFailures);

const unitTests = fs.existsSync(path.join(HERE, 'unit'))
  ? fs.readdirSync(path.join(HERE, 'unit')).filter((name) => name.endsWith('.test.mjs')).sort()
  : [];
let unitResult = { code: 0, output: '' };
if (runUnit && unitTests.length) {
  console.log('unit  : running');
  unitResult = await run(process.execPath, ['--test', ...unitTests.map((name) => path.join(HERE, 'unit', name))]);
  if (unitResult.code !== 0) failures.push({ file: 'unit tests', ...unitResult });
}
for (const failure of failures) {
  console.error(`FAIL ${failure.file}`);
  if (failure.output) console.error(failure.output);
}
const elapsed = ((performance.now() - started) / 1000).toFixed(2);
console.log(`js    : ${files.length - syntaxFailures.length}/${files.length} syntax checks passed`);
console.log(`css   : ${cssFiles.length} files checked, ${undefinedCss.length} undefined variables`);
console.log(`sync  : ${drift.code === 0 ? 'ok' : 'FAIL'}`);
console.log(`unit  : ${!runUnit || !unitTests.length ? 'not run' : unitResult.code === 0 ? 'ok' : 'FAIL'}`);
console.log(`${failures.length ? 'FAIL' : 'PASS'}: import lint, JS syntax, CSS sanity, www sync${runUnit && unitTests.length ? ', unit tests' : ''} (${elapsed}s)`);
process.exitCode = failures.length ? 1 : 0;
}
