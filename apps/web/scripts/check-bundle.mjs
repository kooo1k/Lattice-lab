// QA-04: confirm that no API key or secret reaches the browser. Scans what a production build serves to clients
// (the static chunks and the prerendered HTML) for server-only variable names, key headers, key formats and, when
// they are set (in the environment or the repo's .env), the secret values themselves. Prints only the file and the
// rule that matched, never the matched text. Usage: pnpm build && pnpm check:bundle [distDir]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const dist = path.resolve(process.argv[2] ?? process.env.NEXT_DIST_DIR ?? '.next');
const SERVER_ONLY = ['COINGECKO_API_KEY', 'FRED_API_KEY', 'AUTH_SECRET', 'SOLANA_RPC_URL', 'CORS_ORIGINS'];

const rules = [
  ...SERVER_ONLY.map((name) => ({ name: `variable name ${name}`, re: new RegExp(`\\b${name}\\b`) })),
  { name: 'CoinGecko key header', re: /x-cg-(?:pro|demo)-api-key/i },
  { name: 'api_key query parameter', re: /[?&]api_key=/i },
  { name: 'CoinGecko key format', re: /\bCG-[A-Za-z0-9]{20,}\b/ },
  { name: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

// Secret values: from the environment, else from the repo's .env (read here, never printed).
const values = new Map();
const envFile = path.resolve('../../.env');
const fromFile = existsSync(envFile)
  ? Object.fromEntries(
      readFileSync(envFile, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
        .filter(Boolean)
        .map((m) => [m[1], m[2].replace(/^['"]|['"]$/g, '')]),
    )
  : {};
for (const name of SERVER_ONLY) {
  const v = process.env[name] || fromFile[name];
  // Short values (flags, "1", "*") would match by chance; real keys and URLs are long.
  if (v && v.length >= 12) values.set(name, v);
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(js|mjs|css|html|json|txt|rsc|map)$/.test(entry)) yield p;
  }
}

if (!existsSync(path.join(dist, 'static'))) {
  console.error(`No build found at ${dist}. Run \`pnpm build\` first.`);
  process.exit(2);
}
const roots = [path.join(dist, 'static'), path.join(dist, 'server', 'app')].filter(existsSync);
let files = 0;
const findings = [];
for (const root of roots) {
  for (const file of walk(root)) {
    // Server route code is not sent to browsers; only its prerendered HTML and RSC payloads are.
    if (root.endsWith(path.join('server', 'app')) && /\.(js|mjs|map)$/.test(file)) continue;
    files++;
    const text = readFileSync(file, 'utf8');
    for (const r of rules) if (r.re.test(text)) findings.push(`${path.relative(dist, file)}: ${r.name}`);
    for (const [name, v] of values) if (text.includes(v)) findings.push(`${path.relative(dist, file)}: the value of ${name}`);
  }
}

console.log(`Scanned ${files} client files in ${path.relative(process.cwd(), dist) || dist}; checked ${rules.length} patterns and ${values.size} secret values.`);
if (findings.length) {
  console.error(`Possible secrets in the client bundle:\n  ${findings.join('\n  ')}`);
  process.exit(1);
}
console.log('No secret found in the client bundle.');
