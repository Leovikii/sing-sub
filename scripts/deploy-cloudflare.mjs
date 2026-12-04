import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as waitFor } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cloudflareApi, configureWorkerAccess, ensureWorker, hasDeployment, prepareAccessOrganization, prepareWorkerSubdomain, readAccountId, verifyPublicAccess, workerCustomOrigins } from './configure-cloudflare-access.mjs';

export const WORKSPACE_BUCKET_NAME = 'sing-sub-data';
const WORKER_NAME = 'sing-sub';
const REQUIRED_WORKER_SECRETS = ['ACCESS_ISSUER', 'ACCESS_AUDIENCE', 'SUBSCRIPTION_SIGNING_SECRET'];
const wranglerPath = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

const R2_BUCKET_NOT_FOUND_PATTERN = /\[code:\s*10006\]/;

export function runWrangler(args, options = {}) {
  const capture = options.capture === true;
  const allowFailure = options.allowFailure === true;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [wranglerPath, ...args], {
      env: options.environment || process.env,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';

    if (capture) {
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
    }
    child.on('error', reject);
    child.on('close', code => {
      const result = { code: code ?? 1, stdout, stderr };
      if (result.code !== 0 && !allowFailure) {
        reject(new Error(`Wrangler command failed: wrangler ${args.join(' ')}`));
        return;
      }
      resolve(result);
    });
  });
}

export function parseSecretNames(output) {
  const parsed = JSON.parse(output);
  if (!Array.isArray(parsed) || parsed.some(item => !item || typeof item.name !== 'string')) {
    throw new Error('Wrangler returned an invalid Worker secret list');
  }
  return new Set(parsed.map(item => item.name));
}

async function withTemporarySecrets(secrets, action) {
  const directory = await mkdtemp(join(tmpdir(), 'sing-sub-deploy-'));
  const path = join(directory, 'secrets.json');
  try {
    await writeFile(path, JSON.stringify(secrets), { encoding: 'utf8', mode: 0o600 });
    await chmod(path, 0o600).catch(() => undefined);
    return await action(path);
  } finally {
    await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }
}

function combinedOutput(result) {
  return `${result.stdout}\n${result.stderr}`;
}

async function readExistingSecretNames(run) {
  const result = await run(['secret', 'list', '--format', 'json'], {
    capture: true,
    allowFailure: true,
  });
  if (result.code === 0) return parseSecretNames(result.stdout);
  throw new Error('Unable to inspect Worker secrets. For a first deployment, configure Zero Trust with SING_SUB_ADMIN_EMAIL.');
}

async function ensureWorkspaceBucket(run) {
  const info = await run(['r2', 'bucket', 'info', WORKSPACE_BUCKET_NAME, '--json'], {
    capture: true,
    allowFailure: true,
  });
  if (info.code === 0) return false;
  if (!R2_BUCKET_NOT_FOUND_PATTERN.test(combinedOutput(info))) {
    throw new Error('Unable to inspect the R2 workspace bucket. Check the token permissions and enable R2 for the account.');
  }

  const created = await run(['r2', 'bucket', 'create', WORKSPACE_BUCKET_NAME], {
    capture: true,
    allowFailure: true,
  });
  if (created.code === 0) return true;

  // A concurrent first build may have created the bucket after the info request.
  const retry = await run(['r2', 'bucket', 'info', WORKSPACE_BUCKET_NAME, '--json'], {
    capture: true,
    allowFailure: true,
  });
  if (retry.code !== 0) {
    throw new Error('Unable to create or reuse the R2 workspace bucket');
  }
  return false;
}

async function readWorkerToken(run) {
  const result = await run(['auth', 'token', '--json'], { capture: true, allowFailure: true });
  if (result.code === 0) {
    try {
      const { token } = JSON.parse(result.stdout);
      if (typeof token === 'string' && token.trim()) return token.trim();
    } catch {
      // Wrangler's response may contain credentials, so do not expose parse errors.
    }
  }
  throw new Error('No Wrangler deployment token found. Configure Workers Builds authentication or set CLOUDFLARE_API_TOKEN for Worker and R2 operations.');
}

export async function deployCloudflare(options = {}) {
  const {
    SING_SUB_ACCESS_API_TOKEN: accessToken,
    SING_SUB_ADMIN_EMAIL: adminEmail,
    ...workerEnvironment
  } = options.environment || process.env;
  const runner = options.run || runWrangler;
  const run = (args, flags) => runner(args, { ...flags, environment: workerEnvironment });
  const request = options.request || fetch;
  const generateSecret = options.generateSecret || (() => randomBytes(32).toString('base64url'));
  const useSecretFile = options.withSecretFile || withTemporarySecrets;
  const email = adminEmail?.trim().toLowerCase();
  if (!email) {
    const existingNames = await readExistingSecretNames(run);
    if (!REQUIRED_WORKER_SECRETS.every(name => existingNames.has(name))) {
      throw new Error('Install Access first by setting SING_SUB_ADMIN_EMAIL and running the initial setup');
    }
    await run(['deploy']);
    return { configuredAccess: false };
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid SING_SUB_ADMIN_EMAIL');
  if (!accessToken?.trim()) throw new Error('The initial Access setup needs SING_SUB_ACCESS_API_TOKEN');
  const accessApi = cloudflareApi(accessToken.trim(), request);
  const workerToken = workerEnvironment.CLOUDFLARE_API_TOKEN || await readWorkerToken(run);
  const workerApi = cloudflareApi(workerToken, request);
  const accountId = await readAccountId(workerApi, workerEnvironment.CLOUDFLARE_ACCOUNT_ID);
  workerEnvironment.CLOUDFLARE_ACCOUNT_ID = accountId;
  const deployed = await hasDeployment(workerApi, accountId, WORKER_NAME);
  const customOrigins = deployed ? await workerCustomOrigins(workerApi, accountId, WORKER_NAME) : [];
  const existingNames = deployed ? await readExistingSecretNames(run) : new Set();
  if (deployed && !existingNames.has('SUBSCRIPTION_SIGNING_SECRET')) {
    throw new Error('The deployed Worker is missing SUBSCRIPTION_SIGNING_SECRET. Restore it before upgrading.');
  }
  const createdBucket = await ensureWorkspaceBucket(run);
  const issuer = await prepareAccessOrganization(accessApi, accountId);
  const subdomain = await prepareWorkerSubdomain(workerApi, accountId, workerEnvironment.SING_SUB_WORKERS_SUBDOMAIN);
  const workerId = await ensureWorker(workerApi, accountId, WORKER_NAME);
  const audience = await configureWorkerAccess(accessApi, accountId, workerId, WORKER_NAME, email);
  const secrets = { ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience };
  if (!existingNames.has('SUBSCRIPTION_SIGNING_SECRET')) secrets.SUBSCRIPTION_SIGNING_SECRET = generateSecret();

  await useSecretFile(secrets, path => run(['deploy', '--secrets-file', path]));
  const origin = `https://${WORKER_NAME}.${subdomain}.workers.dev`;
  await Promise.all([origin, ...customOrigins].map(url => verifyPublicAccess(url, issuer, request, options.wait || waitFor)));
  return { configuredAccess: true, createdBucket, origin };
}

const isDirectExecution = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectExecution) {
  deployCloudflare().then(result => {
    if (result.origin) console.log(`Cloudflare Access verified at ${result.origin}`);
  }).catch(error => {
    console.error(error instanceof Error ? error.message : 'Cloudflare deployment failed');
    process.exitCode = 1;
  });
}
