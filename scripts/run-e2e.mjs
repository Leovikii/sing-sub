import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { fileURLToPath, URL } from 'node:url';
import { createServer, preview } from 'vite';

const cliArguments = process.argv.slice(2);
const production = cliArguments.includes('--production');
const testArguments = cliArguments.filter(argument => argument !== '--production');
if (production) await access(new URL('../dist/index.html', import.meta.url)).catch(() => {
  throw new Error('Production assets are missing. Run npm run build first.');
});
const server = production
  ? await preview({ preview: { host: '127.0.0.1', port: 0 } })
  : await createServer({
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
    },
  });

try {
  if ('listen' in server) await server.listen();
  const baseURL = server.resolvedUrls?.local[0];
  if (!baseURL) throw new Error('Vite did not expose a local test URL');

  const playwrightCli = fileURLToPath(new URL('../node_modules/@playwright/test/cli.js', import.meta.url));
  const child = spawn(process.execPath, [playwrightCli, 'test', ...testArguments], {
    cwd: process.cwd(),
    env: { ...process.env, PLAYWRIGHT_BASE_URL: baseURL },
    stdio: 'inherit',
  });

  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 1)));
    });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
} finally {
  await server.close();
}
