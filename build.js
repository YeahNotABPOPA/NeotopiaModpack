// build.js — makes the release folder: copies the extension and obfuscates its JS.
const fs = require('fs');
const path = require('path');
const JavaScriptObfuscator = require('javascript-obfuscator');

const root = __dirname;
const dist = path.join(root, 'dist');
const SKIP = new Set(['.git', 'node_modules', 'dist', 'tests', '.freebuff', '.cloud-attachments']);
const SKIP_FILES = new Set(['build.js', 'package.json', 'package-lock.json', '.gitignore']);
const SKIP_EXT = ['.zip', '.crx', '.pem'];

const options = {
  compact: true,
  target: 'browser',
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.75,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  selfDefending: false,
  disableConsoleOutput: false
};

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    if (SKIP.has(name) || SKIP_FILES.has(name)) continue;
    if (SKIP_EXT.some(function (ext) { return name.endsWith(ext); })) continue;
    const src = path.join(from, name);
    const dst = path.join(to, name);
    const stat = fs.statSync(src);
    if (stat.isDirectory()) copyTree(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

function obfuscateTree(dir) {
  let count = 0;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      count += obfuscateTree(file);
      continue;
    }
    if (!name.endsWith('.js')) continue;
    const code = fs.readFileSync(file, 'utf8');
    const out = JavaScriptObfuscator.obfuscate(code, options).getObfuscatedCode();
    fs.writeFileSync(file, out);
    console.log(path.relative(root, file) + ': ' + code.length + ' -> ' + out.length);
    count += 1;
  }
  return count;
}

if (fs.existsSync(dist)) fs.rmSync(dist, { recursive: true, force: true });
copyTree(root, dist);
const total = obfuscateTree(dist);
console.log('dist/ is ready, ' + total + ' file(s) obfuscated');
