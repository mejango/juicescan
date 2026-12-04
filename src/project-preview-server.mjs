import { boundedResponseBytes } from './bounded-response.js';
import { projectShareUrl } from './juicescan-share.js';
import { IPFS_PATH_GATEWAYS } from './ipfs-gateways.js';
import { BENDYSTRAW_MAINNET_HOST as MAINNET_HOST, BENDYSTRAW_TESTNET_HOST as TESTNET_HOST } from './bendystraw-endpoints.js';
import tokens from '../data/tokens.json' with { type: 'json' };

const CHAIN_IDS = Object.freeze({
  eth: 1,
  sep: 11155111,
  arb: 42161,
  arbsep: 421614,
  base: 8453,
  basesep: 84532,
  op: 10,
  opsep: 11155420,
});
const TESTNET_IDS = new Set([11155111, 421614, 84532, 11155420]);
const DEFAULT_PUBLIC_KEY = '3ZNJpGtazh5fwYoSW59GWDEj';
const PREVIEW_TIME_BUDGET_MS = 3500;
const MAX_JSON_BYTES = 512 * 1024;
const PROJECT_QUERY = `query ProjectPreview($projectId: Float!, $chainId: Float!, $version: Float!) {
  project(projectId: $projectId, chainId: $chainId, version: $version) {
    projectId chainId suckerGroupId paymentsCount name description projectTagline metadataUri metadata
    projectTokenBalances { items { token balance balanceUsd tokenSymbol decimals } }
  }
}`;

const GROUP_QUERY = `query ProjectPreviewGroup($id: String!) {
  suckerGroup(id: $id) {
    paymentsCount
    projects(limit: 100) { items { chainId projectTokenBalances { items { token balance balanceUsd tokenSymbol decimals } } } }
  }
}`;

export function parseProjectReference(value) {
  const match = /^([a-z]+|\d+):([1-9]\d*)$/i.exec(String(value || '').trim());
  if (!match) return null;
  const slug = match[1].toLowerCase();
  const chainId = CHAIN_IDS[slug] || Number(slug);
  const projectId = Number(match[2]);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return null;
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return null;
  return {
    slug,
    chainId,
    projectId,
    key: `${slug}:${projectId}`,
    network: TESTNET_IDS.has(chainId) ? 'testnet' : 'mainnet',
  };
}

function parseMetadata(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function ipfsPath(value) {
  const input = typeof value === 'string' ? value.trim() : '';
  if (!input) return null;
  const path = input.replace(/^ipfs:\/\//i, '').replace(/^https?:\/\/[^/]+\/ipfs\//i, '');
  if (path === input && /^[a-z][a-z\d+.-]*:/i.test(input)) return null;
  if (!/^[A-Za-z\d._~/-]{20,512}$/.test(path) || path.includes('..')) return null;
  return path;
}


async function fetchIpfsJson(uri, signal) {
  const path = ipfsPath(uri);
  if (!path) return null;
  for (const gateway of IPFS_PATH_GATEWAYS) {
    if (signal.aborted) break;
    try {
      const response = await fetch(gateway + path, {
        cache: 'no-store',
        signal,
      });
      if (!response.ok) continue;
      const bytes = await boundedResponseBytes(response, MAX_JSON_BYTES);
      const value = JSON.parse(new TextDecoder().decode(bytes));
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {
      // Try the next independent gateway.
    }
  }
  return null;
}

async function bendystrawQuery(network, query, variables, signal) {
  const host = network === 'testnet' ? TESTNET_HOST : MAINNET_HOST;
  const key = String(process.env.BENDYSTRAW_API_KEY || DEFAULT_PUBLIC_KEY).trim();
  const endpoint = key ? `${host}/${encodeURIComponent(key)}/graphql` : `${host}/graphql`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      accept: 'application/graphql-response+json, application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error(`Bendystraw returned ${response.status}`);
  const bytes = await boundedResponseBytes(response, MAX_JSON_BYTES);
  const body = JSON.parse(new TextDecoder().decode(bytes));
  if (body.errors?.length) throw new Error(String(body.errors[0]?.message || 'GraphQL error'));
  return body.data;
}

function formatRawAmount(raw, decimals) {
  const amount = BigInt(raw || 0);
  const places = BigInt(decimals);
  const scale = 10n ** places;
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(decimals, '0').slice(0, 4).replace(/0+$/, '');
  return `${whole.toLocaleString('en-US')}${fraction ? `.${fraction}` : ''}`;
}

// Listed tokens (ETH, USDC, ...) by chain, so the same token on several chains reads as one line.
const KNOWN_TOKENS = new Map(Object.entries(tokens).flatMap(([chainId, list]) =>
  list.map((token) => [`${chainId}:${token.address.toLowerCase()}`, token])));

function formatUsdScaled(raw) {
  const cents = BigInt(raw) / 10n ** 16n;
  return `$${(cents / 100n).toLocaleString('en-US')}.${(cents % 100n).toString().padStart(2, '0')}`;
}

// One line per held token across the deployments, each in its own symbol and decimals. Listed tokens merge
// across chains by symbol; any other token stays its own line, and one with no readable symbol counts in USD.
export function formatPreviewBalance(deployments) {
  const buckets = new Map();
  let unnamedUsd = 0n;
  if ((deployments || []).some((deployment) => !Array.isArray(deployment?.projectTokenBalances?.items))) return 'Unavailable';
  const rows = (deployments || []).flatMap((deployment) =>
    (deployment?.projectTokenBalances?.items || []).map((row) => ({ ...row, chainId: deployment.chainId })));
  for (const row of rows) {
    try {
      const address = String(row?.token || '').toLowerCase();
      const known = KNOWN_TOKENS.get(`${Number(row?.chainId)}:${address}`);
      const symbol = (typeof row?.tokenSymbol === 'string' ? row.tokenSymbol.trim() : '') || known?.symbol || '';
      const decimals = Number(row?.decimals ?? known?.decimals);
      if (!symbol || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 255) {
        if (row?.balanceUsd == null) return 'Unavailable';
        unnamedUsd += BigInt(row.balanceUsd);
        continue;
      }
      if (row.balance == null) return 'Unavailable';
      const key = known ? `${known.symbol}:${decimals}` : `${row.chainId}:${address}:${decimals}`;
      const current = buckets.get(key);
      buckets.set(key, {
        symbol,
        decimals,
        amount: (current?.amount || 0n) + BigInt(row.balance),
      });
    } catch {
      return 'Unavailable';
    }
  }
  const held = [...buckets.values()].filter((bucket) => bucket.amount > 0n);
  const values = (held.length || unnamedUsd > 0n ? held : [...buckets.values()])
    .sort((left, right) => left.symbol.localeCompare(right.symbol))
    .map((bucket) => `${formatRawAmount(bucket.amount, bucket.decimals)} ${bucket.symbol}`);
  if (unnamedUsd > 0n) values.push(formatUsdScaled(unnamedUsd));
  if (!values.length) return 'Unavailable';
  if (values.length <= 2) return values.join(' + ');
  return `${values.slice(0, 2).join(' + ')} + ${values.length - 2} more`;
}

export function projectPreviewSlogan(...values) {
  for (const value of values) {
    const text = typeof value === 'string'
      ? value
          .replace(/<br\s*\/?>/giu, ' ')
          .replace(/<[^>]+>/gu, ' ')
          .replace(/&amp;/gu, '&')
          .replace(/&quot;/gu, '"')
          .replace(/&#39;|&apos;/gu, "'")
          .replace(/&nbsp;/gu, ' ')
          .replace(/\s+/gu, ' ')
          .trim()
      : '';
    if (text) return text.slice(0, 240);
  }
  return '';
}

export async function loadProjectPreview(reference) {
  // Keep long-running upstreams within one crawler request budget.
  const signal = AbortSignal.timeout(PREVIEW_TIME_BUDGET_MS);
  const projectResult = await bendystrawQuery(reference.network, PROJECT_QUERY, {
    projectId: reference.projectId,
    chainId: reference.chainId,
    version: 6,
  }, signal);
  const project = projectResult?.project;
  if (!project || project.chainId !== reference.chainId || project.projectId !== reference.projectId) return null;

  const [freshMetadata, groupResult] = await Promise.all([
    fetchIpfsJson(project.metadataUri, signal).catch(() => null),
    project.suckerGroupId
      ? bendystrawQuery(reference.network, GROUP_QUERY, { id: project.suckerGroupId }, signal).catch(
          () => null,
        )
      : Promise.resolve(null),
  ]);
  const metadata = { ...parseMetadata(project.metadata), ...(freshMetadata || {}) };
  const group = groupResult?.suckerGroup;
  const deployments = group?.projects?.items?.length ? group.projects.items : [project];
  const name = String(metadata.name || project.name || `Project ${reference.projectId}`).trim();
  const tagline = projectPreviewSlogan(
    metadata.projectTagline,
    metadata.tagline,
    metadata.description,
    project.projectTagline,
    project.description,
  );

  const payments = group?.paymentsCount ?? project.paymentsCount;
  return {
    name: name.slice(0, 120),
    tagline: tagline.slice(0, 240),
    balance: formatPreviewBalance(deployments),
    paymentsCount: payments != null && Number.isSafeInteger(Number(payments)) && Number(payments) >= 0 ? Number(payments) : null,
  };
}

function escapeHtmlAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function injectProjectPreviewMeta(html, reference, preview) {
  const pageUrl = projectShareUrl(reference.chainId, reference.projectId);
  const imageUrl = pageUrl + '/card.png';
  const name = preview?.name || `Project #${reference.projectId} on chain ${reference.chainId}`;
  const title = `${name} | Juicescan`;
  const facts = [];
  if (preview?.balance && preview.balance !== 'Unavailable') facts.push('Balance ' + preview.balance);
  if (preview?.paymentsCount != null) facts.push(`${preview.paymentsCount.toLocaleString('en-US')} ${preview.paymentsCount === 1 ? 'payment' : 'payments'}`);
  const description = [preview?.tagline, facts.join(', ')].filter(Boolean).join(' — ') || `View ${name} on Juicescan.`;
  const imageAlt = `${name} on Juicescan`;
  const tags = [
    `<meta name="description" content="${escapeHtmlAttribute(description)}" data-project-preview>`,
    `<meta property="og:type" content="website" data-project-preview>`,
    `<meta property="og:title" content="${escapeHtmlAttribute(title)}" data-project-preview>`,
    `<meta property="og:description" content="${escapeHtmlAttribute(description)}" data-project-preview>`,
    `<meta property="og:url" content="${escapeHtmlAttribute(pageUrl)}" data-project-preview>`,
    `<meta property="og:image" content="${escapeHtmlAttribute(imageUrl)}" data-project-preview>`,
    `<meta property="og:image:alt" content="${escapeHtmlAttribute(imageAlt)}" data-project-preview>`,
    '<meta property="og:image:type" content="image/png" data-project-preview>',
    '<meta property="og:image:width" content="1200" data-project-preview>',
    '<meta property="og:image:height" content="630" data-project-preview>',
    '<meta name="twitter:card" content="summary_large_image" data-project-preview>',
    `<meta name="twitter:title" content="${escapeHtmlAttribute(title)}" data-project-preview>`,
    `<meta name="twitter:description" content="${escapeHtmlAttribute(description)}" data-project-preview>`,
    `<meta name="twitter:image:alt" content="${escapeHtmlAttribute(imageAlt)}" data-project-preview>`,
    `<meta name="twitter:image" content="${escapeHtmlAttribute(imageUrl)}" data-project-preview>`,
  ].join('\n');
  const projectShell = html.replace(/<meta\b[^>]*\bdata-default-preview\b[^>]*>\s*/giu, '');
  return projectShell.replace(/<title>[^<]*<\/title>/i, () => `<title>${escapeHtmlAttribute(title)}</title>`)
    .replace('<head>', () => `<head>\n${tags}`);
}
