import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const includeWww = args.includes('--include-www');
const positional = args.filter((arg) => arg !== '--include-www');
if (args.some((arg) => arg.startsWith('--') && arg !== '--include-www') || positional.length > 1) {
  console.error('Usage: node _tools/_lint-imports.mjs [ROOT] [--include-www]');
  process.exit(2);
}
const ROOT = path.resolve(positional[0] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
if (!fs.existsSync(ROOT) || !fs.statSync(ROOT).isDirectory()) {
  console.error('Root is not a directory: ' + ROOT);
  process.exit(2);
}

const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '_shots', '_tools'].includes(entry.name)) continue;
    if (!includeWww && entry.name === 'www' && path.resolve(dir) === path.join(ROOT, 'android', 'assets')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.[cm]?js$/.test(entry.name)) files.push(full);
  }
}

function maskSource(source) {
  const out = [];
  let state = 'code';
  let quote = '';
  const exprStack = [];
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1] || '';
    if (state === 'line') {
      if (char === '\n') { state = 'code'; out.push(char); } else out.push(' ');
    } else if (state === 'block') {
      if (char === '*' && next === '/') { out.push('  '); i += 1; state = 'code'; }
      else out.push(char === '\n' ? '\n' : ' ');
    } else if (state === 'string') {
      if (char === '\\') { out.push('  '); i += 1; }
      else if (char === quote) { out.push(' '); state = 'code'; }
      else out.push(char === '\n' ? '\n' : ' ');
    } else if (state === 'template') {
      if (char === '\\') { out.push('  '); i += 1; }
      else if (char === '$' && next === '{') { out.push('  '); i += 1; exprStack.push(1); state = 'code'; }
      else if (char === '`') { out.push(' '); state = 'code'; }
      else out.push(char === '\n' ? '\n' : ' ');
    } else if (char === '/' && next === '/') { out.push('  '); i += 1; state = 'line'; }
    else if (char === '/' && next === '*') { out.push('  '); i += 1; state = 'block'; }
    else if (char === '"' || char === "'") { out.push(' '); quote = char; state = 'string'; }
    else if (char === '`') { out.push(' '); state = 'template'; }
    else if (char === '{' && exprStack.length) { exprStack[exprStack.length - 1] += 1; out.push(char); }
    else if (char === '}' && exprStack.length) {
      exprStack[exprStack.length - 1] -= 1;
      out.push(char);
      if (exprStack[exprStack.length - 1] === 0) { exprStack.pop(); state = 'template'; }
    } else out.push(char);
  }
  return out.join('');
}

function localNames(clause) {
  const names = [];
  const namespace = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespace) names.push(namespace[1]);
  const named = clause.match(/\{([\s\S]*)\}/);
  if (named) {
    for (const part of named[1].split(',')) {
      const tokens = part.trim().split(/\s+/);
      const local = tokens.at(-1);
      if (local && /^[A-Za-z_$][\w$]*$/.test(local)) names.push(local);
    }
  }
  const defaultPart = clause.split(',')[0].replace(/^\s*import\s+/, '').trim();
  if (/^[A-Za-z_$][\w$]*$/.test(defaultPart)) names.push(defaultPart);
  return names;
}

const bad = [];
walk(ROOT);
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const masked = maskSource(source);
  const importRe = /(^|[;\n\r])\s*import\s+([\s\S]*?)\s+from\s+/g;
  for (const match of masked.matchAll(importRe)) {
    const names = localNames(match[2]);
    const statementEnd = match.index + match[0].length;
    const before = masked.slice(0, match.index);
    const after = masked.slice(statementEnd);
    for (const name of names) {
      const used = new RegExp('\\b' + name + '\\b');
      if (!used.test(before) && !used.test(after)) {
        bad.push(path.relative(ROOT, file).split(path.sep).join('/') + ' -> ' + name);
      }
    }
  }
}

if (bad.length) {
  console.error('Unused imports:\n' + bad.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`(no unused imports; ${files.length} file(s)${includeWww ? ', including android/assets/www' : ''})`);
}
