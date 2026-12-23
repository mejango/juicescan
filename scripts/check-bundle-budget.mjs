import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

// Startup is what the browser fetches before the app runs: index.html, its stylesheet, the module entry
// and every chunk the entry reaches through static imports. Lazy chunks (import()) count only in the total.
// Budgets sit about 2% above the measured build (startup 706,990 B gzip, total 2,016,156 B gzip). Raise them
// only with a reason in the commit. The registry keeping every retired contract generation (deploy-all 8ff50c2)
// measures startup 3,833,909 B raw and total 2,082,544 B gzip; only those two ceilings rose.
// Parity with juicebox.money (2026-11) adds pay card and review logic that must load with the project page:
// startup measures 722,045 B gzip, and the ceiling rose to about 2% above it.
// The old-pool position move, the raised-by-chain hover and the exact pay route choice load with the project page:
// startup measures 736,158 B gzip.
// Sticky recipients are named in split lists and the feed, which load with the project page: startup measures 739,059 B gzip.
// The Extras card that opens the deployment check, and the shared code its lazy module splits out: startup measures 740,085 B gzip.
// Polling less (the shared 30 s poll, the activity and pool-history probes, kept bridge leaves) loads with the project page: startup measures 741,180 B gzip.
// Hook, add-to-balance and Fund market split rows and the hook code check load with the project page: startup measures 742,418 B gzip.
// gzip 743_000 -> 744_000: Signal mode and the note's picture field (743_044 measured).
// gzip 744_000 -> 746_500: the link-icon Share, each feed row's share sheet and its ?activity= link (745_724 measured).
// gzip 746_500 -> 750_000: Community added ranking, Overview/Shop/detail value callout, Poster share review and Croptop feed cleanup (748_894 measured; modals stay lazy).
// raw 3_930_000 -> 3_935_000, gzip 750_000 -> 751_500: several calls on one chain in one Relayr bundle (batch merge, its pre-payment log check and proof; 3,930,198 raw, 750,593 gzip measured).
// gzip 751_500 -> 752_500: the Relayr quote is asked again when its server fails (751,551 measured).
// gzip 752_500 -> 753_500: not-enough-ETH checks read from the wallet's balance, before signing and in the payment picker (752,510 measured).
// raw 3_935_000 -> 3_940_000, gzip 753_500 -> 754_500: an item opens from the pay card and the feed, its dialog is wider, and a community item names its author (3,936,301 raw, 753,371 gzip measured).
const startupBudget = { raw: 3_940_000, gzip: 754_500 };

const budgets = {
  // Open-first states (pending review rows, busy buttons, stale-while-refreshing marks) measure 248,424 B raw, 50,173 B gzip.
  // The pay notice note, the held-writes list and the chart note measure 251,283 B raw, 50,786 B gzip.
  // The Sticky week fields and the deployment check's result list measure 252,240 B raw, 50,944 B gzip.
  'dist/style.css': { raw: 253_000, gzip: 51_100 },
  'dist/learn.html': { raw: 42_000, gzip: 12_200 },
  // The Build guide mirrors juicebox.money's 39 sections (2026-11); the page measures 114,994 B raw, 28,983 B gzip.
  'dist/build.html': { raw: 118_000, gzip: 30_000 },
  'dist/index.html': { raw: 20_000, gzip: 5_000 },
  'dist/pdf.min.mjs': { raw: 470_000, gzip: 140_000 },
  'dist/pdf.worker.min.mjs': { raw: 1_350_000, gzip: 400_000 },
  'dist/juicescan-card.png': { raw: 50_000, gzip: 50_000 }, // 1200 × 630 root share image
  'dist/jblogo-400.gif': { raw: 60_000, gzip: 60_000 }, // footer logo (2x of its 200px box)
};

const failures = [];
const gzipOf = async file => gzipSync(await readFile(file), { level: 9 }).byteLength;
for (const [file, budget] of Object.entries(budgets)) {
  const raw = (await stat(file)).size;
  const gzip = await gzipOf(file);
  console.log(`${file}: ${raw.toLocaleString()} B raw, ${gzip.toLocaleString()} B gzip`);
  if (raw > budget.raw) failures.push(`${file} raw ${raw} > ${budget.raw}`);
  if (gzip > budget.gzip) failures.push(`${file} gzip ${gzip} > ${budget.gzip}`);
}

// esbuild hoists every static import to the top of a module, so reading the leading import statements
// gives a module's static dependencies exactly.
function leadingImports(code) {
  const specifiers = [];
  const statement = /^\s*import\s*(?:[^;"']*?from\s*)?["']([^"']+)["'];?/;
  let rest = code;
  for (let match = statement.exec(rest); match; match = statement.exec(rest)) {
    specifiers.push(match[1]);
    rest = rest.slice(match[0].length);
  }
  return specifiers;
}

const html = await readFile('dist/index.html', 'utf8');
const attribute = (pattern) => [...html.matchAll(pattern)].map(match => join('dist', match[1].split('?')[0]));
const entries = attribute(/<script[^>]*type="module"[^>]*src="([^"]+)"/g);
const preloads = attribute(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g);
const stylesheets = attribute(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g);
if (entries.length !== 1) failures.push(`index.html must load exactly one module entry, found ${entries.length}`);
if (entries.some(file => !/^dist\/app-[A-Z0-9]+\.js$/.test(file))) failures.push(`index.html must load the app entry (dist/app-<hash>.js), found ${entries.join(', ')}`);
if (/<script(?![^>]*type="module")[^>]*src=/.test(html)) failures.push('index.html loads a classic script; the app ships as one ESM entry');

const closure = [];
async function walk(file) {
  if (closure.includes(file)) return;
  closure.push(file);
  for (const specifier of leadingImports(await readFile(file, 'utf8'))) {
    if (!specifier.startsWith('.')) failures.push(`${file} statically imports a non-relative module ${specifier}`);
    else await walk(join(dirname(file), specifier));
  }
}
for (const entry of entries) await walk(entry);
const unpreloaded = closure.slice(1).filter(file => !preloads.includes(file));
const unneeded = preloads.filter(file => !closure.includes(file));
if (unpreloaded.length) failures.push(`startup chunks without modulepreload: ${unpreloaded.join(', ')}`);
if (unneeded.length) failures.push(`modulepreload of chunks the entry does not import: ${unneeded.join(', ')}`);

const startupFiles = ['dist/index.html', ...stylesheets, ...closure];
let startupRaw = 0;
let startupGzip = 0;
for (const file of startupFiles) {
  startupRaw += (await stat(file)).size;
  startupGzip += await gzipOf(file);
}
console.log(`Startup (${startupFiles.length} files, ${closure.length} JS modules): ${startupRaw.toLocaleString()} B raw, ${startupGzip.toLocaleString()} B gzip (budget ${startupBudget.gzip.toLocaleString()} B).`);
if (startupRaw > startupBudget.raw) failures.push(`startup raw ${startupRaw} > ${startupBudget.raw}`);
if (startupGzip > startupBudget.gzip) failures.push(`startup gzip ${startupGzip} > ${startupBudget.gzip}`);

async function filesBelow(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(path) : [path];
  }));
  return nested.flat();
}

const distributionFiles = await filesBelow('dist');
const totalGzip = (await Promise.all(distributionFiles.map(gzipOf))).reduce((sum, size) => sum + size, 0);
// Live fee-buyback reviews: measured 2,238,685 B gzip.
// Revnet transfer copy + project 7 fixed TWAP window in the batch preset: measured 2,241,951 B gzip.
// Pinned Node 22.23.1 duration release: 2,244,789 B gzip; shared endpoints + official testnet origin:
// 2,244,915 B gzip (+126 B), app.js 9,983,374 B raw / 1,472,846 B gzip. Round total limit to the next 1 KB.
// SDK/native inventory measured total: 2,278,700 B gzip.
// Verification feedback measured total: 2,280,560 B gzip; round to the next 1 KB.
// Official SDK2.29/native actions measured total2,309,541 B gzip, +28,981 B versus the same-env baseline.
// Shared checkout measured2,312,787 B gzip, +3,317 B versus222c5f same-env distribution.
// SDK3.0.0 with the direct buy route removed: 2,313,459 B gzip.
// Open-first (2026-11): the pending review, handoff and placeholder code measures 2,125,335 B gzip in total.
// Shared .jb draft plus operator gates, header links and stats, and the not-found state: measured 2,135,380 B gzip.
// Simple flavor, held-writes list, per-chain pay notice, holdings chart and queue review lines: measured 2,141,685 B gzip.
// Splits and details review lines, and finishing a paid relayed launch's unfinished chains: measured 2,144,877 B gzip.
// A new Safe as owner or operator at launch (address prediction, the creation batch, on-chain verification, the signer editor): measured 2,149,531 B gzip.
// The old-pool move, raised by chain, the issuance preview and the lazy position editor: measured 2,153,861 B gzip.
// The two-sided market: its builders, the market mode of the add form and the market editor: measured 2,160,828 B gzip.
// Sticky recipients (labels, the editor option, launch checks, .jb rows) and claiming a market's fees: measured 2,166,166 B gzip.
// The deployment check (a lazy port of the SDK's checker, with its dialog): measured 2,173,201 B gzip.
// The wallet balance gate in the position and market editors: measured 2,174,171 B gzip.
const totalGzipBudget = 2_178_000;
if (totalGzip > totalGzipBudget) failures.push(`total distribution gzip ${totalGzip} > ${totalGzipBudget}`);
if (failures.length) {
  console.error(`Bundle budget exceeded:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Total distribution: ${totalGzip.toLocaleString()} B gzip (budget ${totalGzipBudget.toLocaleString()} B).`);
