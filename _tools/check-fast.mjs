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
if ((await lint).code !== 0) failures.push({ file: 'unused imports', ...(await lint) });
if (drift.code !== 0) failures.push({ file: 'android/assets/www drift', ...drift });
failures.push(...checks.filter((result) => result.code !== 0));
for (const failure of failures) {
  console.error(`FAIL ${failure.file}`);
  if (failure.output) console.error(failure.output);
}
const elapsed = ((performance.now() - started) / 1000).toFixed(2);
console.log(`${failures.length ? 'FAIL' : 'PASS'}: ${files.length} JS syntax checks, import lint, www sync (${elapsed}s)`);
process.exitCode = failures.length ? 1 : 0;
}
