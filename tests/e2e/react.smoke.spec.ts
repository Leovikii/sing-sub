import type { EntityMetadata } from '../../shared';
import { expect, test, type Page, type Request } from '@playwright/test';

const settings = {
  subToken: 'subscription-token',
  userLogin: 'sing-sub-user',
  userAvatar: '',
};

interface ReactApiMock {
  authenticated: boolean;
  connected: boolean;
  loginRequests: Request[];
  logoutRequests: Request[];
  settingsRequests: Request[];
  connectionRequests: Request[];
  compilerRequests: Request[];
  fileRequests: Request[];
  assets: Array<{ path: string; note: string; updatedAt?: string }>;
  templates: Array<{ path: string; note: string; updatedAt?: string }>;
  previewRequests: Request[];
  rulesets: Array<{ path: string; note: string; updatedAt?: string }>;
  contents: Record<string, string>;
  syncRequests: Request[];
  syncStatus: 'never' | 'conflict' | 'local-ahead' | 'remote-ahead';
  stateRequests: Request[];
  metadataRequests: Request[];
  metadata: Record<string, EntityMetadata>;
  profiles: Array<Record<string, unknown>>;
  revision: number;
  buildStatus: 'none' | 'failed' | 'ready';
  buildRequests: Request[];
}

async function mockReactApi(page: Page, setupRequired = true): Promise<ReactApiMock> {
  await page.addInitScript(() => {
    localStorage.setItem('sing-sub.locale', 'zh-CN');
    localStorage.setItem('sing-sub.appearance', 'light');
  });

  const state: ReactApiMock = {
    authenticated: false,
    connected: false,
    loginRequests: [],
    logoutRequests: [],
    settingsRequests: [],
    connectionRequests: [],
    compilerRequests: [],
    fileRequests: [],
    assets: [],
    templates: [],
    previewRequests: [],
    rulesets: [],
    contents: {},
    syncRequests: [],
    syncStatus: 'local-ahead',
    stateRequests: [],
    metadataRequests: [], metadata: {},
    profiles: [],
    revision: 1,
    buildStatus: 'none',
    buildRequests: [],
  };

  const assetData = (path: string) => {
    const asset = [...state.assets, ...state.templates, ...state.rulesets].find(item => item.path === path);
    const body = JSON.parse(state.contents[path] ?? '{"inbounds":[],"outbounds":[]}');
    const metadata: EntityMetadata = structuredClone(state.metadata[path] ?? { note: asset?.note ?? '' });
    // Fixtures from earlier versions are projected just as the Worker upgrade boundary does.
    if (body._sing_sub) {
      metadata.note ??= body._sing_sub.note;
      metadata.editor = { ruleset: { manual: body._sing_sub.manual ?? {}, sources: (body._sing_sub.sources ?? []).map((source: { url: string; interval_hours: 0; last_updated?: string }) => ({ url: source.url, intervalHours: source.interval_hours, lastFetchedAt: source.last_updated })) } };
    }
    delete body.note; delete body._sing_sub;
    return { content: JSON.stringify(body, null, 2), metadata };
  };

  const apiPattern = new URL('/api/**', process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:4173').toString();
  await page.route(apiPattern, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const respond = (data: unknown) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data }),
    });

    if (pathname === '/api/bootstrap') {
      await respond(state.authenticated
        ? { settings, state: { profiles: state.profiles }, revision: `revision-${state.revision}`, setupRequired: false }
        : { settings: null, setupRequired });
      return;
    }

    if (pathname === '/api/login' && request.method() === 'POST') {
      state.loginRequests.push(request);
      state.authenticated = true;
      await respond({ ...settings, revision: 'revision-1' });
      return;
    }

    if (pathname === '/api/logout' && request.method() === 'POST') {
      state.logoutRequests.push(request);
      state.authenticated = false;
      await respond({ ok: true });
      return;
    }

    if (pathname === '/api/settings' && request.method() === 'PUT') {
      state.settingsRequests.push(request);
      await respond({ ...settings, subToken: 'rotated-token', revision: 'revision-2' });
      return;
    }

    if (pathname === '/api/state' && request.method() === 'GET') {
      await respond({ state: { profiles: state.profiles }, revision: `revision-${state.revision}` });
      return;
    }

    if (pathname === '/api/state' && request.method() === 'PUT') {
      state.stateRequests.push(request);
      state.profiles = request.postDataJSON().state.profiles;
      state.revision += 1;
      await respond({ revision: `revision-${state.revision}` });
      return;
    }

    if (pathname === '/api/preview' && request.method() === 'POST') {
      state.previewRequests.push(request);
      const profile = request.postDataJSON();
      await respond({ content: JSON.stringify({ profile: profile.name, outbounds: [] }, null, 2) });
      return;
    }

    if (pathname === '/api/github-sync' && request.method() === 'GET') {
      await respond({
        connected: state.connected,
        repository: state.connected ? 'example/private-config' : undefined,
        defaultBranch: state.connected ? 'main' : undefined,
        status: state.connected ? state.syncStatus : 'never',
        local: {
          revision: 'revision-1',
          contentHash: 'local-hash',
          changedFromBase: false,
          changes: { added: [], modified: [], deleted: [] },
        },
        remote: state.connected ? {
          revision: 'remote-1',
          contentHash: 'remote-hash',
          changedFromBase: false,
          changes: { added: [], modified: [], deleted: [] },
        } : undefined,
        sameContent: false,
        canPush: state.connected && state.syncStatus === 'local-ahead',
        canPull: state.connected && state.syncStatus === 'remote-ahead',
        requiresResolution: state.connected && ['never', 'conflict'].includes(state.syncStatus),
      });
      return;
    }

    if (['/api/github-sync/push', '/api/github-sync/pull'].includes(pathname) && request.method() === 'POST') {
      state.syncRequests.push(request);
      if (pathname.endsWith('/pull')) {
        state.profiles = [{ name: 'Pulled profile', templateUrl: '', nodesPath: '', rules: [], inboundRules: [] }];
        state.revision = 2;
      }
      await respond({
        action: 'pushed', revision: 'revision-2', remoteRevision: 'remote-2', contentHash: 'local-hash',
        changes: { added: [], modified: [], deleted: [] },
      });
      return;
    }

    if (pathname === '/api/github-sync/connection' && request.method() === 'PUT') {
      state.connectionRequests.push(request);
      state.connected = true;
      await respond({ connected: true, repository: 'example/private-config', defaultBranch: 'main' });
      return;
    }

    if (pathname === '/api/github-sync/connection' && request.method() === 'DELETE') {
      state.connectionRequests.push(request);
      state.connected = false;
      await respond({ connected: false });
      return;
    }

    if (pathname === '/api/srs-compiler' && request.method() === 'GET') {
      await respond({
        connected: state.connected,
        repository: state.connected ? 'example/private-config' : undefined,
        defaultBranch: state.connected ? 'main' : undefined,
        enabled: false,
        status: 'disabled',
        workflowVersion: 1,
      });
      return;
    }

    if (pathname === '/api/srs-compiler' && request.method() === 'PUT') {
      state.compilerRequests.push(request);
      await respond({
        connected: true,
        repository: 'example/private-config',
        defaultBranch: 'main',
        enabled: request.postDataJSON().enabled,
        status: request.postDataJSON().enabled ? 'ready' : 'disabled',
        workflowVersion: 1,
      });
      return;
    }

    if (/^\/api\/rulesets\/[^/]+\/build$/.test(pathname) && request.method() === 'GET') {
      const rulesetId = decodeURIComponent(pathname.split('/')[3]);
      await respond({
        revision: `revision-${state.revision}`,
        rulesetId,
        status: state.buildStatus,
        compilerAvailable: true,
        formats: { source: true, binary: state.buildStatus === 'ready' },
        build: null,
      });
      return;
    }

    if (/^\/api\/rulesets\/[^/]+\/build$/.test(pathname) && request.method() === 'POST') {
      state.buildRequests.push(request);
      state.buildStatus = 'ready';
      await respond({ accepted: true, jobId: 'job-ruleset' });
      return;
    }

    if (pathname === '/api/metadata' && request.method() === 'PUT') {
      state.metadataRequests.push(request);
      const command = request.postDataJSON();
      if (command.operation === 'order') {
        const key = command.kind === 'nodes' ? 'assets' : command.kind as 'templates' | 'rulesets';
        state[key] = command.paths.map((path: string, order: number) => ({ ...state[key].find(item => item.path === path)!, order }));
      } else state.metadata[command.path] = { ...state.metadata[command.path], display: { outboundOrder: command.outboundOrder } };
      state.revision += 1;
      await respond({ revision: `revision-${state.revision}` }); return;
    }

    if (pathname === '/api/assets' && request.method() === 'GET') {
      await respond({ nodes: state.assets, templates: state.templates, rulesets: state.rulesets });
      return;
    }

    if (pathname === '/api/template') {
      const path = new URL(request.url()).searchParams.get('source') ?? '';
      const data = assetData(path);
      await respond({ content: JSON.parse(data.content), metadata: data.metadata });
      return;
    }

    if (pathname === '/api/file' && request.method() === 'GET') {
      const path = new URL(request.url()).searchParams.get('path') ?? '';
      const asset = [...state.assets, ...state.templates, ...state.rulesets].find((item) => item.path === path);
      if (!asset) {
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'ASSET_NOT_FOUND' } }),
        });
        return;
      }
      await respond({
        ...assetData(path),
        sha: `revision-${state.revision}`,
      });
      return;
    }

    if (pathname === '/api/file' && request.method() === 'PUT') {
      state.fileRequests.push(request);
      const payload = request.postDataJSON();
      const isRuleset = payload.path.startsWith('sing-sub/rulesets/');
      const isTemplate = payload.path.startsWith('sing-sub/templates/');
      const target = isRuleset ? state.rulesets : isTemplate ? state.templates : state.assets;
      const oldIndex = target.findIndex(item => item.path === (payload.oldPath ?? payload.path));
      const next = [...target];
      const summary = { path: payload.path, note: payload.metadata?.note ?? '', updatedAt: new Date().toISOString() };
      if (oldIndex < 0) next.push(summary); else next[oldIndex] = summary;
      if (isRuleset) state.rulesets = next; else if (isTemplate) state.templates = next; else state.assets = next;
      if (payload.oldPath) { delete state.contents[payload.oldPath]; delete state.metadata[payload.oldPath]; }
      state.contents[payload.path] = payload.content;
      state.metadata[payload.path] = payload.metadata ?? {};
      state.revision += 1;
      await respond({ success: true, revision: `revision-${state.revision}`, content: payload.content });
      return;
    }

    if (pathname === '/api/file' && request.method() === 'DELETE') {
      state.fileRequests.push(request);
      const path = new URL(request.url()).searchParams.get('path');
      state.assets = state.assets.filter((item) => item.path !== path);
      state.rulesets = state.rulesets.filter((item) => item.path !== path);
      if (path) delete state.contents[path];
      await respond({ success: true, revision: 'revision-2' });
      return;
    }

    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }),
    });
  });

  return state;
}

async function login(page: Page, state: ReactApiMock) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '初始化工作区' })).toBeVisible();
  await page.getByRole('textbox', { name: '管理员口令', exact: true }).fill('test-admin-password');
  await page.getByRole('button', { name: '初始化', exact: true }).click();

  await expect.poll(() => state.loginRequests.length).toBe(1);
  expect(state.loginRequests[0].postDataJSON()).toEqual({ adminPassword: 'test-admin-password' });
  await expect(page).toHaveURL(/\/#\/profiles$/);
  await expect(page.getByRole('heading', { name: '配置', exact: true })).toBeVisible();
}

test('React entry initializes with a password-only request and guarded route', async ({ page }) => {
  const state = await mockReactApi(page);
  await login(page, state);
  await expect(page.getByRole('navigation', { name: '主导航', includeHidden: true }).first()).toBeAttached();
  const brandIcon = page.getByTestId('app-brand-icon');
  await expect(brandIcon).toBeVisible();
  await expect(brandIcon).toHaveAttribute('src', '/favicon.svg');
  const brandIconBox = await brandIcon.boundingBox();
  expect(brandIconBox).not.toBeNull();
  expect(brandIconBox!.width).toBe(36);
  expect(brandIconBox!.height).toBe(36);
  await page.goto('/#/settings/about');
  await expect(page).toHaveURL(/\/settings\/general$/);
  await expect(page.getByRole('main').getByText('v3.1.9', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/Leovikii/sing-sub');
});

test('React resource times separate configuration edits from source refreshes across viewports', async ({ page }, testInfo) => {
  const state = await mockReactApi(page);
  const now = new Date('2026-10-13T06:30:00Z');
  await page.clock.install({ time: now });
  const updatedAt = '2026-10-13T06:28:00Z';
  state.assets = [
    { path: 'sing-sub/nodes/recent.json', note: '备注说明 '.repeat(30), updatedAt },
    { path: 'sing-sub/nodes/legacy.json', note: '' },
    { path: 'sing-sub/nodes/old.json', note: '', updatedAt: '2026-08-01T00:00:00Z' },
  ];
  state.templates = [{ path: 'sing-sub/templates/template.json', note: '', updatedAt }];
  const path = 'sing-sub/rulesets/timed.json';
  state.rulesets = [{ path, note: '', updatedAt }];
  state.contents[path] = JSON.stringify({ version: 2, rules: [], _sing_sub: { sources: [
    { url: 'https://example.com/a.json', interval_hours: 24, last_updated: '2026-10-13T05:30:00Z' },
    { url: 'https://example.com/b.json', interval_hours: 24 },
  ] } });
  const consoleErrors: string[] = [];
  page.on('pageerror', error => consoleErrors.push(error.message));
  await login(page, state);
  await page.goto('/#/resources/nodes');
  const card = page.getByRole('article', { name: 'recent', exact: true });
  await expect(card).toContainText('2分钟前');
  await expect(card).not.toContainText('上次修改');
  await expect(page.getByRole('article', { name: 'legacy', exact: true })).toContainText('时间未记录');
  await expect(page.getByRole('article', { name: 'old', exact: true })).toContainText('2026');
  await page.clock.fastForward(60_000);
  await expect(card).toContainText('3分钟前');
  const timestamp = card.locator('time');
  await card.getByRole('button', { name: '更多操作', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(timestamp).toBeFocused();
  await expect(page.getByRole('tooltip')).toContainText(/GMT|UTC/);
  if (testInfo.project.name === 'mobile-chromium') {
    await timestamp.blur();
    await timestamp.tap();
    await expect(page.getByRole('tooltip')).toContainText('2026');
  }
  await card.getByRole('button', { name: '预览 recent', exact: true }).click();
  await expect(page.getByRole('dialog').locator('time')).toContainText(/2026.*(GMT|UTC)/);
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await page.goto('/#/resources/templates');
  await expect(page.getByRole('article', { name: 'template' })).toContainText('3分钟前');
  await page.goto('/#/resources/rulesets');
  const ruleCard = page.getByRole('article', { name: 'timed', exact: true });
  await expect(ruleCard).toContainText('3分钟前');
  await expect(ruleCard).not.toContainText('来源更新');
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await ruleCard.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const controls = dialog.getByTestId('ruleset-source-controls');
  await expect(controls).toContainText('来源更新：1小时前');
  await expect(dialog.getByText('来源更新：未记录', { exact: true })).toBeVisible();
  await expect(dialog.getByText('https://example.com/b.json', { exact: true })).toBeVisible();
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  }
  await page.screenshot({ path: testInfo.outputPath('ruleset-times.png'), fullPage: true });
  await page.setViewportSize({ width: 320, height: 900 });
  await expect.poll(() => dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await controls.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('ruleset-times-320.png'), fullPage: true });
  await dialog.getByRole('textbox', { name: '备注', exact: true }).fill('Modified manually');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(ruleCard.locator('time')).not.toHaveAttribute('datetime', updatedAt);
  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(ruleCard.locator('time')).toHaveAttribute('aria-label', /Last modified:/);
  await expect(ruleCard).not.toContainText('Last modified:');
  await page.getByRole('button', { name: 'Switch color scheme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await expect(ruleCard.locator('time')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('resource-times-dark-en.png'), fullPage: true });
  expect(state.fileRequests).toHaveLength(1);
  expect(consoleErrors).toEqual([]);
});

test('React entry persists language and color scheme with native Mantine controls', async ({ page }) => {
  const entryModule = /\/(?:assets\/[^/]+\.js|src-react\/main\.tsx)(?:\?|$)/;
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route(entryModule, route => route.abort());
  await page.goto('/#/connect');
  await expect(page.locator('#react-root')).toBeEmpty();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(30, 30, 46)');
  await page.unroute(entryModule);

  await mockReactApi(page, false);
  await page.reload();

  await page.getByRole('button', { name: '切换颜色模式', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(30, 30, 46)');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(30, 30, 46)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#1e1e2e');

  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await expect(page.getByRole('heading', { name: 'Administrator sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCSS('background-color', 'rgb(245, 194, 231)');
  await page.getByRole('button', { name: 'Switch color scheme', exact: true }).click();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f7f7f8');
});

test('React resource tabs support keyboard, history, and responsive layouts', async ({ page, isMobile }) => {
  const state = await mockReactApi(page);
  await login(page, state);

  const navigation = page.getByRole('navigation', { name: '主导航' });
  if (isMobile) await page.getByRole('button', { name: '打开导航', exact: true }).click();
  await expect(navigation.getByRole('link')).toHaveCount(4);
  await navigation.getByRole('link', { name: '资源', exact: true }).click();
  if (isMobile) await expect(page.getByRole('dialog', { name: '主导航' })).toBeHidden();
  await expect(page).toHaveURL(/\/resources\/nodes$/);
  await expect(page.getByRole('heading', { name: '资源', exact: true })).toBeVisible();

  const routeSurface = page.getByTestId('route-transition');
  await expect(routeSurface).toHaveCSS('transition-property', 'opacity');
  await expect(routeSurface).toHaveCSS('transition-duration', '0.12s');

  const tabs = page.getByRole('tablist', { name: '资源' });
  const nodes = tabs.getByRole('tab', { name: '节点集' });
  const templates = tabs.getByRole('tab', { name: '模板' });
  await expect(nodes).toHaveAttribute('aria-selected', 'true');
  await nodes.focus();
  await page.keyboard.press('ArrowRight');
  await expect(templates).toBeFocused();
  await expect(nodes).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/resources\/templates$/);
  await expect(templates).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: '模板' })).toBeVisible();

  await page.goBack();
  await expect(nodes).toHaveAttribute('aria-selected', 'true');
  await page.goForward();
  await expect(templates).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: '切换颜色模式', exact: true }).click();
  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  const englishTabs = page.getByRole('tablist', { name: 'Resources' });
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const boxes = await englishTabs.getByRole('tab').evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(3);
    for (const box of boxes) {
      expect(box.y, `Resource tabs share one row at ${width}px`).toBe(boxes[0].y);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.right).toBeLessThanOrEqual(width);
    }
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#/profiles');
  await expect(page.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
  await page.goto('/#/resources/rulesets');
  await expect(englishTabs.getByRole('tab', { name: 'Rule sets' })).toHaveAttribute('aria-selected', 'true');
  await expect(routeSurface).toHaveCSS('transition-duration', '0s');
});

test('React entry opens mobile navigation and confirms sign out', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await mockReactApi(page);
  await login(page, state);

  await page.getByRole('button', { name: '打开导航', exact: true }).click();
  await expect(page.getByRole('link', { name: '同步', exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: '主导航' }).getByRole('button', { name: '退出登录', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: '退出登录', exact: true });
  await expect(dialog.getByText('只退出当前设备，不影响数据和其他设备。')).toBeVisible();
  await dialog.getByRole('button', { name: '退出登录', exact: true }).click();

  await expect.poll(() => state.logoutRequests.length).toBe(1);
  await expect(page.getByRole('heading', { name: '管理员登录' })).toBeVisible();
  await expect(page).toHaveURL(/\/#\/connect$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('React entry stays within the viewport matrix and keeps modal actions keyboard accessible', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const state = await mockReactApi(page);
  await login(page, state);
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);

  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => (
      document.documentElement.scrollWidth - document.documentElement.clientWidth
    )), { message: `viewport ${width}px should settle without horizontal overflow` }).toBeLessThanOrEqual(0);
    const viewport = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      overflow: [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return style.display !== 'none' && rect.width > 0
            && (rect.left < -1 || rect.right > document.documentElement.clientWidth + 1);
        })
        .slice(0, 5)
        .map((element) => ({ tag: element.tagName, className: element.className, text: element.textContent?.slice(0, 40) })),
    }));
    expect(viewport.scrollWidth, JSON.stringify(viewport)).toBeLessThanOrEqual(viewport.clientWidth);
  }

  const newProfile = page.getByRole('button', { name: '新建配置', exact: true }).first();
  await newProfile.focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog');
  await expect(editor).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  await editor.getByRole('button', { name: '关闭', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(editor).toBeHidden();
});

test('React settings tabs match section layouts and retain keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockReactApi(page);
  await login(page, state);
  const main = page.getByRole('main');
  const titles = [await main.getByRole('heading', { name: '配置', exact: true }).boundingBox()];
  for (const [path, name] of [['resources/nodes', '资源'], ['sync', '同步'], ['settings/general', '设置']]) {
    await page.goto(`/#/${path}`);
    if (path === 'sync') await expect(main.getByText('请先连接 GitHub 仓库。', { exact: true })).toBeVisible();
    const heading = main.getByRole('heading', { name, exact: true });
    await expect(heading).toBeVisible();
    titles.push(await heading.boundingBox());
  }
  for (const title of titles) {
    expect(Math.abs(title!.x - titles[0]!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(title!.y - titles[0]!.y)).toBeLessThanOrEqual(1);
  }

  const tabs = page.getByRole('tablist', { name: '设置' });
  const general = tabs.getByRole('tab', { name: '通用' });
  const subscription = tabs.getByRole('tab', { name: '订阅' });
  await expect(tabs.getByRole('tab')).toHaveText(['通用', '订阅', '仓库']);
  const panel = page.getByRole('tabpanel', { name: '通用' });
  await expect(panel.getByText('由 Leovikii 开发', { exact: true })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'GitHub', exact: true })).toBeVisible();
  await general.focus();
  await page.keyboard.press('ArrowRight');
  await expect(subscription).toBeFocused();
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings\/subscription$/);
  await expect(subscription).toBeFocused();
  await page.goBack();
  await expect(general).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  const englishTabs = page.getByRole('tablist', { name: 'Settings' });
  await expect(page.getByText('Developed by Leovikii', { exact: true })).toBeVisible();
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const boxes = await englishTabs.getByRole('tab').evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(3);
    for (const box of boxes) {
      expect(box.y).toBe(boxes[0].y);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.right).toBeLessThanOrEqual(width);
    }
  }
});

test('React settings rotate tokens and connect repository with validated Mantine forms', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockReactApi(page);
  await login(page, state);

  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '订阅', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '订阅 Token', exact: true })).toHaveValue('subscription-token');

  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  const rotateDialog = page.getByRole('dialog');
  await rotateDialog.getByRole('button', { name: '确认', exact: true }).click();
  await expect.poll(() => state.settingsRequests.length).toBe(1);
  expect(state.settingsRequests[0].postDataJSON()).toEqual({
    expectedRevision: 'revision-1',
    rotateSubscriptionToken: true,
  });

  await page.getByRole('tab', { name: '仓库', exact: true }).click();
  await page.getByRole('textbox', { name: '仓库', exact: true }).fill('example/private-config');
  await page.getByRole('textbox', { name: 'Fine-grained PAT', exact: true }).fill('github-pat');
  await page.getByRole('button', { name: '连接', exact: true }).click();

  await expect.poll(() => state.connectionRequests.length).toBe(1);
  expect(state.connectionRequests[0].postDataJSON()).toEqual({
    owner: 'example',
    repo: 'private-config',
    pat: 'github-pat',
  });
  await expect(page.getByText('example/private-config', { exact: true })).toBeVisible();

  await page.getByRole('switch', { name: 'SRS 编译', exact: true }).press('Space');
  await expect.poll(() => state.compilerRequests.length).toBe(1);
  expect(state.compilerRequests[0].postDataJSON()).toEqual({ enabled: true });
});

test('React resources edit validated JSON with lazy CodeMirror search and replace', async ({ page }) => {
  const editorRequests: string[] = [];
  page.on('request', request => {
    if (/\/(?:assets\/CodeEditor-[^/]+\.js|src-react\/components\/CodeEditor\/CodeEditor\.tsx)(?:\?|$)/.test(request.url())) editorRequests.push(request.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockReactApi(page);
  const noNotePath = 'sing-sub/nodes/client.json';
  state.assets = [{ path: noNotePath, note: '' }];
  state.contents[noNotePath] = JSON.stringify({ inbounds: [], outbounds: [] }, null, 2);
  await login(page, state);

  await page.getByRole('link', { name: '资源', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '节点集' })).toBeVisible();
  await expect(page.getByTestId('code-editor-shell')).toHaveCount(0);
  const noNoteCard = page.getByRole('article', { name: 'client', exact: true });
  await noNoteCard.getByRole('button', { name: '预览 client', exact: true }).click();
  const noNoteDialog = page.getByRole('dialog');
  const noNoteHeader = noNoteDialog.getByTestId('entity-editor-header');
  await expect(noNoteDialog).toHaveAccessibleName('节点集 client');
  await expect(noNoteHeader.getByText('节点集', { exact: true })).toBeVisible();
  await expect(noNoteHeader.getByText('client', { exact: true })).toBeVisible();
  await expect(noNoteHeader.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
  await expect(noNoteDialog.getByText('client', { exact: true })).toHaveCount(1);
  await expect(noNoteDialog.getByText('名称', { exact: true })).toHaveCount(0);
  await expect(noNoteDialog.getByText('备注', { exact: true })).toHaveCount(0);
  await expect(noNoteDialog.getByText('无备注', { exact: true })).toHaveCount(0);
  await expect(noNoteDialog.getByTestId('code-editor-shell')).toHaveCount(0);
  expect(editorRequests).toHaveLength(0);
  await noNoteDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(noNoteDialog).toBeHidden();
  await page.getByRole('button', { name: '新建', exact: true }).click();

  const dialog = page.getByRole('dialog');
  const jsonEditor = dialog.getByRole('textbox', { name: 'JSON 编辑器', exact: true });
  const editorShell = dialog.getByTestId('code-editor-shell');
  const editorToolbar = dialog.getByTestId('code-editor-toolbar');
  const nameEditor = dialog.getByRole('textbox', { name: '名称', exact: true });
  const saveButton = dialog.getByRole('button', { name: '保存', exact: true });
  const replaceEditorContent = async (content: string) => {
    await jsonEditor.click();
    await jsonEditor.press('Control+a');
    await jsonEditor.press('Backspace');
    await page.keyboard.insertText(content);
  };
  await expect(editorShell).toBeVisible();
  expect(editorRequests.length).toBeGreaterThan(0);
  await expect(editorToolbar).toBeVisible();
  await expect(jsonEditor).toHaveAttribute('contenteditable', 'true');
  await expect(editorShell.getByText('1', { exact: true }).first()).toBeVisible();
  await replaceEditorContent('{');
  await nameEditor.click();
  await expect(saveButton).toBeDisabled();
  await replaceEditorContent('{"inbounds":[],"outbounds":[],"label":"edge-label edge-label"}');
  await nameEditor.fill('edge-nodes');
  await expect.poll(() => jsonEditor.evaluate((element) => (element as HTMLElement).innerText)).toBe(
    '{\n  "inbounds": [],\n  "outbounds": [],\n  "label": "edge-label edge-label"\n}',
  );
  await expect(dialog.getByRole('button', { name: '格式化 JSON', exact: true })).toBeVisible();
  await jsonEditor.press('Control+f');
  const findInput = page.getByRole('textbox', { name: '查找', exact: true });
  await expect(findInput).toBeVisible();
  await findInput.fill('edge-label');
  await page.getByRole('button', { name: '下一个匹配项', exact: true }).click();
  await expect(editorShell.locator('[aria-live="polite"]')).toContainText('edge-label');
  await jsonEditor.press('Control+h');
  const replaceInput = page.getByRole('textbox', { name: '替换为', exact: true });
  await expect(replaceInput).toBeVisible();
  await replaceInput.fill('node-label');
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(dialog).toHaveCSS('width', '320px');
  const [findBox, replaceAllBox] = await Promise.all([
    findInput.boundingBox(), page.getByRole('button', { name: '全部替换', exact: true }).boundingBox(),
  ]);
  expect(findBox).not.toBeNull();
  expect(replaceAllBox).not.toBeNull();
  for (const box of [findBox!, replaceAllBox!]) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  for (const control of await editorToolbar.getByRole('button').all()) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(43.9);
    expect(box!.height).toBeGreaterThanOrEqual(43.9);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '替换当前项', exact: true }).click();
  await expect(jsonEditor).toContainText('"label": "node-label edge-label"');
  await page.getByRole('button', { name: '全部替换', exact: true }).click();
  await expect(jsonEditor).toContainText('"label": "node-label node-label"');
  await dialog.getByRole('textbox', { name: '备注', exact: true }).fill('Edge nodes');
  await saveButton.click();

  await expect.poll(() => state.fileRequests.length).toBe(1);
  const payload = state.fileRequests[0].postDataJSON();
  expect(payload).toMatchObject({
    path: 'sing-sub/nodes/edge-nodes.json',
    expectedRevision: 'revision-1',
    sha: null,
  });
  expect(JSON.parse(payload.content)).toMatchObject({ inbounds: [], outbounds: [] });
  expect(JSON.parse(payload.content)).not.toHaveProperty('note');
  expect(payload.metadata.note).toBe('Edge nodes');
  await expect(dialog).toBeHidden();
  await expect(page.getByText('edge-nodes', { exact: true })).toBeVisible();

  const assetCard = page.getByRole('article', { name: 'edge-nodes', exact: true });
  await expect(assetCard.getByText('NODE', { exact: true })).toHaveCount(0);
  await assetCard.getByRole('button', { name: '预览 edge-nodes', exact: true }).press('Enter');
  const previewDialog = page.getByRole('dialog');
  const previewHeader = previewDialog.getByTestId('entity-editor-header');
  await expect(previewDialog).toHaveAccessibleName('节点集 edge-nodes');
  await expect(previewHeader.getByText('节点集', { exact: true })).toBeVisible();
  await expect(previewHeader.getByText('edge-nodes', { exact: true })).toBeVisible();
  await expect(previewHeader.getByText('Edge nodes', { exact: true })).toBeVisible();
  await expect(previewHeader.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
  const [previewNameBox, previewNoteBox] = await Promise.all([
    previewHeader.getByTestId('entity-editor-name').boundingBox(),
    previewHeader.getByTestId('entity-editor-note').boundingBox(),
  ]);
  expect(previewNameBox).not.toBeNull();
  expect(previewNoteBox).not.toBeNull();
  expect(previewNoteBox!.x - (previewNameBox!.x + previewNameBox!.width)).toBeGreaterThanOrEqual(0);
  expect(previewNoteBox!.x - (previewNameBox!.x + previewNameBox!.width)).toBeLessThanOrEqual(16);
  await expect(previewDialog.getByText('edge-nodes', { exact: true })).toHaveCount(1);
  await expect(previewDialog.getByText('名称', { exact: true })).toHaveCount(0);
  await expect(previewDialog.getByText('备注', { exact: true })).toHaveCount(0);
  await expect(previewDialog.getByText('Edge nodes', { exact: true })).toBeVisible();
  await expect(previewDialog.getByRole('textbox', { name: '名称', exact: true })).toHaveCount(0);
  await expect(previewDialog.getByRole('textbox', { name: '备注', exact: true })).toHaveCount(0);
  await expect(previewDialog.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
  await expect(previewDialog.getByText('"inbounds": []', { exact: false })).toBeVisible();
  const modeGeometry = await page.getByTestId('resource-mode-control').evaluate((root) => {
    const checked = root.querySelector<HTMLInputElement>('input[type="radio"]:checked');
    const label = checked ? root.querySelector<HTMLLabelElement>(`label[for="${checked.id}"]`) : null;
    const indicator = [...root.children].find((child) => getComputedStyle(child).position === 'absolute');
    if (!label || !indicator) return null;
    const labelRect = label.getBoundingClientRect();
    const indicatorRect = indicator.getBoundingClientRect();
    return {
      labelX: labelRect.x,
      labelWidth: labelRect.width,
      indicatorX: indicatorRect.x,
      indicatorWidth: indicatorRect.width,
    };
  });
  expect(modeGeometry).not.toBeNull();
  expect(Math.abs(modeGeometry!.indicatorX - modeGeometry!.labelX)).toBeLessThanOrEqual(1);
  expect(Math.abs(modeGeometry!.indicatorWidth - modeGeometry!.labelWidth)).toBeLessThanOrEqual(1);
  const [previewHeaderBox, previewDialogBox] = await Promise.all([
    previewHeader.boundingBox(), previewDialog.boundingBox(),
  ]);
  await previewDialog.getByText('编辑', { exact: true }).click();
  const transitionDialogBoxes = await page.evaluate(async () => {
    const samples: Array<{ x: number; y: number; width: number; height: number }> = [];
    for (let index = 0; index < 12; index += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const rect = document.querySelector<HTMLElement>('[role="dialog"]')?.getBoundingClientRect();
      if (rect) samples.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    }
    return samples;
  });
  await expect(previewHeader.getByRole('textbox', { name: '名称', exact: true })).toHaveValue('edge-nodes');
  await expect(previewHeader.getByRole('textbox', { name: '备注', exact: true })).toHaveValue('Edge nodes');
  await expect(previewDialog.getByRole('button', { name: '保存', exact: true })).toBeVisible();
  const [editHeaderBox, editDialogBox] = await Promise.all([
    previewHeader.boundingBox(), previewDialog.boundingBox(),
  ]);
  expect(previewHeaderBox).not.toBeNull();
  expect(previewDialogBox).not.toBeNull();
  expect(editHeaderBox).not.toBeNull();
  expect(editDialogBox).not.toBeNull();
  expect(Math.abs(previewHeaderBox!.height - editHeaderBox!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(previewDialogBox!.height - editDialogBox!.height)).toBeLessThanOrEqual(1);
  for (const sample of transitionDialogBoxes) {
    expect(Math.abs(sample.x - previewDialogBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample.y - previewDialogBox!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample.width - previewDialogBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample.height - previewDialogBox!.height)).toBeLessThanOrEqual(1);
  }
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();

  await page.setViewportSize({ width: 320, height: 900 });
  await expect.poll(() => page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ))).toBeLessThanOrEqual(0);
  for (const control of [
    assetCard.getByRole('button', { name: '编辑', exact: true }),
    assetCard.getByRole('button', { name: '更多操作', exact: true }),
  ]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await assetCard.getByRole('button', { name: '预览 edge-nodes', exact: true }).press('Enter');
  const mobilePreviewDialog = page.getByRole('dialog');
  await expect(mobilePreviewDialog.getByText('"inbounds": []', { exact: false })).toBeVisible();
  expect(await mobilePreviewDialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await mobilePreviewDialog.getByRole('button', { name: '关闭', exact: true }).click();

  await assetCard.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '删除文件', exact: true }).click();
  await expect(dialog.getByText('确定删除 edge-nodes 吗？引用该文件的配置可能会被更新。', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
});

test('React profiles create, preview, copy, duplicate, and delete through Mantine dialogs', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const state = await mockReactApi(page);
  await login(page, state);

  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('smoke-profile');
  await dialog.getByRole('textbox', { name: '备注', exact: true }).fill('Primary subscription');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();

  await expect.poll(() => state.stateRequests.length).toBe(1);
  expect(state.stateRequests[0].postDataJSON()).toMatchObject({
    expectedRevision: 'revision-1',
    profileName: 'smoke-profile',
    state: { profiles: [{ name: 'smoke-profile', note: 'Primary subscription', order: 0 }] },
  });
  await expect(page.getByText('smoke-profile', { exact: true })).toBeVisible();

  const profileCard = page.getByRole('article', { name: 'smoke-profile', exact: true });
  await page.setViewportSize({ width: 320, height: 900 });
  await expect.poll(() => page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ))).toBeLessThanOrEqual(0);
  await expect(profileCard.getByRole('button', { name: /调整.*顺序/ })).toHaveCount(0);
  const [titleBox, editBox, moreBox] = await Promise.all([
    profileCard.getByText('smoke-profile', { exact: true }).boundingBox(),
    profileCard.getByRole('button', { name: '编辑', exact: true }).boundingBox(),
    profileCard.getByRole('button', { name: '更多操作', exact: true }).boundingBox(),
  ]);
  expect(titleBox).not.toBeNull();
  expect(editBox).not.toBeNull();
  expect(moreBox).not.toBeNull();
  expect(editBox!.x).toBeGreaterThan(titleBox!.x);
  for (const box of [editBox!, moreBox!]) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await profileCard.getByRole('button', { name: '预览 smoke-profile', exact: true }).press('Enter');
  dialog = page.getByRole('dialog');
  const profileHeader = dialog.getByTestId('entity-editor-header');
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await expect(dialog).toHaveAccessibleName('配置 smoke-profile');
  await expect(profileHeader.getByText('配置', { exact: true })).toBeVisible();
  await expect(profileHeader.getByText('smoke-profile', { exact: true })).toBeVisible();
  await expect(profileHeader.getByText('Primary subscription', { exact: true })).toBeVisible();
  await expect(profileHeader.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
  const [profilePreviewNameBox, profilePreviewNoteBox] = await Promise.all([
    profileHeader.getByTestId('entity-editor-name').boundingBox(),
    profileHeader.getByTestId('entity-editor-note').boundingBox(),
  ]);
  expect(profilePreviewNameBox).not.toBeNull();
  expect(profilePreviewNoteBox).not.toBeNull();
  expect(profilePreviewNoteBox!.x - (profilePreviewNameBox!.x + profilePreviewNameBox!.width)).toBeGreaterThanOrEqual(0);
  expect(profilePreviewNoteBox!.x - (profilePreviewNameBox!.x + profilePreviewNameBox!.width)).toBeLessThanOrEqual(16);
  await expect(dialog.getByText('smoke-profile', { exact: true })).toHaveCount(1);
  await expect(dialog.getByText('名称', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText('备注', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText('Primary subscription', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('textbox', { name: '备注', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
  await expect(dialog.getByText('"profile": "smoke-profile"', { exact: false })).toBeVisible();
  await dialog.getByText('编辑', { exact: true }).click();
  const profileNameInput = profileHeader.getByRole('textbox', { name: '名称', exact: true });
  const profileNoteInput = profileHeader.getByRole('textbox', { name: '备注', exact: true });
  await expect(profileNameInput).toHaveValue('smoke-profile');
  await expect(profileNoteInput).toHaveValue('Primary subscription');
  const [headerBox, nameInputBox, noteInputBox, closeBox] = await Promise.all([
    profileHeader.boundingBox(),
    profileNameInput.boundingBox(),
    profileNoteInput.boundingBox(),
    profileHeader.getByRole('button', { name: '关闭', exact: true }).boundingBox(),
  ]);
  expect(headerBox).not.toBeNull();
  expect(nameInputBox).not.toBeNull();
  expect(noteInputBox).not.toBeNull();
  expect(closeBox).not.toBeNull();
  expect(nameInputBox!.x).toBeLessThan(noteInputBox!.x);
  expect(noteInputBox!.x).toBeLessThan(closeBox!.x);
  expect(Math.abs(nameInputBox!.y - noteInputBox!.y)).toBeLessThanOrEqual(1);
  expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(headerBox!.x + headerBox!.width + 1);
  expect(await profileHeader.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  const profileEditorViewport = dialog.getByLabel('配置编辑内容', { exact: true });
  const profileEditorActions = dialog.getByTestId('profile-editor-actions');
  const profileSave = dialog.getByRole('button', { name: '保存', exact: true });
  await expect(profileEditorViewport).toBeVisible();
  await expect(profileSave).toBeVisible();
  expect(await profileSave.evaluate((button) => !button.closest('[aria-label="配置编辑内容"]'))).toBe(true);
  const [dialogBox, editorViewportBox, editorActionsBox] = await Promise.all([
    dialog.boundingBox(), profileEditorViewport.boundingBox(), profileEditorActions.boundingBox(),
  ]);
  expect(dialogBox).not.toBeNull();
  expect(editorViewportBox).not.toBeNull();
  expect(editorActionsBox).not.toBeNull();
  expect(editorActionsBox!.y - (editorViewportBox!.y + editorViewportBox!.height)).toBeLessThanOrEqual(24);
  expect(dialogBox!.y + dialogBox!.height - (editorActionsBox!.y + editorActionsBox!.height)).toBeLessThanOrEqual(32);
  const tallEditorHeight = editorViewportBox!.height;
  await page.setViewportSize({ width: 320, height: 700 });
  const [shortDialogBox, shortEditorViewportBox, shortEditorActionsBox] = await Promise.all([
    dialog.boundingBox(), profileEditorViewport.boundingBox(), profileEditorActions.boundingBox(),
  ]);
  expect(shortDialogBox).not.toBeNull();
  expect(shortEditorViewportBox).not.toBeNull();
  expect(shortEditorActionsBox).not.toBeNull();
  expect(tallEditorHeight - shortEditorViewportBox!.height).toBeGreaterThanOrEqual(190);
  expect(shortEditorActionsBox!.y - (shortEditorViewportBox!.y + shortEditorViewportBox!.height)).toBeLessThanOrEqual(24);
  expect(shortDialogBox!.y + shortDialogBox!.height - (shortEditorActionsBox!.y + shortEditorActionsBox!.height)).toBeLessThanOrEqual(32);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: '订阅', exact: true }).click();
  await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();

  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '复制配置', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toHaveValue('smoke-profile_copy');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => state.stateRequests.length).toBe(2);
  await expect(page.getByText('smoke-profile_copy', { exact: true })).toBeVisible();

  await profileCard.getByRole('button', { name: '预览 smoke-profile', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByText('"profile": "smoke-profile"', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();

  const copyCard = page.getByRole('article', { name: 'smoke-profile_copy' });
  await copyCard.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '删除配置', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '删除', exact: true }).click();
  await expect.poll(() => state.stateRequests.length).toBe(3);
  await expect(page.getByText('smoke-profile_copy', { exact: true })).toBeHidden();
});

test('React profile filters preserve protocol semantics without overflowing mobile layouts', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const state = await mockReactApi(page);
  const nodesPath = 'sing-sub/nodes/filter-nodes.json';
  state.assets = [{ path: nodesPath, note: 'Filter nodes' }];
  state.contents[nodesPath] = JSON.stringify({
    inbounds: [
      { type: 'vless', tag: 'home-vr-in' },
      { type: 'trojan', tag: 'very-long-mobile-node-name-that-must-not-overflow-the-profile-editor-in' },
      { type: 'custom', tag: 'unknown-in' },
    ],
    outbounds: [],
  });
  await login(page, state);

  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: '节点集', exact: true }).click();
  await page.getByRole('option', { name: 'filter-nodes', exact: true }).click();
  await dialog.getByRole('textbox', { name: '关键词', exact: true }).fill('in');

  const matches = dialog.getByLabel('匹配的节点', { exact: true });
  const preferred = matches.getByLabel('VLESS，优先，home-vr-in', { exact: true });
  const discouraged = matches.getByLabel(
    'TROJAN，不推荐，very-long-mobile-node-name-that-must-not-overflow-the-profile-editor-in',
    { exact: true },
  );
  const unknown = matches.getByLabel('CUSTOM，未分级，unknown-in', { exact: true });
  await expect(preferred).toBeVisible();
  await expect(discouraged).toBeVisible();
  await expect(unknown).toBeVisible();

  const [preferredColor, discouragedColor] = await Promise.all([
    preferred.evaluate((element) => getComputedStyle(element).color),
    discouraged.evaluate((element) => getComputedStyle(element).color),
  ]);
  expect(preferredColor).not.toBe(discouragedColor);
  await expect.poll(() => page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ))).toBeLessThanOrEqual(0);

  const matchesBox = await matches.boundingBox();
  expect(matchesBox).not.toBeNull();
  for (const badge of [preferred, discouraged, unknown]) {
    const box = await badge.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(matchesBox!.x + matchesBox!.width + 1);
  }
});

test('React rulesets edit structured sources and manual rules, retry builds, and expose the SRS link', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const state = await mockReactApi(page);
  const path = 'sing-sub/rulesets/smoke-rules.json';
  state.rulesets = [{ path, note: 'Smoke rules' }];
  state.contents[path] = JSON.stringify({
    version: 2,
    rules: [],
    _sing_sub: {
      note: 'Smoke rules',
      sources: [{
        url: 'https://example.com/rules.json',
        interval_hours: 168,
        last_updated: '2026-07-30T12:34:00.000Z',
      }],
    },
  }, null, 2);
  state.buildStatus = 'failed';
  await login(page, state);

  await page.goto('/#/resources/rulesets');
  const card = page.getByRole('article', { name: 'smoke-rules' });
  await expect(card.getByText('编译失败', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: '重新编译', exact: true }).click();
  await expect.poll(() => state.buildRequests.length).toBe(1);
  await expect(card.getByRole('button', { name: '复制 SRS 链接', exact: true })).toBeVisible();

  await page.getByRole('button', { name: '新建', exact: true }).click();
  const newDialog = page.getByRole('dialog');
  for (const sectionName of [
    'SOURCE 每行一个 HTTPS URL。',
    'DOMAIN 每行一个完整域名。',
    'DOMAIN_SUFFIX 每行一个域名后缀。',
    'DOMAIN_KEYWORD 每行一个域名关键字。',
    'DOMAIN_REGEX 每行一个 RE2 域名正则表达式。',
  ]) {
    await expect(newDialog.getByRole('button', { name: sectionName, exact: true })).toHaveAttribute('aria-expanded', 'false');
  }
  await newDialog.getByRole('button', { name: '取消', exact: true }).click();

  await card.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('SOURCE', { exact: true })).toHaveCount(1);
  await expect(dialog.getByText('DOMAIN', { exact: true })).toHaveCount(1);
  await expect(dialog.getByText('更新周期', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'SOURCE 每行一个 HTTPS URL。', exact: true })).toHaveAttribute('aria-expanded', 'true');
  const domainSection = dialog.getByRole('button', { name: 'DOMAIN 每行一个完整域名。', exact: true });
  await expect(domainSection).toHaveAttribute('aria-expanded', 'false');
  await expect(dialog.getByRole('textbox', { name: 'SOURCE', exact: true })).toHaveValue('https://example.com/rules.json');
  const sourceControls = dialog.getByTestId('ruleset-source-controls');
  const intervalSelect = dialog.getByRole('combobox', { name: '更新周期', exact: true });
  const sourceDelete = dialog.getByRole('button', { name: '删除 SOURCE', exact: true });
  await expect(sourceControls.getByText('来源更新', { exact: false })).toContainText('2026');
  expect(await intervalSelect.evaluate((element) => Boolean(element.closest('[data-testid="ruleset-source-controls"]')))).toBe(true);
  expect(await sourceDelete.evaluate((element) => Boolean(element.closest('[data-testid="ruleset-source-controls"]')))).toBe(true);
  await intervalSelect.click();
  await page.getByRole('option', { name: '每天', exact: true }).click();
  await domainSection.click();
  await dialog.getByRole('textbox', { name: 'DOMAIN', exact: true }).fill('example.com\nwww.example.com');
  await page.setViewportSize({ width: 320, height: 900 });
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  const [dialogBox, sourceControlsBox, intervalBox, sourceDeleteBox] = await Promise.all([
    dialog.boundingBox(), sourceControls.boundingBox(), intervalSelect.boundingBox(), sourceDelete.boundingBox(),
  ]);
  expect(dialogBox).not.toBeNull();
  expect(sourceControlsBox).not.toBeNull();
  expect(intervalBox).not.toBeNull();
  expect(sourceDeleteBox).not.toBeNull();
  for (const box of [sourceControlsBox!, intervalBox!, sourceDeleteBox!]) {
    expect(box.x).toBeGreaterThanOrEqual(dialogBox!.x);
    expect(box.x + box.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 1);
  }
  await dialog.getByRole('button', { name: '保存', exact: true }).click();

  await expect.poll(() => state.fileRequests.length).toBe(1);
  const payload = state.fileRequests[0].postDataJSON();
  expect(payload.path).toBe(path);
  expect(JSON.parse(payload.content)).not.toHaveProperty('_sing_sub');
  expect(payload.metadata).toMatchObject({
    note: 'Smoke rules', editor: { ruleset: {
      sources: [{ url: 'https://example.com/rules.json', intervalHours: 24, lastFetchedAt: '2026-07-30T12:34:00.000Z' }],
      manual: { domain: ['example.com', 'www.example.com'] },
    } },
  });
});

test('React sync pushes with the current revision after status preflight', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockReactApi(page);
  await login(page, state);
  state.connected = true;

  await page.getByRole('link', { name: '同步', exact: true }).click();
  await expect(page.getByText('R2 有新修改', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '推送到 GitHub', exact: true }).click();

  await expect.poll(() => state.syncRequests.length).toBe(1);
  expect(state.syncRequests[0].postDataJSON()).toEqual({ expectedRevision: 'revision-1', resolution: 'safe' });
});

for (const locale of ['zh-CN', 'en-US']) {
  test(`React sync warning counts render after a safe pull in ${locale}`, async ({ page }) => {
    const state = await mockReactApi(page);
    await login(page, state);
    state.connected = true;
    state.syncStatus = 'remote-ahead';
    if (locale === 'en-US') await page.getByRole('button', { name: '切换语言', exact: true }).click();
    await page.route('**/api/github-sync/pull', async route => {
      expect(route.request().postDataJSON()).toMatchObject({ resolution: 'safe' });
      await route.fulfill({ json: { data: {
        action: 'pulled', revision: 'revision-1', remoteRevision: 'remote-2', contentHash: 'remote-hash',
        changes: { added: [], modified: [], deleted: [] }, warnings: ['orphan metadata ignored'],
      } } });
    });
    await page.goto('/#/sync');
    await page.getByRole('button', { name: locale === 'zh-CN' ? '从 GitHub 拉取' : 'Pull from GitHub', exact: true }).click();
    await expect(page.getByText(locale === 'zh-CN' ? '已导入；1 处元数据引用需要核对。' : 'Imported with 1 metadata references to review.', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}


test('React filter modes respond to clicks and keyboard before and after entering keywords', async ({ page }) => {
  const state = await mockReactApi(page);
  const templatePath = 'sing-sub/templates/filters.json';
  state.templates = [{ path: templatePath, note: '' }];
  state.contents[templatePath] = JSON.stringify({ outbounds: [{ type: 'selector', tag: 'proxy', outbounds: [] }] });
  await login(page, state);
  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('combobox', { name: '适配器', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '适配器', exact: true })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('filter-check');
  await dialog.getByRole('combobox', { name: '模板', exact: true }).click();
  await page.getByRole('option', { name: 'filters', exact: true }).click();
  const modes = dialog.getByRole('combobox', { name: /筛选方式/ });
  await expect(modes).toHaveCount(2);
  const keywords = dialog.getByRole('textbox', { name: '关键词', exact: true });
  for (let index = 0; index < 2; index += 1) {
    const mode = modes.nth(index);
    await mode.click();
    await page.getByRole('option', { name: '排除', exact: true }).click();
    await expect(mode).toHaveValue('排除');
    await keywords.nth(index).fill('HK');
    await expect(mode).toHaveValue('排除');
    await keywords.nth(index).fill('');
    await expect(mode).toHaveValue('排除');
    await mode.focus();
    await mode.press('ArrowDown');
    await mode.press('ArrowUp');
    await mode.press('Enter');
    await expect(mode).toHaveValue('包含');
    await mode.click();
    await page.getByRole('option', { name: '排除', exact: true }).click();
    await expect(mode).toHaveValue('排除');
  }
  await dialog.getByText('预览', { exact: true }).click();
  await expect.poll(() => state.previewRequests.length).toBeGreaterThan(0);
  expect(state.previewRequests.at(-1)!.postDataJSON()).toMatchObject({ rules: [], inboundRules: [] });
  await dialog.getByText('编辑', { exact: true }).click();
  for (let index = 0; index < 2; index += 1) {
    await expect(modes.nth(index)).toHaveValue('排除');
    await keywords.nth(index).fill('HK');
  }
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(state.profiles[0]).toMatchObject({
    rules: [{ group: 'proxy', filters: [{ action: 'exclude', keyword: 'HK' }] }],
    inboundRules: [{ tag: 'global-inbounds', filters: [{ action: 'exclude', keyword: 'HK' }] }],
  });
  await page.getByRole('article', { name: 'filter-check', exact: true }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(modes.nth(0)).toHaveValue('排除');
  await expect(modes.nth(1)).toHaveValue('排除');
  await page.screenshot({ path: test.info().outputPath('filter-modes.png'), fullPage: true });
});

for (const syncStatus of ['never', 'conflict', 'local-ahead', 'remote-ahead'] as const) {
  for (const direction of ['push', 'pull'] as const) {
    test('React sync confirms manual ' + direction + ' from ' + syncStatus, async ({ page }) => {
      const state = await mockReactApi(page);
      state.authenticated = true;
      state.connected = true;
      state.syncStatus = syncStatus;
      await page.goto('/#/sync');
      const button = page.getByRole('button', { name: direction === 'push' ? '推送到 GitHub' : '从 GitHub 拉取', exact: true });
      await expect(button).toBeEnabled();
      await button.click();
      const safe = direction === 'push' ? syncStatus === 'local-ahead' : syncStatus === 'remote-ahead';
      if (!safe) {
        const dialog = page.getByRole('dialog', { name: '确认覆盖数据' });
        await expect(dialog.getByText(direction === 'push' ? '用当前 R2 数据覆盖 GitHub 受管文件。' : '用 GitHub 内容覆盖当前 R2 数据。')).toBeVisible();
        expect(state.syncRequests).toHaveLength(0);
        await dialog.getByRole('button', { name: '取消', exact: true }).click();
        await expect(dialog).toBeHidden();
        expect(state.syncRequests).toHaveLength(0);
        await button.click();
        await dialog.getByRole('button', { name: '确认', exact: true }).click();
      }
      await expect.poll(() => state.syncRequests.length).toBe(1);
      expect(new URL(state.syncRequests[0].url()).pathname).toBe('/api/github-sync/' + direction);
      expect(state.syncRequests[0].postDataJSON()).toEqual({ expectedRevision: 'revision-1', resolution: safe ? 'safe' : 'overwrite' });
      if (direction === 'pull') {
        await expect(page.getByRole('button', { name: '从 GitHub 拉取', exact: true })).toBeEnabled();
        const menu = page.getByRole('button', { name: '打开导航', exact: true });
        if (await menu.isVisible()) await menu.click();
        await page.getByRole('link', { name: '配置', exact: true }).click();
        await expect(page.getByText('Pulled profile', { exact: true })).toBeVisible();
      }
    });
  }
}


test('React shared card sorting saves workspace metadata, cancels, guards navigation, and stays reachable', async ({ page }) => {
  const state = await mockReactApi(page);
  state.assets = Array.from({ length: 8 }, (_, i) => ({ path: `sing-sub/nodes/node-${i}.json`, note: i ? '备注' : '首张卡片' }));
  await login(page, state);
  await page.goto('/#/resources/nodes');
  await page.getByRole('button', { name: '排序', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存顺序', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '下移 node-0', exact: true }).click();
  await expect(page.getByRole('article').first()).toHaveAccessibleName('node-1');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const saveOrder = page.getByRole('button', { name: '保存顺序', exact: true });
  const resourceTabs = page.getByRole('tablist', { name: '资源' });
  await expect(saveOrder).toBeInViewport();
  await expect(resourceTabs).toBeInViewport();
  const tabsBox = (await resourceTabs.boundingBox())!;
  expect((await saveOrder.boundingBox())!.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('article').first()).toHaveAccessibleName('node-0');
  await page.getByRole('button', { name: '排序', exact: true }).click();
  const handle = page.getByRole('button', { name: '调整 node-0 顺序', exact: true });
  await handle.scrollIntoViewIfNeeded();
  await handle.focus(); await page.keyboard.press('Space');
  await expect(handle).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('status')).toHaveText(/已移至第 [2-8] 位，共 8 项。/);
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: '保存顺序', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '保存顺序', exact: true }).click();
  const names = await page.getByRole('article').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
  await page.reload();
  await expect(page.getByRole('article')).toHaveCount(8);
  expect(await page.getByRole('article').evaluateAll(items => items.map(item => item.getAttribute('aria-label')))).toEqual(names);
  expect(state.fileRequests).toHaveLength(0); expect(state.stateRequests).toHaveLength(0);
  await page.getByRole('button', { name: '排序', exact: true }).click();
  await page.getByRole('article').first().getByRole('button', { name: /^下移 / }).click();
  if (await page.getByRole('button', { name: '打开导航', exact: true }).isVisible()) await page.getByRole('button', { name: '打开导航', exact: true }).click();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '配置', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '未保存的修改' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page).toHaveURL(/resources\/nodes/);
  await resourceTabs.getByRole('tab', { name: '模板' }).click();
  await expect(confirm).toBeVisible();
  await expect(resourceTabs.getByRole('tab', { name: '节点集' })).toHaveAttribute('aria-selected', 'true');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(saveOrder).toBeEnabled();
  await resourceTabs.getByRole('tab', { name: '模板' }).click();
  await confirm.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '模板' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('article')).toHaveCount(8);
  expect(await page.getByRole('article').evaluateAll(items => items.map(item => item.getAttribute('aria-label')))).toEqual(names);
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test('React navigation collapses on desktop and uses a bounded mobile Drawer', async ({ page }) => {
  const state = await mockReactApi(page); await login(page, state);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '折叠导航', exact: true }).click();
  await expect(page.getByRole('button', { name: '展开导航', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '展开导航', exact: true })).toBeVisible();
  await page.goto('/#/settings/about');
  await expect(page.getByRole('link', { name: '设置', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: '资源', exact: true }).click();
  await page.getByRole('tab', { name: '规则集', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '规则集' })).toBeVisible();
  await expect(page.getByRole('link', { name: '资源', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.goto('/#/profiles');
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole('button', { name: '打开导航', exact: true }); await menu.click();
  const drawer = page.getByRole('dialog', { name: '主导航' }); await expect(drawer).toBeVisible();
  expect((await drawer.boundingBox())!.width).toBeLessThanOrEqual(342);
  await page.keyboard.press('Escape'); await expect(drawer).toBeHidden(); await expect(menu).toBeFocused();
  await menu.click();
  await drawer.getByRole('button', { name: '退出登录', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(drawer).toContainText('配置');
  expect(await drawer.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await page.mouse.click(370, 420); await expect(drawer).toBeHidden();
  await menu.click(); await drawer.getByRole('link', { name: '资源', exact: true }).click();
  await expect(drawer).toBeHidden();
  await page.getByRole('tab', { name: '模板', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '模板' })).toBeVisible();
});


test('React cards support pointer and touch dragging and preserve failed server saves', async ({ page, isMobile }) => {
  const state = await mockReactApi(page);
  state.assets = [0, 1, 2].map(i => ({ path: `sing-sub/nodes/node-${i}.json`, note: '统一卡片' }));
  await login(page, state); await page.goto('/#/resources/nodes');
  if (isMobile) await page.getByRole('button', { name: '排序', exact: true }).click();
  const handle = page.getByRole('button', { name: '调整 node-0 顺序', exact: true });
  const target = page.getByRole('article', { name: 'node-1', exact: true });
  await handle.scrollIntoViewIfNeeded();
  const from = (await handle.boundingBox())!, to = (await target.boundingBox())!;
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  if (isMobile) {
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x, y: start.y + 12 }] });
    await expect(handle).toHaveAttribute('aria-pressed', 'true');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] });
    await expect(page.getByRole('status')).toHaveText('已移至第 2 位，共 3 项。');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
  } else {
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(start.x + 12, start.y);
    await expect(handle).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await expect(page.getByRole('status')).toHaveText('已移至第 2 位，共 3 项。');
    await page.mouse.up();
  }
  await expect(page.getByRole('article').first()).toHaveAccessibleName('node-1');
  let failure = true;
  await page.route('**/api/metadata', route => failure
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }) })
    : route.fallback());
  const save = page.getByRole('button', { name: '保存顺序', exact: true });
  // dnd-kit suppresses clicks for 50 ms after drop; hold the press past that guard.
  await save.click({ delay: 75 });
  await expect(page.getByRole('alert').filter({ hasText: '无法保存顺序' })).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(page.getByRole('article').first()).toHaveAccessibleName('node-1');
  failure = false;
  await save.click(); await expect(page.getByRole('button', { name: '排序', exact: true })).toBeVisible();
  await page.reload(); await expect(page.getByRole('article').first()).toHaveAccessibleName('node-1');
  expect(state.fileRequests).toHaveLength(0); expect(state.stateRequests).toHaveLength(0);
});

test('React profile order keeps revisions, retains failed drafts, and resolves conflicts explicitly', async ({ page }) => {
  const state = await mockReactApi(page);
  state.profiles = ['alpha', 'beta', 'gamma'].map((name, order) => ({ name, order, note: '备注', templateUrl: '', nodesPath: '', rules: [], inboundRules: [] }));
  await login(page, state);
  await page.getByRole('button', { name: '排序', exact: true }).click();
  await page.getByRole('button', { name: '下移 alpha', exact: true }).click();
  let failure = 500;
  await page.route('**/api/state', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    if (failure) return route.fulfill({ status: failure, contentType: 'application/json', body: JSON.stringify({ error: { code: failure === 409 ? 'REVISION_CONFLICT' : 'INTERNAL_ERROR' } }) });
    return route.fallback();
  });
  const save = page.getByRole('button', { name: '保存顺序', exact: true });
  await save.click(); await expect(save).toBeEnabled();
  await expect(page.getByRole('article').first()).toHaveAccessibleName('beta');
  expect(state.stateRequests).toHaveLength(0);
  failure = 409; await save.click();
  const conflict = page.getByRole('dialog', { name: '内容已被修改' }); await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '取消', exact: true }).click();
  await expect(save).toBeEnabled();
  failure = 0; await save.click();
  await expect.poll(() => state.stateRequests.length).toBe(1);
  expect(state.stateRequests[0].postDataJSON()).toMatchObject({ expectedRevision: 'revision-1', state: { profiles: [{ name: 'beta', order: 0 }, { name: 'alpha', order: 1 }, { name: 'gamma', order: 2 }] } });
  await expect(page.getByRole('button', { name: '排序', exact: true })).toBeVisible();
  await page.reload(); await expect(page.getByRole('article').first()).toHaveAccessibleName('beta');
});

test('React outbound display order persists without rewriting filter semantics and guards editor close', async ({ page }) => {
  const state = await mockReactApi(page);
  const template = 'sing-sub/templates/groups.json';
  state.templates = [{ path: template, note: '' }];
  state.contents[template] = JSON.stringify({ outbounds: ['one', 'two'].map(tag => ({ type: 'selector', tag })) });
  const rules = [{ group: 'one', filters: [{ action: 'include', keyword: 'HK' }] }, { group: 'two', filters: [{ action: 'exclude', keyword: 'JP' }] }];
  state.profiles = [{ name: 'filter-order', templateUrl: template, nodesPath: '', rules, inboundRules: [] }];
  await login(page, state);
  await page.getByRole('article').getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: '排序', exact: true }).click();
  await editor.getByRole('button', { name: '下移 one', exact: true }).click();
  await editor.getByRole('button', { name: '关闭', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '未保存的修改' }); await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '取消', exact: true }).click();
  await editor.getByRole('button', { name: '保存顺序', exact: true }).click();
  await editor.getByText('预览', { exact: true }).click();
  await expect.poll(() => state.previewRequests.length).toBeGreaterThan(0);
  expect(state.previewRequests.at(-1)!.postDataJSON().rules).toEqual(rules);
  await page.keyboard.press('Escape'); await expect(editor).toBeHidden();
  await page.getByRole('article').getByRole('button', { name: '编辑', exact: true }).click();
  await expect(editor.getByRole('article').nth(1)).toHaveAccessibleName('two');
  expect(state.stateRequests).toHaveLength(0);
});


test('React resource orders stay independent and reconcile rename, creation, deletion, and responsive cards', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const state = await mockReactApi(page);
  const note = '这是一段用于验证两行截断的较长备注。'.repeat(15);
  for (const [key, directory] of [['assets', 'nodes'], ['templates', 'templates'], ['rulesets', 'rulesets']] as const) {
    state[key] = ['first', 'second'].map(name => ({ path: `sing-sub/${directory}/${name}.json`, note, updatedAt: '2026-10-14T12:00:00Z' }));
    for (const file of state[key]) state.contents[file.path] = JSON.stringify({ note, inbounds: [], outbounds: [] });
  }
  await login(page, state);
  for (const directory of ['nodes', 'templates', 'rulesets']) {
    await page.goto(`/#/resources/${directory}`);
    await expect(page.getByRole('article')).toHaveCount(2);
    await page.getByRole('button', { name: '排序', exact: true }).click();
    await page.getByRole('button', { name: '下移 first', exact: true }).click();
    await page.getByRole('button', { name: '保存顺序', exact: true }).click();
    await expect(page.getByRole('button', { name: '排序', exact: true })).toBeVisible();
    await expect(page.getByRole('article').first()).toHaveAccessibleName('second');
  }
  await page.goto('/#/resources/nodes');
  await expect(page.getByRole('article').first()).toHaveAccessibleName('second');
  await page.getByRole('article').first().getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByRole('textbox', { name: 'JSON 编辑器', exact: true })).toBeVisible();
  await editor.getByRole('textbox', { name: '名称', exact: true }).fill('renamed');
  await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor).toBeHidden();
  await expect(page.getByRole('article').first()).toHaveAccessibleName('renamed');
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await editor.getByRole('textbox', { name: '名称', exact: true }).fill('new');
  await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor).toBeHidden();
  await expect(page.getByRole('article').last()).toHaveAccessibleName('new');
  await page.getByRole('article', { name: 'first', exact: true }).getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '删除文件', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(2);
  await page.reload(); await expect(page.getByRole('article').first()).toHaveAccessibleName('renamed');
  await expect(page.getByRole('article').last()).toHaveAccessibleName('new');
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const directory of ['nodes', 'templates', 'rulesets']) {
      await page.goto(`/#/resources/${directory}`);
      await expect(page.getByRole('article')).toHaveCount(2);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await expect(async () => {
        const cards = await page.getByRole('article').evaluateAll(elements => elements.map(item => ({ width: item.getBoundingClientRect().width, height: item.getBoundingClientRect().height, overflow: item.scrollWidth - item.clientWidth })));
        expect(Math.abs(cards[0].width - cards[1].width)).toBeLessThanOrEqual(1);
        expect(Math.abs(cards[0].height - cards[1].height)).toBeLessThanOrEqual(1);
        expect(cards.every(card => card.overflow <= 0 && card.height >= 194), JSON.stringify({ width, directory, cards })).toBe(true);
      }).toPass({ timeout: 5000 });
    }
    if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`cards-${width}-light.png`), fullPage: true });
  }
  await page.getByRole('button', { name: '切换颜色模式', exact: true }).click();
  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Rule sets', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cards-desktop-dark-en.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Reorder', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('cards-mobile-dark-en-sorting.png'), fullPage: true });
});


test('React imports legacy device order only on confirmation and survives cleared local storage', async ({ page }) => {
  const state = await mockReactApi(page);
  state.assets = ['first', 'second'].map(name => ({ path: `sing-sub/nodes/${name}.json`, note: '' }));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('legacy-order-seeded')) {
      localStorage.setItem('sing-sub.order:sing-sub-user:node', JSON.stringify(['sing-sub/nodes/second.json', 'sing-sub/nodes/first.json']));
      sessionStorage.setItem('legacy-order-seeded', 'true');
    }
  });
  await login(page, state); await page.goto('/#/resources/nodes');
  await expect(page.getByRole('article').first()).toHaveAccessibleName('first');
  expect(state.metadataRequests).toHaveLength(0);
  await page.getByRole('button', { name: '导入本机顺序', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(state.metadataRequests).toHaveLength(0);
  await page.getByRole('button', { name: '导入本机顺序', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '导入本机顺序', exact: true }).click();
  await expect(page.getByRole('article').first()).toHaveAccessibleName('second');
  expect(state.metadataRequests[0].postDataJSON()).toMatchObject({ operation: 'order', kind: 'nodes', expectedRevision: 'revision-1' });
  expect(await page.evaluate(() => localStorage.getItem('sing-sub.order:sing-sub-user:node'))).toBeNull();
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await expect(page.getByRole('article').first()).toHaveAccessibleName('second');
});

test('React asks before using stale rule-set editor definitions and keeps management data outside JSON', async ({ page }) => {
  const state = await mockReactApi(page);
  const path = 'sing-sub/rulesets/stale.json';
  state.rulesets = [{ path, note: 'private-note' }];
  state.contents[path] = JSON.stringify({ version: 2, rules: [{ domain: ['current.com'] }] });
  state.metadata[path] = { note: 'private-note', editor: { ruleset: { manual: { domain: ['old.com'] }, sources: [], needsReview: true } } };
  await login(page, state); await page.goto('/#/resources/rulesets');
  await page.getByRole('article').getByRole('button', { name: '预览 stale', exact: true }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByLabel('JSON 预览', { exact: true })).toContainText('current.com');
  await expect(editor.getByLabel('JSON 预览', { exact: true })).not.toContainText('private-note');
  await editor.getByText('编辑', { exact: true }).click();
  await expect(editor.getByText('正文已被外部修改', { exact: true })).toBeVisible();
  expect(state.fileRequests).toHaveLength(0);
  await editor.getByRole('button', { name: '以当前正文作为手写规则', exact: true }).click();
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toBeHidden();
  const payload = state.fileRequests[0].postDataJSON();
  expect(JSON.parse(payload.content)).toEqual({ version: 2, rules: [{ domain: ['current.com'] }] });
  expect(payload.metadata.editor.ruleset).toEqual({ manual: { domain: ['current.com'] }, sources: [] });
  expect(state.buildRequests).toHaveLength(0);
});
