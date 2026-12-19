import { randomBytes } from 'node:crypto';
import { access, chmod, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as waitFor } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';
import { cloudflareApi, configureWorkerAccess, ensureWorker, hasDeployment, prepareAccessOrganization, prepareWorkerSubdomain, readAccountId, verifyPublicAccess, workerCustomOrigins } from './configure-cloudflare-access.mjs';

const deploymentConfig = unstable_readConfig({ config: fileURLToPath(new URL('../wrangler.toml', import.meta.url)) });
const workerName = deploymentConfig.name;
const workspaceBucketName = deploymentConfig.r2_buckets.find(bucket => bucket.binding === 'WORKSPACE_BUCKET')?.bucket_name;
const configuredCustomOrigins = (deploymentConfig.routes ?? []).flatMap(route => {
  if (typeof route === 'string' || !('custom_domain' in route) || !route.custom_domain) return [];
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/i.test(route.pattern)) throw new Error('Invalid configured Worker custom domain');
  return [`https://${route.pattern}`];
});
const REQUIRED_WORKER_SECRETS = ['ACCESS_ISSUER', 'ACCESS_AUDIENCE', 'SUBSCRIPTION_SIGNING_SECRET'];
const wranglerPath = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

/** @typedef {{capture?: boolean, allowFailure?: boolean, environment?: NodeJS.ProcessEnv}} WranglerOptions */
/** @typedef {{code: number, stdout: string, stderr: string}} WranglerResult */
/** @param {string[]} args @param {WranglerOptions} [options] @returns {Promise<WranglerResult>} */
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
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', chunk => { stdout += chunk; });
      child.stderr?.on('data', chunk => { stderr += chunk; });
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

/** @param {Record<string, string>} secrets @param {(path: string) => Promise<unknown>} action */
async function withTemporarySecrets(secrets, action) {
  const directory = await mkdtemp(join(tmpdir(), 'sing-sub-deploy-'));
  const path = join(directory, 'secrets.json');
  let cleanup;
  const remove = () => cleanup ??= (async () => {
    await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  })();
  const onInterrupt = () => { process.exitCode = 130; void remove().catch(() => undefined); };
  const onTerminate = () => { process.exitCode = 143; void remove().catch(() => undefined); };
  let failed = false;
  try {
    await writeFile(path, JSON.stringify(secrets), { encoding: 'utf8', mode: 0o600 });
    await chmod(path, 0o600).catch(() => undefined);
    process.once('SIGINT', onInterrupt);
    process.once('SIGTERM', onTerminate);
    return await action(path);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    await remove().catch(error => { if (!failed) throw error; });
  }
}

async function readExistingSecretNames(run) {
  const result = await run(['secret', 'list', '--format', 'json'], {
    capture: true,
    allowFailure: true,
  });
  if (result.code === 0) return parseSecretNames(result.stdout);
  throw new Error('Unable to inspect Worker secrets. For a first deployment, configure Zero Trust with SING_SUB_ADMIN_EMAIL.');
}

async function ensureWorkspaceBucket(api, accountId, bucketName) {
  const collection = `/accounts/${accountId}/r2/buckets`;
  const path = `${collection}/${encodeURIComponent(bucketName)}`;
  if (await api(path, { missing: true })) return false;
  try {
    await api(collection, { method: 'POST', body: { name: bucketName } });
    return true;
  } catch (error) {
    if (await api(path, { missing: true })) return false;
    throw error;
  }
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

/** @param {{ environment?: NodeJS.ProcessEnv, run?: typeof runWrangler, request?: typeof fetch,
 * generateSecret?: () => string, withSecretFile?: typeof withTemporarySecrets, wait?: (ms: number) => Promise<unknown> }} [options] */
export async function deployCloudflare(options = {}) {
  const {
    SING_SUB_ACCESS_API_TOKEN: accessToken,
    SING_SUB_ADMIN_EMAIL: adminEmail,
    SING_SUB_RECONFIGURE_ACCESS: reconfigure,
    ...workerEnvironment
  } = options.environment || process.env;
  const runner = options.run || runWrangler;
  const run = (args, flags) => runner(args, { ...flags, environment: workerEnvironment });
  const request = options.request || fetch;
  const generateSecret = options.generateSecret || (() => randomBytes(32).toString('base64url'));
  const useSecretFile = options.withSecretFile || withTemporarySecrets;
  if (!workerName || !workspaceBucketName) throw new Error('Configure the Worker name and WORKSPACE_BUCKET in wrangler.toml');
  const workerToken = workerEnvironment.CLOUDFLARE_API_TOKEN?.trim() || await readWorkerToken(run);
  const workerApi = cloudflareApi(workerToken, request);
  const accountId = await readAccountId(workerApi, workerEnvironment.CLOUDFLARE_ACCOUNT_ID);
  workerEnvironment.CLOUDFLARE_ACCOUNT_ID = accountId;
  const deployed = await hasDeployment(workerApi, accountId, workerName);
  const existingNames = deployed ? await readExistingSecretNames(run) : new Set();
  if (deployed && !existingNames.has('SUBSCRIPTION_SIGNING_SECRET')) {
    throw new Error('The deployed Worker is missing SUBSCRIPTION_SIGNING_SECRET. Restore it before upgrading.');
  }
  if (deployed && reconfigure !== '1') {
    if (!REQUIRED_WORKER_SECRETS.every(name => existingNames.has(name))) {
      throw new Error('Restore missing Access bindings or explicitly reconfigure Access before upgrading.');
    }
    await run(['deploy']);
    return { configuredAccess: false };
  }
  const email = adminEmail?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Set SING_SUB_ADMIN_EMAIL in Build variables and secrets.');
  if (!accessToken?.trim()) throw new Error('The initial Access setup needs SING_SUB_ACCESS_API_TOKEN');
  const accessApi = cloudflareApi(accessToken.trim(), request);
  const customOrigins = new Set([...configuredCustomOrigins, ...await workerCustomOrigins(workerApi, accountId, workerName)]);
  const createdBucket = await ensureWorkspaceBucket(workerApi, accountId, workspaceBucketName);
  const issuer = await prepareAccessOrganization(accessApi, accountId);
  const subdomain = await prepareWorkerSubdomain(workerApi, accountId, workerEnvironment.SING_SUB_WORKERS_SUBDOMAIN);
  const workerId = await ensureWorker(workerApi, accountId, workerName);
  const origin = `https://${workerName}.${subdomain}.workers.dev`;
  const origins = [...new Set([...(deploymentConfig.workers_dev === false ? [] : [origin]), ...customOrigins])];
  if (!origins.length) throw new Error('Configure at least one Worker entry before publishing.');
  const application = await configureWorkerAccess(accessApi, accountId, workerId, workerName, email, origins);
  const { audience } = application;
  /** @type {Record<string, string>} */
  const secrets = { ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience };
  if (!existingNames.has('SUBSCRIPTION_SIGNING_SECRET')) secrets.SUBSCRIPTION_SIGNING_SECRET = generateSecret();

  await useSecretFile(secrets, path => run(['deploy', '--secrets-file', path]));
  await Promise.all(origins.map(url => verifyPublicAccess(url, issuer, request, options.wait || waitFor, application)));
  return { configuredAccess: true, createdBucket, origin: origins[0] };
}

const entry = process.argv[1] && resolve(process.argv[1]);
const scriptPath = fileURLToPath(import.meta.url);
const isDirectExecution = process.platform === 'win32' ? entry?.toLowerCase() === scriptPath.toLowerCase() : entry === scriptPath;
if (isDirectExecution) {
  access(new URL('../dist/index.html', import.meta.url)).catch(() => {
    throw new Error('Production assets are missing. Run npm run build before deploying.');
  }).then(() => deployCloudflare()).then(result => {
    if (result.origin) console.log(`Access entry protection checked at ${result.origin}`);
  }).catch(error => {
    console.error(error instanceof Error ? error.message : 'Cloudflare deployment failed');
    process.exitCode = 1;
  });
}
