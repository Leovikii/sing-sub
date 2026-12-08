import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const [source, destination, expectedHeadEtag, origin, ...additionalOrigins] = process.argv.slice(2);
if (!source || !destination || !expectedHeadEtag || !origin) {
  console.error('Usage: node scripts/prepare-workspace-upgrade.mjs <backup-dir> <new-output-dir> <head-etag> <https-origin> [additional-https-origins...]');
  process.exit(1);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false } });
const read = async name => JSON.parse(await readFile(join(source, name), 'utf8'));
const write = (name, value, indent) => writeFile(join(destination, name), `${JSON.stringify(value, null, indent)}\n`, { flag: 'wx', mode: 0o600 });

try {
  const { prepareUpgrade } = await server.ssrLoadModule('/worker/compat/v3.2.0/prepare-upgrade.ts');
  const head = await read('head.json');
  const result = await prepareUpgrade({ head, current: await read('current.json'),
    previous: head?.previousRevision ? await read('previous.json') : undefined, expectedHeadEtag, origin, additionalOrigins });
  await mkdir(destination, { mode: 0o700 });
  for (const { snapshot } of result.revisions) await write(`${snapshot.revisionId}.json`, snapshot);
  await write('head.json', result.head);
  await write('report.json', { ...result.report, revisions: result.revisions.map(({ snapshot, contentHash }) => ({
    revisionId: snapshot.revisionId, createdAt: snapshot.createdAt, contentHash,
  })) }, 2);
  console.log('Workspace upgrade candidates prepared. Review report.json before applying them.');
} catch (error) {
  const message = error instanceof Error ? error.message : '';
  const safeMessage = [
    'A valid 3.1 head document and its ETag are required',
    'Expected a matching 3.1 workspace revision',
    'The supplied current revision does not match the head chain or hash',
    'The existing public Worker origins must use HTTPS',
  ].includes(message)
    ? message : error instanceof Error ? error.name : 'unknown error';
  console.error(`Workspace upgrade preparation failed: ${safeMessage}`);
  process.exitCode = 1;
} finally {
  await server.close();
}
