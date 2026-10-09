import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!/^[a-f0-9]{32}$/.test(accountId ?? '')) throw new Error('Set CLOUDFLARE_ACCOUNT_ID.');
const credentials = await readFile(`${os.homedir()}/Library/Preferences/.wrangler/config/default.toml`, 'utf8');
const token = credentials.match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];
if (!token) throw new Error('Sign in with Wrangler first.');
const command = process.argv[2];
const createProject = command === '--create-project';
const projectStatus = command === '--project-status';
const address = createProject || projectStatus ? undefined : command;
const path = createProject
  ? `/accounts/${accountId}/pages/projects`
  : projectStatus ? `/accounts/${accountId}/pages/projects/portfolio-tracker`
    : address ? `/accounts/${accountId}/browser-rendering/content?cacheTTL=0` : `/accounts/${accountId}/subscriptions`;
if (address && !/^0x[a-f0-9]{40}$/i.test(address)) throw new Error('Provide a valid public EVM address.');
const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
  method: address || createProject ? 'POST' : 'GET',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  ...(createProject ? { body: JSON.stringify({ name: 'portfolio-tracker', production_branch: 'main' }) }
    : address ? { body: JSON.stringify({ url: `https://debank.com/profile/${address.toLowerCase()}`, gotoOptions: { waitUntil: 'networkidle2', timeout: 15000 }, waitForTimeout: 15000, actionTimeout: 25000 }) } : {}),
  signal: AbortSignal.timeout(55000)
});
const result = await response.json();
if (!response.ok || !result.success) {
  console.log(JSON.stringify({ status: response.status, errors: result.errors?.map(x => ({ code: x.code, message: x.message })) }));
  process.exitCode = 1;
} else if (createProject || projectStatus) {
  const { id, name, subdomain, production_branch, created_on } = result.result;
  console.log(JSON.stringify({ status: response.status, id, name, subdomain, production_branch, created_on,
    deployment: result.result.canonical_deployment ? {
      id: result.result.canonical_deployment.id,
      url: result.result.canonical_deployment.url,
      status: result.result.canonical_deployment.latest_stage?.status,
    } : null }));
} else if (address) {
  const directory = await mkdtemp(`${os.tmpdir()}/portfolio-debank-`);
  const output = `${directory}/${address.toLowerCase()}.html`;
  if (typeof result.result !== 'string') throw new Error('Unexpected Cloudflare content response.');
  await writeFile(output, result.result, { mode: 0o600 });
  console.log(JSON.stringify({ status: response.status, output, bytes: Buffer.byteLength(result.result), browserMs: response.headers.get('x-browser-ms-used') }));
} else {
  console.log(JSON.stringify(result.result.map(x => ({ id: x.id, price: x.price, currency: x.currency, ratePlan: x.rate_plan?.id, name: x.rate_plan?.public_name })), null, 2));
}
