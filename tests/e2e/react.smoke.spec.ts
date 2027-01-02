import metadata from '../../package.json' with { type: 'json' };
import type { EntityMetadata } from '../../shared';
import { expect, test, type Page, type Request } from '@playwright/test';

const settings = {
  subToken: 'subscription-token',
};

interface ReactApiMock {
  authenticated: boolean;
  logoutRequests: Request[];
  settingsRequests: Request[];
  fileRequests: Request[];
  assets: Array<{ path: string; note: string; updatedAt?: string }>;
  templates: Array<{ path: string; note: string; updatedAt?: string }>;
  previewRequests: Request[];
  remoteUrls: Record<string, string>;
  contents: Record<string, string>;
  stateRequests: Request[];
  metadataRequests: Request[];
  metadata: Record<string, EntityMetadata>;
  profiles: Array<Record<string, unknown>>;
  revision: number;
}

async function mockReactApi(page: Page): Promise<ReactApiMock> {
  await page.addInitScript(() => {
    localStorage.setItem('sing-sub.locale', 'zh-CN');
    localStorage.setItem('sing-sub.appearance', 'light');
  });

  const state: ReactApiMock = {
    authenticated: true,
    logoutRequests: [],
    settingsRequests: [],
    fileRequests: [],
    assets: [],
    templates: [],
    previewRequests: [],
    remoteUrls: {},
    contents: {},
    stateRequests: [],
    metadataRequests: [], metadata: {},
    profiles: [],
    revision: 1,
  };

  const assetData = (path: string) => {
    const asset = [...state.assets, ...state.templates].find(item => item.path === path);
    const body = JSON.parse(state.contents[path] ?? '{"inbounds":[],"outbounds":[]}');
    const metadata: EntityMetadata = structuredClone(state.metadata[path] ?? { note: asset?.note ?? '' });
    // Fixtures from earlier versions are projected just as the Worker upgrade boundary does.
    if (body._sing_sub) {
      metadata.note ??= body._sing_sub.note;
    }
    delete body.note; delete body._sing_sub;
    return { content: JSON.stringify(body, null, 2), metadata };
  };

  await page.route('**/cdn-cgi/access/logout', route => {
    state.logoutRequests.push(route.request());
    state.authenticated = false;
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Cloudflare Access signed out</h1>' });
  });

  const apiPattern = new URL('/api/**', process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:4173').toString();
  await page.route(apiPattern, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const respond = (data: unknown) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data }),
    });

    if (!state.authenticated) {
      await route.fulfill({ status: 401, json: { error: { code: 'NOT_AUTHENTICATED' } } });
      return;
    }

    if (pathname === '/api/backup/webdav') return respond({ state: 'off', version: '', revision: 'revision-1' });
    if (pathname === '/api/bootstrap') {
      await respond({ settings, state: { profiles: state.profiles }, revision: 'revision-' + state.revision });
      return;
    }
    if (pathname === '/api/subscription-token/reset' && request.method() === 'POST') {
      state.settingsRequests.push(request);
      state.revision += 1;
      await respond({ ...settings, subToken: 'rotated-token', revision: `revision-${state.revision}` });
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

    if (pathname === '/api/metadata' && request.method() === 'PUT') {
      state.metadataRequests.push(request);
      const command = request.postDataJSON();
      expect(command.operation).toBe('order');
      const key = command.kind === 'nodes' ? 'assets' : command.kind as 'templates';
      state[key] = command.paths.map((path: string, order: number) => ({ ...state[key].find(item => item.path === path)!, order }));
      state.revision += 1;
      await respond({ revision: `revision-${state.revision}` }); return;
    }

    if (pathname === '/api/assets' && request.method() === 'GET') {
      await respond({ nodes: state.assets, templates: state.templates });
      return;
    }

    if (pathname === '/api/assets/selection') {
      const { template, nodes } = request.postDataJSON() as { template: string; nodes: string[] };
      const load = (path: string) => JSON.parse(assetData(path).content);
      await respond({ revision: `revision-${state.revision}`, template: template ? load(template) : null, nodes: nodes.map(load) });
      return;
    }

    if (pathname === '/api/file' && request.method() === 'GET') {
      const path = new URL(request.url()).searchParams.get('path') ?? '';
      const asset = [...state.assets, ...state.templates].find((item) => item.path === path);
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
        remoteUrl: new URL(request.url()).searchParams.get('includeSource') === '1' ? state.remoteUrls[path] : undefined,
        sha: `revision-${state.revision}`,
      });
      return;
    }

    if (pathname === '/api/file' && request.method() === 'PUT') {
      state.fileRequests.push(request);
      const payload = request.postDataJSON();
      const isTemplate = payload.path.startsWith('sing-sub/templates/');
      const target = isTemplate ? state.templates : state.assets;
      const oldIndex = target.findIndex(item => item.path === (payload.oldPath ?? payload.path));
      const next = [...target];
      const summary = { path: payload.path, note: payload.metadata?.note ?? '', updatedAt: new Date().toISOString() };
      if (oldIndex < 0) next.push(summary); else next[oldIndex] = summary;
      if (isTemplate) state.templates = next; else state.assets = next;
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

async function openApplication(page: Page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/#\/profiles$/);
  await expect(page.getByRole('heading', { name: '配置', exact: true })).toBeVisible();
}

test('React uses only one or two columns and refreshes only the current resource kind', async ({ page, hasTouch }) => {
  const state = await mockReactApi(page);
  const names = ['one', 'two', 'three'];
  state.profiles = names.map((name, order) => ({ name, order, note: '', templateUrl: '', nodesPaths: [], rules: [], inboundRules: [] }));
  const remoteSubscription = { host: 'fixture.example', intervalHours: 0 };
  state.assets = names.map(name => ({ path: 'sing-sub/nodes/' + name + '.json', note: '', remoteSubscription }));
  state.templates = names.map(name => ({ path: 'sing-sub/templates/' + name + '.json', note: '' }));
  const requests: unknown[] = [];
  const release = Promise.withResolvers<void>();
  await page.route('**/api/assets/remote/refresh', async route => {
    requests.push(route.request().postDataJSON());
    await release.promise;
    Object.assign(state.assets[1], { remoteSubscription: { ...remoteSubscription, lastStatus: 'error', lastErrorCode: 'REMOTE_EMPTY' } });
    await route.fulfill({ json: { data: { revision: 'revision-2', summary: { total: 3, updated: 1, unchanged: 0, failed: 1, deferred: 1 } } } });
  });
  const all = page.getByRole('button', { name: '全部更新', exact: true });
  const cards = page.getByRole('article');
  for (const route of ['profiles', 'resources/templates', 'resources/nodes']) {
    await page.goto('/#/' + route);
    await expect(page.getByRole('heading', { name: route === 'profiles' ? '配置' : '资源', exact: true })).toBeVisible();
    if (route !== 'profiles') await expect(page.getByRole('tab', { selected: true })).toHaveText(route.endsWith('nodes') ? '节点' : '模板');
    await expect(cards).toHaveCount(3);
    await expect(all).toHaveCount(route.endsWith('nodes') ? 1 : 0);
    for (const width of [1920, 1440, 768, 412, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(async () => {
        const [a, b, c] = await cards.evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()));
        expect(c.left).toBe(a.left);
        expect(c.top).toBeGreaterThan(a.top);
        const controls = cards.first().getByRole('button', { name: /^(编辑|删除文件|删除配置|复制配置|立即更新)$/ });
        const boxes = await controls.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()));
        expect(boxes).toHaveLength(route.endsWith('templates') ? 2 : 3);
        for (const box of boxes) {
          expect(box.width).toBe(hasTouch ? 44 : 32);
          expect(box.height).toBe(hasTouch ? 44 : 32);
          expect(box.right).toBeLessThanOrEqual(a.right);
        }
        const title = await cards.first().getByText('one', { exact: true }).boundingBox();
        if (width === 320 && (hasTouch || boxes.length === 3)) {
          expect(boxes[0].top).toBeGreaterThanOrEqual(title!.y + title!.height);
          expect(boxes.at(-1).left).toBeLessThan(boxes[0].left);
        } else expect(boxes[0].left).toBeGreaterThanOrEqual(title!.x + title!.width - 1);
        if (width >= 1440) expect(b.top).toBe(a.top);
        if (width <= 412) expect(b.left).toBe(a.left);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      }).toPass({ timeout: 2000 });
    }
  }
  const sort = page.getByRole('button', { name: '排序', exact: true });
  await sort.click();
  await expect(all).toHaveCount(0);
  await page.getByRole('button', { name: '取消' }).click();
  const add = page.getByRole('button', { name: '新建', exact: true });
  expect((await add.boundingBox())!.y).toBe((await all.boundingBox())!.y);
  await all.click();
  await expect(sort).toBeDisabled();
  await expect(add).toBeDisabled();
  release.resolve();
  await expect(page.getByText(/已更新 1 项.*失败 1 项.*延后 1 项/)).toBeVisible();
  await expect(cards.nth(1).getByText('更新失败')).toBeVisible();
  expect(requests).toEqual([{ kind: 'nodes', expectedRevision: 'revision-1' }]);
});

test('React profile editor aligns node pills and only scrolls when height is constrained', async ({ page }) => {
  const state = await mockReactApi(page);
  const path = 'sing-sub/nodes/Tokyo.json';
  const templateUrl = 'sing-sub/templates/Standard.json';
  state.assets = [path, ...Array.from({ length: 5 }, (_, i) => 'sing-sub/nodes/long-example-' + i + '.json')]
    .map(path => ({ path, note: '' }));
  state.templates = [{ path: templateUrl, note: '' }];
  state.profiles = [{ name: 'Daily', note: '', order: 0, templateUrl, nodesPaths: [path], rules: [], inboundRules: [] }];
  await page.setViewportSize({ width: 1120, height: 1440 });
  await openApplication(page);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const area = dialog.getByLabel('配置编辑内容', { exact: true });
  const field = dialog.getByRole('combobox', { name: '节点集' });
  await expect(dialog.getByText('Tokyo', { exact: true })).toBeVisible();
  await expect(async () => {
    const offsets = await dialog.evaluate(root => {
      const middle = (selector: string) => {
        const rect = root.querySelector(selector)!.getBoundingClientRect();
        return rect.y + rect.height / 2;
      };
      return ['input', 'pill', 'inputField'].map(part =>
        Math.abs(middle('.mantine-MultiSelect-' + part) - middle('.mantine-Select-input')));
    });
    expect(Math.max(...offsets)).toBeLessThanOrEqual(1);
    expect(await area.evaluate(el => Math.abs(el.clientHeight - el.firstElementChild!.clientHeight))).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
  await field.click();
  for (let i = 0; i < 4; i++) await page.getByRole('option', { name: 'long-example-' + i }).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => dialog.locator('.mantine-MultiSelect-input').evaluate(el => el.clientHeight)).toBeGreaterThan(44);
  await page.setViewportSize({ width: 1120, height: 620 });
  await expect.poll(() => area.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(497);
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeInViewport();
});

test('React distinguishes load failure from empty data and retries reads', async ({ page }) => {
  const state = await mockReactApi(page);
  let failed = true;
  await page.route('**/api/assets', route => failed
    ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR' } } })
    : route.fallback());
  await page.goto('/#/resources/templates');
  await expect(page.getByRole('alert')).toContainText('加载失败');
  await expect(page.getByText('暂无模板')).toHaveCount(0);
  failed = false;
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText('暂无模板')).toBeVisible();
  expect(state.fileRequests).toHaveLength(0);
});

test('React keeps a single dialog and a frozen draft through offline, errors and conflict', async ({ page }) => {
  await mockReactApi(page);
  const release = Promise.withResolvers<void>();
  let writes = 0;
  await page.route('**/api/state', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes++;
    await release.promise;
    return route.fulfill(writes === 1
      ? { status: 500, json: { error: { code: 'INTERNAL_ERROR', details: { message: 'AUDIT_FIXTURE' } } } }
      : { status: 409, json: { error: { code: 'REVISION_CONFLICT' } } });
  });
  await openApplication(page);
  await page.getByRole('button', { name: '新建配置' }).click();
  const dialog = page.getByRole('dialog');
  const name = dialog.getByRole('textbox', { name: '名称', exact: true });
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await name.fill('draft');
  await page.context().setOffline(true);
  await expect(save).toBeDisabled();
  await page.context().setOffline(false);
  await save.click();
  await expect.poll(() => writes).toBe(1);
  await expect(dialog.locator('[inert] form')).toHaveCount(1);
  release.resolve();
  await expect(name).toHaveValue('draft');
  await expect(page.getByText('AUDIT_FIXTURE')).toHaveCount(0);
  await save.click();
  await expect(dialog).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: '返回' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(name).toHaveValue('draft');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(1);
  await dialog.getByRole('button', { name: '放弃' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '新建配置' })).toBeFocused();
  expect(writes).toBe(2);
});

test('React entry bootstraps after Cloudflare Access', async ({ page }) => {
  await mockReactApi(page);
  await openApplication(page);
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
  await expect(page.getByRole('main').getByText(`v${metadata.version}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/Leovikii/sing-sub');
});

test('React resource times show modification dates and missing dates', async ({ page }, testInfo) => {
  const state = await mockReactApi(page);
  const now = new Date('2026-10-13T06:30:00Z');
  await page.clock.install({ time: now });
  const updatedAt = '2026-10-13T06:28:00Z';
  state.assets = [
    { path: 'sing-sub/nodes/recent.json', note: '备注说明 '.repeat(30), updatedAt },
    { path: 'sing-sub/nodes/legacy.json', note: '' },
    { path: 'sing-sub/nodes/sub.json', note: '', updatedAt, ...{ remoteSubscription: {
      intervalHours: 0, lastCheckedAt: now.toISOString(), nodeCount: 32, skippedCount: 2,
    } } },
    { path: 'sing-sub/nodes/old.json', note: '', updatedAt: '2026-08-01T00:00:00Z' },
  ];
  state.templates = [{ path: 'sing-sub/templates/template.json', note: '', updatedAt }];
  const consoleErrors: string[] = [];
  page.on('pageerror', error => consoleErrors.push(error.message));
  await openApplication(page);
  await page.goto('/#/resources/nodes');
  const card = page.getByRole('article', { name: 'recent', exact: true });
  const sub = page.getByRole('article', { name: 'sub', exact: true });
  await expect(sub).toContainText('远程');
  await expect(sub).toContainText('2分钟前');
  await expect(sub.locator('svg.lucide-cloud, svg.lucide-clock')).toHaveCount(2);
  await expect(sub).not.toContainText(/手动|个节点|跳过/);
  await expect(card).toContainText('2分钟前');
  await expect(card).not.toContainText('上次修改');
  await expect(page.getByRole('article', { name: 'legacy', exact: true })).toContainText('时间未记录');
  await expect(page.getByRole('article', { name: 'old', exact: true })).toContainText('2026');
  await page.clock.fastForward(60_000);
  await expect(card).toContainText('3分钟前');
  const timestamp = card.locator('time');
  await card.getByRole('button', { name: '删除文件', exact: true }).focus();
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
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.goto('/#/resources/templates');
  await expect(page.getByRole('article', { name: 'template' })).toContainText('3分钟前');
  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(page.getByRole('article', { name: 'template' }).locator('time')).toHaveAccessibleDescription(/Last modified:/);
  await expect(page.getByRole('article', { name: 'template' })).not.toContainText('Last modified:');
  await page.getByRole('button', { name: 'Switch color scheme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await expect(page.getByRole('article', { name: 'template' }).locator('time')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('resource-times-dark-en.png'), fullPage: true });
  expect(consoleErrors).toEqual([]);
});

test('React entry persists language and color scheme with native Mantine controls', async ({ page }) => {
  const entryModule = /\/(?:assets\/[^/]+\.js|src-react\/main\.tsx)(?:\?|$)/;
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route(entryModule, route => route.abort());
  await page.goto('/#/profiles');
  await expect(page.locator('#react-root')).toBeEmpty();
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(30, 30, 46)');
  await page.unroute(entryModule);

  await mockReactApi(page);
  await page.reload();

  await page.getByRole('button', { name: '切换颜色模式', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(30, 30, 46)');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(30, 30, 46)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#1e1e2e');

  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await expect(page.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Switch color scheme', exact: true }).click();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff');
});

test('React resource tabs support keyboard, history, and responsive layouts', async ({ page, isMobile, hasTouch }) => {
  await mockReactApi(page);
  await openApplication(page);

  const navigation = page.getByRole('navigation', { name: '主导航' });
  if (isMobile) await page.getByRole('button', { name: '打开导航', exact: true }).click();
  await expect(navigation.getByRole('link')).toHaveCount(4);
  await navigation.getByRole('link', { name: '资源', exact: true }).click();
  if (isMobile) await expect(page.getByRole('dialog', { name: '主导航' })).toBeHidden();
  await expect(page).toHaveURL(/\/resources\/nodes$/);
  await expect(page.getByRole('heading', { name: '资源', exact: true })).toBeVisible();

  const routeSurface = page.getByTestId('route-transition');
  await expect(routeSurface).toHaveCSS('animation-duration', '0.12s');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(routeSurface).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  const tabs = page.getByRole('tablist', { name: '资源' });
  const nodes = tabs.getByRole('tab', { name: '节点' });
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
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box.y, `Resource tabs share one row at ${width}px`).toBe(boxes[0].y);
      expect(box.height).toBe(hasTouch ? 48 : 40);
      expect(box.width).toBeGreaterThanOrEqual(hasTouch ? 48 : 40);
      expect(box.right).toBeLessThanOrEqual(width);
    }
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#/profiles');
  await expect(page.getByRole('heading', { name: 'Profiles', exact: true })).toBeVisible();
  await expect(routeSurface).toHaveCSS('transition-duration', '0s');
});

test('React entry opens mobile navigation and confirms sign out', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await mockReactApi(page);
  await openApplication(page);

  await page.getByRole('button', { name: '打开导航', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(page.getByRole('link', { name: '备份', exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: '主导航' }).getByRole('button', { name: '退出登录', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: '退出登录', exact: true });
  await expect(dialog.getByText('只退出当前设备，不影响数据和其他设备。')).toBeVisible();
  await dialog.getByRole('button', { name: '退出登录', exact: true }).click();

  await expect.poll(() => state.logoutRequests.length).toBe(1);
  await expect(page.getByRole('heading', { name: 'Cloudflare Access signed out' })).toBeVisible();
  await expect(page).toHaveURL('/cdn-cgi/access/logout');
});

test('React entry stays within the viewport matrix and keeps modal actions keyboard accessible', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockReactApi(page);
  await openApplication(page);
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

test('React settings tabs use input density independently of viewport width', async ({ page, hasTouch }) => {
  await mockReactApi(page);
  await page.goto('/#/settings/general');
  const control = page.locator('.mantine-SegmentedControl-root');
  const height = hasTouch ? 44 : 36;
  await expect(control).toBeVisible();
  expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(!!hasTouch);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(control).toHaveCSS('height', height + 'px');
    await expect(page.locator('.mantine-Select-input')).toHaveCSS('height', height + 'px');
    await expect(page.getByRole('link', { name: 'GitHub' })).toHaveCSS('height', height + 'px');
    await expect(control.locator('.mantine-SegmentedControl-indicator')).toHaveCSS('height', (height - 8) + 'px');
    for (const [index, y] of [[2, 1], [1, height - 1]]) {
      const label = control.locator('label').nth(index);
      await label.click({ position: { x: 16, y } });
      await expect(control.getByRole('radio').nth(index)).toBeChecked();
    }
  }
});

test('React settings tabs match section layouts and retain keyboard focus', async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockReactApi(page);
  await openApplication(page);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: '配置', exact: true })).toBeVisible();
  const baseHeading = (await main.getByRole('heading', { name: '配置', exact: true }).boundingBox())!;
  for (const [path, name] of [['resources/nodes', '资源'], ['backup', '备份'], ['settings/general', '设置']]) {
    await page.goto(`/#/${path}`);
    const heading = main.getByRole('heading', { name, exact: true });
    await expect(heading).toBeVisible();
    await expect.poll(async () => {
      const box = await heading.boundingBox();
      return box ? Math.max(Math.abs(box.x - baseHeading.x), Math.abs(box.y - baseHeading.y)) : Infinity;
    }).toBeLessThanOrEqual(1);
  }

  const tabs = page.getByRole('tablist', { name: '设置' });
  const general = tabs.getByRole('tab', { name: '通用' });
  const connections = tabs.getByRole('tab', { name: '订阅' });
  await expect(tabs.getByRole('tab')).toHaveText(['通用', '订阅']);
  const panel = page.getByRole('tabpanel', { name: '通用' });
  await expect(panel.getByText('由 Leovikii 开发', { exact: true })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'GitHub', exact: true })).toBeVisible();
  await general.focus();
  await page.keyboard.press('ArrowRight');
  await expect(connections).toBeFocused();
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings\/connections$/);
  await expect(connections).toBeFocused();
  await page.goBack();
  await expect(general).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  const englishTabs = page.getByRole('tablist', { name: 'Settings' });
  await expect(englishTabs.getByRole('tab')).toHaveText(['General', 'Subscription']);
  await expect(page.getByText('Developed by Leovikii', { exact: true })).toBeVisible();
  await englishTabs.getByRole('tab', { name: 'Subscription' }).click();
  await expect(page.getByRole('textbox', { name: 'Subscription token', exact: true })).toBeVisible();
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const boxes = await englishTabs.getByRole('tab').evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box.y).toBe(boxes[0].y);
      expect(box.height).toBe(hasTouch ? 48 : 40);
      expect(box.right).toBeLessThanOrEqual(width);
    }
  }
});

test('React settings rotate tokens with explicit confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const state = await mockReactApi(page);
  await openApplication(page);

  await page.getByRole('link', { name: '设置', exact: true }).click();
  const connections = page.getByRole('tab', { name: '订阅', exact: true });
  await connections.click();
  await expect(page).toHaveURL(/\/settings\/connections$/);
  await expect(connections).toHaveAttribute('aria-selected', 'true');
  const token = page.getByLabel('订阅 Token', { exact: true });
  await expect(token).toHaveAttribute('type', 'password');
  await expect(token).toHaveValue('subscription-token');
  await page.getByRole('button', { name: '复制', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('subscription-token');
  await expect(page.getByRole('button', { name: '显示或隐藏订阅 Token' })).toBeVisible();

  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  const rotateDialog = page.getByRole('dialog');
  await rotateDialog.getByRole('button', { name: '重新生成 Token', exact: true }).click();
  await expect.poll(() => state.settingsRequests.length).toBe(1);
  expect(state.settingsRequests[0].postDataJSON()).toEqual({
    expectedRevision: 'revision-1',
    confirm: true,
  });
  await expect(token).toHaveValue('rotated-token');

});

test('React resources edit validated JSON with lazy CodeMirror search and replace', async ({ page, hasTouch }) => {
  const editorRequests: string[] = [];
  page.on('request', request => {
    if (/\/(?:assets\/CodeEditor-[^/]+\.js|src-react\/components\/CodeEditor\/CodeEditor\.tsx)(?:\?|$)/.test(request.url())) editorRequests.push(request.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await mockReactApi(page);
  const noNotePath = 'sing-sub/nodes/client.json';
  state.assets = [{ path: noNotePath, note: '' }];
  state.contents[noNotePath] = JSON.stringify({ inbounds: [], outbounds: [] }, null, 2);
  await openApplication(page);

  await page.getByRole('link', { name: '资源', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '节点' })).toBeVisible();
  await expect(page.getByTestId('code-editor-shell')).toHaveCount(0);
  const noNoteCard = page.getByRole('article', { name: 'client', exact: true });
  await expect(noNoteCard).not.toContainText('无备注');
  await noNoteCard.getByRole('button', { name: '预览 client', exact: true }).click();
  const noNoteDialog = page.getByRole('dialog');
  const noNoteHeader = noNoteDialog.getByTestId('entity-editor-header');
  await expect(noNoteDialog).toHaveAccessibleName('节点 client');
  await expect(noNoteHeader.getByText('节点', { exact: true })).toBeVisible();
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
  await replaceEditorContent('{"outbounds":[{"type":"http","tag":"x"},{"type":"http","tag":"x"}]}');
  await expect(dialog.getByText('同一方向的节点 tag 不能重复。')).toBeVisible();
  await expect(saveButton).toBeDisabled();
  await replaceEditorContent('{"inbounds":[],"outbounds":[],"label":"edge-label edge-label"}');
  await nameEditor.fill('edge-nodes');
  await expect.poll(() => jsonEditor.evaluate(element => (element as HTMLElement).innerText))
    .toBe('{"inbounds":[],"outbounds":[],"label":"edge-label edge-label"}');
  const format = dialog.getByRole('button', { name: '格式化 JSON', exact: true });
  await format.click();
  await expect.poll(() => jsonEditor.evaluate((element) => (element as HTMLElement).innerText)).toBe(
    '{\n  "inbounds": [],\n  "outbounds": [],\n  "label": "edge-label edge-label"\n}',
  );
  await expect(format).toBeVisible();
  await jsonEditor.press('Control+f');
  const findInput = page.getByRole('textbox', { name: '查找', exact: true });
  await expect(findInput).toBeVisible();
  await findInput.press('Escape');
  await expect(findInput).toBeHidden();
  await expect(dialog).toBeVisible();
  await jsonEditor.press('Control+f');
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
  const closeSearch = await editorShell.locator('.cm-search button[name="close"]').boundingBox();
  expect(closeSearch!.height).toBeGreaterThanOrEqual(hasTouch ? 44 : 32);
  expect(findBox!.x + findBox!.width).toBeLessThanOrEqual(closeSearch!.x);
  expect(replaceAllBox).not.toBeNull();
  for (const box of [findBox!, replaceAllBox!]) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  for (const control of await editorToolbar.getByRole('button').all()) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBe(hasTouch ? 44 : 32);
    expect(box!.height).toBe(hasTouch ? 44 : 32);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '替换当前项', exact: true }).click();
  await expect(jsonEditor).toContainText('"label": "node-label edge-label"');
  await page.getByRole('button', { name: '全部替换', exact: true }).click();
  await expect(jsonEditor).toContainText('"label": "node-label node-label"');
  await dialog.getByRole('textbox', { name: '备注', exact: true }).fill('Edge nodes');
  await dialog.getByText('预览', { exact: true }).click();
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
  await expect(previewDialog).toHaveAccessibleName('节点 edge-nodes');
  await expect(previewHeader.getByText('节点', { exact: true })).toBeVisible();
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
  await expect(previewDialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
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
  expect(Math.abs(previewDialogBox!.y - editDialogBox!.y)).toBeLessThanOrEqual(1);
  for (const sample of transitionDialogBoxes) {
    expect(Math.abs(sample.x - previewDialogBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample.y - previewDialogBox!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample.width - previewDialogBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample.height - editDialogBox!.height)).toBeLessThanOrEqual(1);
  }
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(previewDialog).toBeHidden();

  await page.setViewportSize({ width: 320, height: 900 });
  await expect.poll(() => page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ))).toBeLessThanOrEqual(0);
  for (const control of [
    assetCard.getByRole('button', { name: '编辑', exact: true }),
    assetCard.getByRole('button', { name: '删除文件', exact: true }),
  ]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBe(hasTouch ? 44 : 32);
    expect(box!.height).toBe(hasTouch ? 44 : 32);
  }
  await assetCard.getByRole('button', { name: '预览 edge-nodes', exact: true }).press('Enter');
  const mobilePreviewDialog = page.getByRole('dialog');
  await expect(mobilePreviewDialog.getByText('"inbounds": []', { exact: false })).toBeVisible();
  expect(await mobilePreviewDialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await mobilePreviewDialog.getByRole('button', { name: '关闭', exact: true }).click();

  await assetCard.getByRole('button', { name: '删除文件', exact: true }).click();
  await expect(dialog.getByText('确定删除 edge-nodes 吗？引用该文件的配置可能会被更新。', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
});

test('React Access diagnostics distinguish challenge, denial and wrong audience without renewal', async ({ page }) => {
  await mockReactApi(page);
  let calls = 0;
  await page.route('**/api/bootstrap', async route => {
    calls++;
    expect(route.request().headers()['x-requested-with']).toBe('XMLHttpRequest');
    if (calls === 1) return route.fulfill({ status: 403, headers: { 'cf-mitigated': 'challenge' }, contentType: 'text/html', body: 'challenge' });
    if (calls === 2) return route.fulfill({ status: 403, contentType: 'text/html', body: 'denied' });
    return route.fulfill({ status: 401, json: { error: { code: 'NOT_AUTHENTICATED', requestId: 'req-1',
      details: { reason: 'ACCESS_AUDIENCE_MISMATCH' } } } });
  });
  await page.goto('/');
  await expect(page.getByText('请刷新页面完成安全检查。')).toBeVisible();
  await page.reload();
  await expect(page.getByText('没有工作区访问权限。')).toBeVisible();
  await page.reload();
  await expect(page.getByText('请检查 Cloudflare Access 应用配置。')).toBeVisible();
  await expect(page.getByText('ACCESS_AUDIENCE_MISMATCH req-1')).toBeVisible();
  expect(calls).toBe(3);
});

test('React Access renewal reloads once when the session has no draft', async ({ page }) => {
  const state = await mockReactApi(page);
  state.authenticated = false;
  let bootstraps = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/bootstrap') bootstraps += 1;
  });
  await page.goto('/#/profiles');
  await expect.poll(() => bootstraps).toBe(2);
  const signIn = page.getByRole('button', { name: '重新登录', exact: true });
  await expect(signIn).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('登录已失效');
  state.authenticated = true;
  await signIn.click();
  await expect(page.getByRole('heading', { name: '配置', exact: true })).toBeVisible();
  expect(bootstraps).toBe(3);
});

test('React Access renewal preserves a profile draft and lets it save after sign-in', async ({ page }) => {
  const state = await mockReactApi(page);
  await openApplication(page);
  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  const name = page.getByRole('textbox', { name: '名称', exact: true });
  const note = page.getByRole('textbox', { name: '备注', exact: true });
  const save = page.getByRole('button', { name: '保存', exact: true });
  await name.fill('session-draft');
  await note.fill('Kept after sign-in');
  state.authenticated = false;
  await save.click();

  const renewal = page.getByRole('dialog', { name: '配置 session-draft' }).filter({ hasText: '登录已失效，请重新登录。' });
  await expect(renewal).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(renewal.getByRole('link', { name: '在新标签页登录' })).toHaveAttribute('target', '_blank');
  expect(await page.evaluate(() => sessionStorage.getItem('sing-sub.access-renewed-at'))).toBeNull();
  await renewal.getByRole('button', { name: '继续编辑' }).click();
  await expect(renewal).toBeVisible();
  await expect(renewal.getByRole('alert')).toContainText('请在新标签页登录后重试');
  await expect(renewal.getByRole('button', { name: '继续编辑' })).toBeEnabled();
  expect(state.stateRequests).toHaveLength(0);

  state.authenticated = true;
  await renewal.getByRole('button', { name: '继续编辑' }).click();
  await expect(renewal).toBeHidden();
  await expect(name).toHaveValue('session-draft');
  await expect(note).toHaveValue('Kept after sign-in');
  await save.click();
  await expect(page.getByRole('article', { name: 'session-draft' })).toBeVisible();
  expect(state.stateRequests).toHaveLength(1);
});

test('React profiles create, preview, copy, duplicate, and delete through Mantine dialogs', async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const state = await mockReactApi(page);
  await openApplication(page);

  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('smoke-profile');
  await dialog.getByRole('textbox', { name: '备注', exact: true }).fill('Primary subscription');
  await dialog.getByText('预览', { exact: true }).click();
  const previewText = dialog.getByText('"profile": "smoke-profile"', { exact: false });
  await expect(previewText).toBeVisible();
  const beforeExit = await dialog.boundingBox();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog.getByRole('button', { name: '继续' })).toBeFocused();
  await expect(previewText).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(beforeExit);
  await page.keyboard.press('Escape');
  await expect(previewText).toBeVisible();
  expect(state.stateRequests).toHaveLength(0);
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
  const [titleBox, editBox, deleteBox] = await Promise.all([
    profileCard.getByText('smoke-profile', { exact: true }).boundingBox(),
    profileCard.getByRole('button', { name: '编辑', exact: true }).boundingBox(),
    profileCard.getByRole('button', { name: '删除配置', exact: true }).boundingBox(),
  ]);
  expect(titleBox).not.toBeNull();
  expect(editBox).not.toBeNull();
  expect(deleteBox).not.toBeNull();
  expect(editBox!.x).toBeGreaterThan(titleBox!.x);
  for (const box of [editBox!, deleteBox!]) {
    expect(box.width).toBe(hasTouch ? 44 : 32);
    expect(box.height).toBe(hasTouch ? 44 : 32);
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
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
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

  await page.getByRole('button', { name: '复制配置', exact: true }).click();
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
  await copyCard.getByRole('button', { name: '删除配置', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '删除', exact: true }).click();
  await expect.poll(() => state.stateRequests.length).toBe(3);
  await expect(page.getByText('smoke-profile_copy', { exact: true })).toBeHidden();
});

async function newRemoteNode(page: Page) {
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await page.getByRole('combobox', { name: '节点来源' }).click();
  await page.getByRole('option', { name: '远程订阅' }).click();
}

test('React closes untouched remote forms and guards real edits', async ({ page }) => {
  await mockReactApi(page);
  await page.goto('/#/resources/nodes');
  const cancel = page.getByRole('button', { name: '取消', exact: true });
  await newRemoteNode(page);
  await cancel.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await newRemoteNode(page);
  await page.getByLabel('节点名前缀').fill('A ');
  await cancel.click();
  const prefix = page.getByLabel('节点名前缀');
  await expect(prefix).toBeVisible();
  await expect(page.getByRole('button', { name: '继续' })).toBeFocused();
  await prefix.fill('B');
  await expect(cancel).toBeVisible();
  await expect(prefix).toBeFocused();
});

test('React updates remote modal timestamps and errors without losing the current file', async ({ page, isMobile }) => {
  const state = await mockReactApi(page);
  const path = 'sing-sub/nodes/live.json';
  const first = '2026-12-01T00:00:00.000Z';
  const next = '2026-12-02T00:00:00.000Z';
  const setup = (updatedAt: string, nodeCount: number, lastErrorCode?: string) => {
    const remoteSubscription = { host: 'provider.example', intervalHours: 24, nodeCount, lastErrorCode };
    state.assets = [{ path, note: '', updatedAt, ...{ remoteSubscription } }];
    state.metadata[path] = { editor: { remoteSubscription } } as EntityMetadata;
  };
  state.remoteUrls[path] = 'https://provider.example/live';
  setup(first, 1);
  let calls = 0;
  await page.route('**/api/assets/remote/refresh', async route => {
    if (++calls === 1) {
      setup(first, 1, 'REMOTE_EMPTY');
      return route.fulfill({ status: 422, json: { error: { code: 'REMOTE_EMPTY' } } });
    }
    setup(next, 2);
    state.contents[path] = JSON.stringify({ outbounds: [{ type: 'http', tag: 'one' }, { type: 'http', tag: 'two' }] });
    state.revision++;
    return route.fulfill({ json: { data: { revision: 'revision-' + state.revision } } });
  });
  await page.goto('/#/resources/nodes');
  await page.getByRole('article', { name: 'live' }).getByRole('button', { name: '编辑' }).click();
  const dialog = page.getByRole('dialog');
  const update = dialog.getByRole('button', { name: '立即更新' });
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  await expect(update).toBeVisible();
  const left = await update.boundingBox();
  const right = await cancel.boundingBox();
  expect(left!.x).toBeLessThan(right!.x);
  if (isMobile) expect(left!.y + left!.height + 6).toBeCloseTo(right!.y, 0);
  else expect(left!.y).toBeCloseTo(right!.y, 0);
  await dialog.getByLabel('节点名前缀').fill('change');
  await cancel.click();
  expect(await dialog.getByRole('button', { name: '继续' }).boundingBox()).toEqual(right);
  await page.keyboard.press('Escape');
  await dialog.getByLabel('节点名前缀').clear();
  expect(await update.boundingBox()).toEqual(left);
  await update.click();
  await expect(dialog.getByText(/未找到有效节点/)).toBeVisible();
  await expect(dialog.locator('time')).toHaveAttribute('datetime', first);
  await update.click();
  await expect(dialog.getByText(/2 个节点/)).toBeVisible();
  await expect(dialog.getByText(/未找到有效节点/)).toHaveCount(0);
  await expect(dialog.locator('time')).toHaveAttribute('datetime', next);
  await dialog.getByText('预览', { exact: true }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('two');
  await dialog.getByText('编辑', { exact: true }).click();
  const prefix = dialog.getByLabel('节点名前缀');
  await prefix.fill('test');
  let previews = 0;
  const pending = Promise.withResolvers<void>();
  await page.route('**/api/assets/remote/preview', async route => {
    expect(route.request().postDataJSON()).toEqual({ path, tagPrefix: 'test' });
    await pending.promise;
    if (!previews++) return route.fulfill({ status: 422, json: { error: { code: 'REMOTE_EMPTY' } } });
    return route.fulfill({ json: { data: { outbounds: [{ type: 'http', tag: 'test-one' }] } } });
  });
  await dialog.getByText('预览', { exact: true }).click();
  await expect(dialog.getByRole('status', { name: '加载中' })).toBeVisible();
  await expect(prefix).toBeDisabled();
  pending.resolve();
  await expect(dialog.getByRole('alert')).toContainText('未找到有效节点');
  await expect.poll(() => previews).toBe(1);
  await expect(prefix).toBeEnabled();
  await expect(prefix).toHaveValue('test');
  await dialog.getByText('预览', { exact: true }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('test-one');
  await dialog.getByText('编辑', { exact: true }).click();
  await prefix.clear();
  await dialog.getByText('预览', { exact: true }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('two');
  expect(previews).toBe(2);
});
test('React creates a remote node set from a single entry and validates its settings', async ({ page }) => {
  const state = await mockReactApi(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/#/resources/nodes');
  await expect(page.getByRole('button', { name: /^新建/ })).toHaveCount(1);
  expect(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => /CodeEditor-.*\.js/.test(entry.name)))).toBe(false);
  await newRemoteNode(page);
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await dialog.getByRole('textbox', { name: '名称' }).fill('fresh');
  await expect(save).toBeDisabled();
  const link = dialog.getByLabel('订阅链接', { exact: true });
  await expect(link).toHaveAttribute('type', 'url');
  await expect(link).toHaveAttribute('autocomplete', 'off');
  await expect(dialog.getByTestId('resource-mode-control').locator('input[value="preview"]')).toBeDisabled();
  await link.fill('http://invalid.example/sub');
  await expect(save).toBeDisabled();
  await expect(dialog.getByText('仅支持公网 HTTPS 链接')).toBeVisible();
  await link.fill('https://provider.example/sub');
  await dialog.getByRole('combobox', { name: '更新周期' }).click();
  await expect(page.getByRole('option')).toHaveText(['每天', '3 天', '7 天']);
  await page.getByRole('option', { name: '7 天' }).click();
  const auto = dialog.getByRole('switch', { name: '自动更新' });
  await auto.click();
  await auto.click();
  await expect(dialog.getByRole('combobox', { name: '更新周期' })).toHaveValue('7 天');
  await dialog.getByLabel('节点名前缀').fill('A ');
  await expect(save).toBeEnabled();
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  let payload;
  await page.route('**/api/assets/remote', async route => {
    const { intervalHours, createOnly, tagPrefix, path } = route.request().postDataJSON();
    payload = { intervalHours, createOnly, tagPrefix, path };
    state.revision++;
    await route.fulfill({ json: { data: { success: true, revision: 'revision-' + state.revision } } });
  });
  await save.click();
  await expect(dialog).toBeHidden();
  expect(payload).toEqual({ intervalHours: 168, createOnly: true, tagPrefix: 'A ', path: 'sing-sub/nodes/fresh.json' });
});

test('React remote URL stays scoped to the edited node', async ({ page }) => {
  const state = await mockReactApi(page);
  const reads: boolean[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/file') reads.push(url.searchParams.has('includeSource'));
  });
  for (const name of ['alpha', 'beta']) {
    const path = 'sing-sub/nodes/' + name + '.json';
    state.assets.push({ path, note: '' });
    state.contents[path] = '{"outbounds":[]}';
    state.metadata[path] = { editor: { remoteSubscription: { bindingId: name, host: 'provider.example', intervalHours: 24 } } } as EntityMetadata;
    state.remoteUrls[path] = 'https://provider.example/sub?key=' + name;
  }
  await page.goto('/#/resources/nodes');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: '预览 alpha', exact: true }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('outbounds');
  expect(reads).toEqual([false]);
  await dialog.getByText('编辑', { exact: true }).click();
  const link = dialog.getByLabel('订阅链接', { exact: true });
  await expect(link).toHaveValue('https://provider.example/sub?key=alpha');
  await link.selectText();
  await expect(link).toBeEditable();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('article', { name: 'beta' }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(link).toHaveValue('https://provider.example/sub?key=beta');
  expect(reads).toEqual([false, true, true]);
});

test('React remote template reserves the edit layout and fits preview from either entry', async ({ page, isMobile }) => {
  const state = await mockReactApi(page);
  await page.setViewportSize({ width: isMobile ? 390 : 1120, height: 1200 });
  const path = 'sing-sub/templates/demo.json';
  const remoteSubscription = { host: 'fixture.example', intervalHours: 24 };
  state.templates = [{ path, note: '', ...{ remoteSubscription } }];
  state.metadata[path] = { editor: { remoteSubscription } } as EntityMetadata;
  state.contents[path] = JSON.stringify({ items: Array(200).fill('demo') }, null, 2);
  state.remoteUrls[path] = 'https://fixture.example/demo';
  const wait = Promise.withResolvers<void>();
  let fail = true;
  await page.route('**/api/file**', async route => {
    if (fail) {
      fail = false;
      return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR' } } });
    }
    await wait.promise;
    await route.fallback();
  });
  await page.goto('/#/resources/templates');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await dialog.getByRole('button', { name: '重试' }).click();
  await expect(dialog.getByRole('status', { name: '加载中' })).toBeVisible();
  const mode = dialog.getByTestId('resource-mode-control');
  const before = [await dialog.boundingBox(), await mode.boundingBox()];
  wait.resolve();
  const url = dialog.getByLabel('模板链接');
  await expect(url).toHaveValue(state.remoteUrls[path]);
  expect([await dialog.boundingBox(), await mode.boundingBox()]).toEqual(before);
  await mode.getByText('预览').click();
  const viewport = dialog.locator('.mantine-ScrollArea-viewport');
  const switched = await viewport.boundingBox();
  expect(switched!.height).toBeGreaterThan(600);
  await viewport.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await mode.getByText('编辑').click();
  await expect(url).toBeVisible();
  await mode.getByText('预览').click();
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1);
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: '预览 demo' }).click();
  expect(await viewport.boundingBox()).toEqual(switched);
  await mode.getByText('编辑').click();
  await expect(url).toHaveValue(state.remoteUrls[path]);
  const source = dialog.getByLabel('模板来源');
  await source.click();
  await page.getByRole('option', { name: '本地模板' }).click();
  await expect(dialog.getByText('保存当前内容，停止同步。')).toBeVisible();
  await expect(dialog.getByTestId('code-editor-shell')).toContainText('demo');
  await source.click();
  await page.getByRole('option', { name: '远程模板' }).click();
  await expect(dialog.getByText('保存当前内容，停止同步。')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(state.fileRequests).toHaveLength(0);
  const detached: Request[] = [];
  await page.route('**/api/assets/remote', async route => {
    detached.push(route.request());
    await route.fulfill({ json: { data: { revision: 'revision-2' } } });
  });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await source.click();
  await page.getByRole('option', { name: '本地模板' }).click();
  const input = dialog.getByRole('textbox', { name: 'JSON 编辑器' });
  await input.press('Control+Home');
  await input.press('ArrowRight');
  await page.keyboard.insertText('"changed": true,');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(detached).toHaveLength(1);
  expect(detached[0].method()).toBe('DELETE');
  expect(JSON.parse(detached[0].postDataJSON().content)).toEqual({ ...JSON.parse(state.contents[path]), changed: true });
});

test('React reloads a stale resource only after an explicit decision', async ({ page }) => {
  const state = await mockReactApi(page);
  const path = 'sing-sub/templates/stale.json';
  state.templates = [{ path, note: '' }];
  state.contents[path] = '{}';
  let writes = 0;
  await page.route('**/api/file**', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes++;
    state.templates[0].note = 'latest';
    state.revision++;
    return route.fulfill({ status: 409, json: { error: { code: 'REVISION_CONFLICT' } } });
  });
  await page.goto('/#/resources/templates');
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const note = dialog.getByLabel('备注', { exact: true });
  await note.fill('draft');
  await expect(dialog.getByTestId('code-editor-shell')).toBeVisible();
  const before = await dialog.boundingBox();
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await save.click();
  await expect(dialog.getByRole('button', { name: '返回' })).toBeFocused();
  await expect(note).toHaveValue('draft');
  expect(await dialog.boundingBox()).toEqual(before);
  await expect(dialog.getByRole('button', { name: '覆盖' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(save).toBeFocused();
  await save.click();
  await dialog.getByRole('button', { name: '重新加载' }).click();
  await expect(note).toHaveValue('latest');
  await expect(save).toBeDisabled();
  expect(writes).toBe(2);
});

test('React guards changed local inbounds and allows a single route discard', async ({ page }) => {
  const state = await mockReactApi(page);
  const path = 'sing-sub/nodes/incoming.json';
  state.assets = [{ path, note: '' }];
  state.contents[path] = '{"inbounds":[],"outbounds":[]}';
  let writes = 0;
  await page.route('**/api/assets/remote', async route => {
    writes++;
    await route.abort();
  });
  await page.goto('/#/resources/templates');
  await page.getByRole('tab', { name: '节点' }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const editor = dialog.getByRole('textbox', { name: 'JSON 编辑器' });
  await editor.press('Control+a');
  await page.keyboard.insertText('{"inbounds":[{"type":"mixed","tag":"draft"}],"outbounds":[]}');
  await dialog.getByLabel('节点来源').click();
  await page.getByRole('option', { name: '远程订阅' }).click();
  await dialog.getByLabel('订阅链接', { exact: true }).fill('https://fixture.example/sub');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('请先保存本地修改。')).toBeVisible();
  await dialog.getByLabel('节点来源').click();
  await page.getByRole('option', { name: '本地节点' }).click();
  await expect(editor).toContainText('draft');
  const box = await dialog.boundingBox();
  await page.goBack();
  await expect(dialog.getByRole('button', { name: '继续' })).toBeFocused();
  expect(await dialog.boundingBox()).toEqual(box);
  await page.keyboard.press('Escape');
  await expect(editor).toContainText('draft');
  await page.goBack();
  await dialog.getByRole('button', { name: '放弃' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/resources\/templates/);
  expect(writes).toBe(0);
});

test('React template overwrite keeps the footer fixed and protects only nonempty content', async ({ page, isMobile }) => {
  const state = await mockReactApi(page);
  const name = 'template'.repeat(12);
  const path = 'sing-sub/templates/' + name + '.json';
  state.templates = [{ path, note: '' }];
  state.contents[path] = '{"saved":true}';
  const writes: Request[] = [];
  const wait = Promise.withResolvers<void>();
  await page.route('**/api/assets/remote', async route => {
    writes.push(route.request());
    await wait.promise;
    await route.fulfill({ json: { data: { revision: 'revision-' + ++state.revision } } });
  });
  await page.goto('/#/resources/templates');
  const dialog = page.getByRole('dialog');
  const bind = async () => {
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await dialog.getByLabel('模板来源').click();
    await page.getByRole('option', { name: '远程模板' }).click();
    await dialog.getByLabel('模板链接').fill('https://fixture.example/template');
  };
  await bind();
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  const back = dialog.getByRole('button', { name: '返回' });
  const replace = dialog.getByRole('button', { name: '覆盖', exact: true });
  for (const width of isMobile ? [320, 390, 412] : [768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(save).toBeEnabled();
    if (width === 768) await expect.poll(async () => (await dialog.boundingBox())!.width).toBeLessThan(width);
    await save.focus();
    const sample = await save.evaluateHandle(button => {
      const footer = button.parentElement!.parentElement!;
      const root = footer.closest('[role=dialog]')!;
      const elements = [root, root.querySelector('header')!, root.querySelector('.mantine-Modal-body')!,
        footer, button.previousElementSibling!, button];
      const read = () => elements.flatMap(el => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        return [left, right, top, bottom, el.scrollTop];
      });
      const initial = read();
      let delta = 0;
      const record = () => {
        delta = Math.max(delta, ...read().map((val, i) => Math.abs(val - initial[i])));
        frame = requestAnimationFrame(record);
      };
      let frame = requestAnimationFrame(record);
      return () => { cancelAnimationFrame(frame); return delta; };
    });
    await save.dblclick();
    await expect(back).toBeFocused();
    await expect(dialog.getByText('将覆盖本地模板。')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(save).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(back).toBeFocused();
    await back.click();
    await expect(save).toBeFocused();
    expect(await sample.evaluate(stop => stop())).toBeLessThanOrEqual(1);
    await sample.dispose();
  }
  await save.click();
  await dialog.getByLabel('备注', { exact: true }).fill('updated');
  await expect(replace).toHaveCount(0);
  expect(writes).toHaveLength(0);
  await save.click();
  const box = await replace.boundingBox();
  await replace.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(await replace.boundingBox()).toEqual(box);
  wait.resolve();
  await expect(dialog).toBeHidden();
  state.contents[path] = '{  }';
  await bind();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(2);
});

test('React previews, binds, refreshes, detaches and imports nodes', async ({ page }) => {
  const state = await mockReactApi(page);
  const path = 'sing-sub/nodes/example.json';
  const inbounds = [{ type: 'mixed', tag: 'lan' }];
  const outbounds = [{ type: 'http', tag: 'HK', server: 'proxy.example', server_port: 8080 }];
  state.assets = [{ path, note: '' }];
  state.contents[path] = JSON.stringify({ inbounds, outbounds });
  const methods: string[] = [];
  const config = { bindingId: 'a', host: 'provider.example', intervalHours: 24, nodeCount: 1, lastStatus: 'ok' };
  await page.route('**/api/assets/remote**', async route => {
    const request = route.request();
    const input = request.postDataJSON();
    const respond = (data: unknown) => route.fulfill({ json: { data } });
    if (request.url().endsWith('/preview')) {
      methods.push(input.rawText ? 'paste' : 'preview');
      return respond({ outbounds: input.rawText ? [{ ...outbounds[0], tag: 'Tokyo' }, { ...outbounds[0], tag: 'HK' }] : outbounds, stats: { nodeCount: 1, skippedCount: 0 } });
    }
    methods.push(request.method());
    expect(input.expectedRevision).toBe('revision-' + state.revision);
    const remote = request.method() !== 'DELETE';
    if (input.url) state.remoteUrls[path] = input.url;
    if (input.note === 'updated') expect(input).not.toHaveProperty('url');
    const remoteSubscription = remote ? config : undefined;
    state.metadata[path] = { editor: { remoteSubscription } } as EntityMetadata;
    state.assets = [{ path, note: '', ...{ remoteSubscription } }];
    state.revision++;
    return respond({ success: true, revision: 'revision-' + state.revision });
  });
  await page.goto('/#/resources/nodes');
  const card = page.getByRole('article', { name: 'example' });
  const edit = card.getByRole('button', { name: '编辑', exact: true });
  const dialog = page.getByRole('dialog');
  const source = dialog.getByRole('combobox', { name: '节点来源' });
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await edit.click();
  await source.click();
  await page.getByRole('option', { name: '远程订阅' }).click();
  const link = dialog.getByLabel('订阅链接', { exact: true });
  const original = 'https://provider.example/sub?key=a%2Fb&format=json';
  await link.fill(original);
  await expect(dialog.getByRole('button', { name: '试转换' })).toHaveCount(0);
  await dialog.getByText('预览', { exact: true }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('HK');
  await dialog.getByText('编辑', { exact: true }).click();
  await save.click();
  await page.getByRole('button', { name: '覆盖' }).click();
  await expect(card.getByText('远程', { exact: true })).toBeVisible();
  await expect(card).not.toContainText(/24h|个节点|MiB/);
  await card.getByRole('button', { name: '立即更新' }).click();
  await expect.poll(() => methods.join(',')).toBe('preview,PUT,POST');
  await page.reload();
  await edit.click();
  await expect(link).toHaveValue(original);
  await expect(link).toHaveAttribute('type', 'url');
  await expect(save).toBeDisabled();
  await link.fill('');
  await expect(save).toBeDisabled();
  await link.fill(original + '&next=1');
  await expect(save).toBeEnabled();
  await link.fill(original);
  await expect(save).toBeDisabled();
  await dialog.getByText('预览', { exact: true }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('HK');
  await dialog.getByText('编辑', { exact: true }).click();
  await dialog.getByRole('textbox', { name: '备注', exact: true }).fill('updated');
  await save.click();
  await expect(dialog).toBeHidden();
  await card.getByRole('button', { name: '预览 example' }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('HK');
  await dialog.getByText('编辑', { exact: true }).click();
  await expect(link).toHaveValue(original);
  await link.fill(original + '&next=1');
  await save.click();
  await expect(dialog).toBeHidden();
  await edit.click();
  await expect(link).toHaveValue(original + '&next=1');
  await expect(dialog.getByTestId('code-editor-shell')).toHaveCount(0);
  expect(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => /CodeEditor-.*\.js/.test(entry.name)))).toBe(false);
  await source.click();
  await page.getByRole('option', { name: '本地节点' }).click();
  await save.click();
  await expect(dialog).toBeHidden();
  await edit.click();
  const editorBox = await dialog.boundingBox();
  const importer = dialog.filter({ has: page.getByLabel('分享链接或 YAML') });
  await dialog.getByRole('button', { name: '导入链接' }).click();
  await expect(importer).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(editorBox);
  await page.keyboard.press('Escape');
  await expect(dialog.getByTestId('code-editor-input')).toBeFocused();
  await expect(importer).toBeHidden();
  await dialog.getByRole('button', { name: '导入链接' }).click();
  await importer.getByLabel('分享链接或 YAML').fill('http://proxy.example:8080#Tokyo');
  await importer.getByRole('button', { name: '导入', exact: true }).click();
  await expect(importer).toBeHidden();
  await expect(dialog.getByTestId('code-editor-shell')).toContainText('Tokyo');
  await expect(dialog.getByTestId('code-editor-shell')).toContainText('HK (2)');
  await expect(dialog.getByTestId('code-editor-shell')).toContainText('"HK"');
  await expect(dialog.getByTestId('code-editor-shell')).toContainText('lan');
  expect(methods).toEqual(['preview', 'PUT', 'POST', 'PUT', 'PUT', 'DELETE', 'paste']);
});

test('React saves node sets in selection order and keeps outbounds separate', async ({ page }) => {
  const state = await mockReactApi(page);
  const a = 'sing-sub/nodes/a.json';
  const b = 'sing-sub/nodes/b.json';
  state.assets = [a, b].map(path => ({ path, note: '' }));
  state.contents[b] = JSON.stringify({ outbounds: [{ type: 'http', tag: 'proxy' }] });
  await openApplication(page);
  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('ordered');
  const picker = dialog.getByRole('combobox', { name: '节点集', exact: true });
  await picker.click();
  for (const name of ['b', 'a']) await page.getByRole('option', { name, exact: true }).click();
  await picker.press('Escape');
  await expect(dialog.getByText('所选节点集没有入站节点。')).toBeVisible();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => state.profiles[0]?.nodesPaths).toEqual([b, a]);
  expect(state.profiles[0]).not.toHaveProperty('nodesPath');
});

test('React profile filters preserve protocol semantics without overflowing mobile layouts', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const state = await mockReactApi(page);
  const nodesPath = 'sing-sub/nodes/filter-nodes.json';
  const other = 'sing-sub/nodes/other.json';
  state.assets = [{ path: nodesPath, note: 'Filter nodes' }, { path: other, note: '' }];
  state.contents[other] = JSON.stringify({ inbounds: [{ type: 'http', tag: 'home-vr-in' }] });
  state.contents[nodesPath] = JSON.stringify({
    inbounds: [
      { type: 'vless', tag: 'home-vr-in' },
      { type: 'trojan', tag: 'very-long-mobile-node-name-that-must-not-overflow-the-profile-editor-in' },
      { type: 'custom', tag: 'unknown-in' },
    ],
    outbounds: [],
  });
  await openApplication(page);

  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: '节点集', exact: true }).click();
  await page.getByRole('option', { name: 'filter-nodes', exact: true }).click();
  await page.getByRole('option', { name: 'other', exact: true }).click();
  await expect(dialog.getByText(/以下 tag 重复.*home-vr-in/)).toBeVisible();
  await dialog.getByRole('combobox', { name: '节点集', exact: true }).press('Escape');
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

test('React backup export combines warnings for selected remote modules', async ({ page }) => {
  const state = await mockReactApi(page);
  const remote = { note: '', remoteSubscription: { host: 'example.org', intervalHours: 24 } };
  state.assets = [{ ...remote, path: 'sing-sub/nodes/one.json' }];
  state.templates = [{ ...remote, path: 'sing-sub/templates/one.json' }];
  await page.goto('/#/backup');
  await page.getByRole('button', { name: '导出备份' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('group', { name: '备份模块' })).toBeVisible();
  const warnings = dialog.locator('p');
  await expect(warnings).toHaveText([/私密链接和节点凭据/, /远程出站和模板正文/]);
  await dialog.getByRole('checkbox', { name: '节点' }).uncheck();
  await expect(warnings).toHaveText([/私密链接，请勿分享/, /远程模板不含正文/]);
  await dialog.getByRole('checkbox', { name: '模板' }).uncheck();
  await expect(warnings).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: '节点' }).check();
  await expect(warnings).toHaveText([/私密链接和节点凭据/, /远程订阅不含出站/]);
});

test('React backup downloads, validates, previews changes and confirms deletion', async ({ page }) => {
  await mockReactApi(page);
  const text = JSON.stringify({ version: 3, sourceRevision: 'revision-1', modules: ['nodes'], nodes: [] });
  const writes: Request[] = [];
  await page.route('**/api/backup/*', async route => {
    const request = route.request();
    if (/\/webdav$/.test(request.url())) return route.fallback();
    if (request.url().endsWith('/download')) {
      expect(request.postDataJSON()).toEqual({ modules: ['nodes'] });
      return route.fulfill({ json: { data: { text } } });
    }
    if (request.url().endsWith('/preview')) return route.fulfill({ json: { data: {
      modules: ['nodes'], revision: writes.length ? 'revision-2' : 'revision-1', stale: Boolean(writes.length), unchanged: 0, issues: [],
      changes: [{ name: writes.length ? 'Changed' : 'Legacy', section: 'Nodes', action: 'delete', before: '{"tag":"example"}' }],
    } } });
    writes.push(request);
    if (writes.length === 1) return route.fulfill({ status: 409, json: { error: { code: 'REVISION_CONFLICT' } } });
    return route.fulfill({ json: { data: { revision: 'revision-3' } } });
  });
  await page.goto('/#/backup');
  await expect(page.getByRole('status').getByText('未连接', { exact: true })).toBeVisible();
  await expect(page.locator('main time')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '撤销上次修改' })).toHaveCount(0);
  await page.getByRole('button', { name: '导出备份' }).click();
  const modal = page.getByRole('dialog');
  for (const label of ['配置', '模板', '节点']) {
    const box = modal.getByRole('checkbox', { name: label });
    await expect(box).toBeChecked();
    await box.uncheck();
  }
  await expect(modal.getByRole('button', { name: '导出', exact: true })).toBeDisabled();
  await expect(modal.getByText(/节点凭据/)).toHaveCount(0);
  await modal.getByRole('checkbox', { name: '节点' }).press('Space');
  await expect(modal.getByText(/节点凭据/)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('button', { name: '导出', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/^sing-sub_nodes_\d{8}_\d{6}\.json$/);
  const select = (data: string) => page.locator('input[type=file]').setInputFiles({
    name: 'renamed.json', mimeType: 'application/json', buffer: Buffer.from(data),
  });
  await expect(page.getByRole('button', { name: '选择备份' })).toBeEnabled();
  await select('invalid');
  await expect(page.getByText(/JSON 无效/).first()).toBeVisible();
  const local = page.getByRole('region', { name: '本地备份' });
  const transfer = await page.evaluateHandle(data => {
    const files = new DataTransfer();
    files.items.add(new File([data], 'backup.json', { type: 'application/json' }));
    return files;
  }, text);
  await page.getByRole('region', { name: 'WebDAV' }).dispatchEvent('drop', { dataTransfer: transfer });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await local.dispatchEvent('dragover', { dataTransfer: transfer });
  await expect(local).toHaveCSS('border-top-style', 'dashed');
  await local.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(local).toHaveCSS('border-top-style', 'solid');
  await transfer.dispose();
  const previewDialog = page.getByRole('dialog', { name: '变更预览' });
  await expect(previewDialog.getByText('恢复范围：节点')).toBeVisible();
  await expect(previewDialog.getByText('Legacy')).toBeVisible();
  await expect(previewDialog.getByText(/example/)).toBeVisible();
  await previewDialog.getByRole('button', { name: '确认恢复' }).click();
  expect(writes).toHaveLength(0);
  const confirmDialog = previewDialog.filter({ hasText: /将删除/ });
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(confirmDialog.getByText('恢复范围：节点').filter({ visible: true })).toBeVisible();
  await confirmDialog.getByRole('button', { name: '确认恢复' }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].postDataJSON()).toEqual({ text, expectedRevision: 'revision-1', confirm: true });
  await expect(previewDialog.getByText('Changed')).toBeVisible();
  expect(writes).toHaveLength(1);
  await previewDialog.getByRole('button', { name: '确认恢复', exact: true }).click();
  await confirmDialog.getByRole('button', { name: '确认恢复' }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].postDataJSON().expectedRevision).toBe('revision-2');
});

test('React prevents unchanged submissions and retains the synced status', async ({ page }) => {
  const state = await mockReactApi(page);
  state.profiles = [{ name: 'home', note: '', templateUrl: '', nodesPaths: [], rules: [], inboundRules: [], order: 0 }];
  await page.route('**/api/backup/webdav', route => route.fulfill({ json: { data: {
    version: 'v1', revision: 'revision-1', state: 'current',
    directory: 'https://fixture.example/backup/sing-sub/', syncedAt: '2026-12-20T10:00:00.000Z',
  } } }));
  await openApplication(page);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(state.stateRequests).toHaveLength(0);
  await page.goto('/#/backup');
  await expect(page.getByText('上次同步后本地未变', { exact: true })).toBeVisible();
});

test('React backup reports sync time and previews undo again after a conflict', async ({ page }, testInfo) => {
  await mockReactApi(page);
  const time = new Date(Date.now() - 305_000).toISOString();
  const edits = [10, 7].map(minutes => new Date(Date.now() - minutes * 60_000).toISOString());
  let offline = true, writes = 0;
  await page.route('**/api/backup/webdav', route => {
    if (offline) return route.abort('internetdisconnected');
    return route.fulfill({ json: { data: {
      version: 'v1', revision: 'r' + writes, directory: 'https://fixture.example/backup/sing-sub/',
      syncedAt: time, state: writes > 1 ? 'current' : 'pending', undoAt: edits[0],
    } } });
  });
  await page.route('**/api/backup/undo', route => {
    const payload = route.request().postDataJSON();
    if (payload.confirm) {
      expect(payload).toEqual({ expectedRevision: 'r' + writes, confirm: true });
      if (++writes === 1) return route.fulfill({ status: 409, json: { error: { code: 'REVISION_CONFLICT' } } });
      return route.fulfill({ json: { data: { revision: 'r2' } } });
    }
    expect(payload).toEqual({});
    return route.fulfill({ json: { data: { revision: 'r' + writes, undoAt: edits[writes], modules: ['configs', 'nodes', 'templates'],
      issues: [], unchanged: 0, stale: false, changes: [
        { section: 'Subscriptions', name: 'sub-' + writes, action: 'delete', before: '••••' },
      ] } } });
  });
  await page.goto('/#/backup');
  await expect(page.getByText('暂时无法同步，请重试。').first()).toBeVisible();
  offline = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByText('等待同步', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '立即同步' })).toHaveAttribute('data-variant', 'filled');
  const times = page.locator('main time');
  await expect(times).toHaveCount(1);
  await expect(times).toHaveText('5分钟前');
  await expect(times).toHaveAccessibleDescription(/最近同步.*(GMT|UTC)/);
  if (testInfo.project.name === 'mobile-chromium') await times.tap();
  else await page.getByRole('button', { name: 'WebDAV 设置' }).press('Shift+Tab');
  await expect(page.getByRole('tooltip')).toContainText(/最近同步.*(GMT|UTC)/);
  await page.getByRole('button', { name: '撤销上次修改' }).press('Enter');
  const previewDialog = page.getByRole('dialog', { name: '变更预览' });
  await expect(previewDialog.getByText('当前 → 回滚后')).toBeVisible();
  const submit = previewDialog.getByRole('button', { name: '确认回滚', exact: true });
  const dialog = previewDialog.filter({ hasText: /回滚将删除/ });
  await submit.click();
  await expect(dialog.getByText(/清理凭据/)).toBeVisible();
  await dialog.getByRole('button', { name: '返回' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toBe(0);
  for (const index of [0, 1]) {
    await expect(previewDialog.getByText('sub-' + index)).toBeVisible();
    const editTime = previewDialog.locator('time');
    await expect(editTime).toHaveAttribute('datetime', edits[index]);
    await expect(editTime).toContainText('上次修改');
    await submit.click();
    await dialog.getByRole('button', { name: '确认回滚' }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(page.getByText('上次同步后本地未变', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(page.getByText('No local changes', { exact: true })).toBeVisible();
  await expect(times).toHaveCount(1);
  await expect(times).toHaveText('5 minutes ago');
  const local = page.getByRole('region', { name: 'Local backup' });
  const dav = page.getByRole('region', { name: 'WebDAV' });
  await expect(dav.getByRole('button', { name: 'Sync now' })).toHaveAttribute('data-variant', 'light');
  await expect(local.getByRole('button', { name: 'Export backup' })).toHaveAttribute('data-variant', 'light');
  for (const width of [320, 390, 412, 768, 992, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => {
      const left = (await local.boundingBox())!;
      const right = (await dav.boundingBox())!;
      return width >= 992 ? left.y === right.y && right.x > left.x : right.y >= left.y + left.height;
    }).toBe(true);
    const clipped = await dav.getByText('No local changes').evaluate(label => label.scrollWidth - label.clientWidth);
    expect(clipped, `WebDAV badge at ${width}px`).toBe(0);
    if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`backup-${width}.png`), fullPage: true, scale: 'css' });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('React backup shows only nearby changes without loading the editor', async ({ page }) => {
  await mockReactApi(page);
  const text = JSON.stringify({ version: 3, sourceRevision: 'r1', modules: ['templates'], templates: [{ type: 'local', name: 'Base', content: {} }] });
  const lines = Array.from({ length: 17 }, (_, index) => 'row-' + index);
  await page.route('**/api/backup/preview', route => route.fulfill({ json: { data: {
    revision: 'r1', modules: ['templates'], stale: false, unchanged: 0, issues: [],
    changes: [{ section: 'Templates', name: 'Base', action: 'modify',
      before: lines.join('\n'), after: lines.join('\n').replace('row-8', 'edited') }],
  } } }));
  await page.goto('/#/backup');
  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Backup', exact: true })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({
    name: 'sing-sub.json', mimeType: 'application/json', buffer: Buffer.from(text),
  });
  await expect(page.getByRole('dialog').getByText('Base')).toBeVisible();
  await expect(page.locator('main time')).toHaveCount(0);
  const diff = page.locator('pre');
  await expect(diff).toContainText('5 lines omitted');
  await expect(diff).toContainText('- row-8');
  await expect(diff).toContainText('+ edited');
  await expect(diff).not.toContainText(/row-4|row-12/);
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  expect(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => /CodeEditor-.*\.js/.test(entry.name)))).toBe(false);
});

test('React filter modes respond to clicks and keyboard before and after entering keywords', async ({ page }) => {
  const state = await mockReactApi(page);
  const templatePath = 'sing-sub/templates/filters.json';
  state.templates = [{ path: templatePath, note: '' }];
  state.contents[templatePath] = JSON.stringify({ outbounds: [{ type: 'selector', tag: 'proxy', outbounds: [] }] });
  await openApplication(page);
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

test('React shared card sorting saves workspace metadata, cancels, guards navigation, and stays reachable', async ({ page }) => {
  const state = await mockReactApi(page);
  state.assets = Array.from({ length: 8 }, (_, i) => ({ path: `sing-sub/nodes/node-${i}.json`, note: i ? '备注' : '首张卡片' }));
  await openApplication(page);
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
  // dnd-kit attaches the key listener after activation and measures targets on the next frame.
  await expect(page.getByRole('status')).toHaveText('已移至第 1 位，共 8 项。');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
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
  await expect(resourceTabs.getByRole('tab', { name: '节点' })).toHaveAttribute('aria-selected', 'true');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(saveOrder).toBeEnabled();
  await resourceTabs.getByRole('tab', { name: '模板' }).click();
  await confirm.getByRole('button', { name: '放弃', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '模板' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('article')).toHaveCount(8);
  expect(await page.getByRole('article').evaluateAll(items => items.map(item => item.getAttribute('aria-label')))).toEqual(names);
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test('React sorts and persists a list of 500 resource cards', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium');
  test.setTimeout(60_000);
  const state = await mockReactApi(page);
  state.assets = Array.from({ length: 500 }, (_, index) => ({
    path: `sing-sub/nodes/node-${index}.json`, note: '', updatedAt: new Date().toISOString(),
  }));
  await page.goto('/#/resources/nodes');
  await expect(page.getByRole('article')).toHaveCount(500, { timeout: 25_000 });
  const start = performance.now();
  await page.getByRole('button', { name: '排序', exact: true }).click();
  const first = page.getByRole('article', { name: 'node-0', exact: true });
  await first.getByRole('button', { name: /下移/ }).click();
  await page.getByRole('button', { name: '保存顺序', exact: true }).click();
  await expect.poll(() => state.metadataRequests.length).toBe(1);
  const { paths } = state.metadataRequests[0].postDataJSON();
  expect(paths.slice(0, 3)).toEqual(['sing-sub/nodes/node-1.json', 'sing-sub/nodes/node-0.json', 'sing-sub/nodes/node-2.json']);
  expect(paths).toHaveLength(500);
  testInfo.annotations.push({ type: 'sort-duration', description: `${Math.round(performance.now() - start)} ms` });
});

test('React navigation collapses on desktop and uses a bounded mobile Drawer', async ({ page, hasTouch }) => {
  await mockReactApi(page); await openApplication(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const collapse = page.getByRole('button', { name: '折叠导航', exact: true });
  await expect(collapse).toHaveCSS('width', hasTouch ? '44px' : '36px');
  await collapse.click();
  const link = page.getByRole('link', { name: '配置', exact: true });
  await expect.poll(async () => {
    const box = await link.boundingBox();
    return box && Math.abs(box.x + box.width / 2 - 32);
  }).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: '展开导航', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '展开导航', exact: true })).toBeVisible();
  await page.goto('/#/settings/about');
  await expect(page.getByRole('link', { name: '设置', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: '资源', exact: true }).click();
  await page.getByRole('tab', { name: '模板', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '模板' })).toBeVisible();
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
  await openApplication(page); await page.goto('/#/resources/nodes');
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
  state.profiles = ['alpha', 'beta', 'gamma'].map((name, order) => ({ name, order, note: '备注', templateUrl: '', nodesPaths: [], rules: [], inboundRules: [] }));
  await openApplication(page);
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

test('React ignores an obsolete template selection', async ({ page }) => {
  const state = await mockReactApi(page);
  state.templates = ['slow', 'latest'].map(name => ({ path: 'sing-sub/templates/' + name + '.json', note: '' }));
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/assets/selection', async route => {
    const slow = route.request().postDataJSON().template === state.templates[0].path;
    if (slow) {
      started.resolve();
      await release.promise;
    }
    await route.fulfill({ json: { data: { revision: 'revision-1', nodes: [],
      template: { outbounds: [{ type: 'urltest', tag: slow ? 'old-group' : 'new-group' }] } } } });
  });
  await openApplication(page);
  await page.getByRole('button', { name: '新建配置', exact: true }).first().click();
  const select = page.getByRole('combobox', { name: '模板', exact: true });
  await select.click();
  await page.getByRole('option', { name: 'slow', exact: true }).click();
  await started.promise;
  await select.click();
  await page.getByRole('option', { name: 'latest', exact: true }).click();
  await expect(page.getByRole('article', { name: 'new-group' })).toBeVisible();
  release.resolve();
  await expect(page.getByRole('article', { name: 'old-group' })).toHaveCount(0);
});

test('React profile save waits for the selected template and preserves rules', async ({ page }) => {
  const state = await mockReactApi(page);
  const template = 'sing-sub/templates/groups.json';
  const rules = [{ group: 'proxy', filters: [{ action: 'include', keyword: 'edge' }, { action: 'exclude', keyword: 'broken' }] }];
  state.templates = [{ path: template, note: '' }];
  state.contents[template] = JSON.stringify({ outbounds: [{ type: 'urltest', tag: 'proxy' }] });
  state.profiles = [{ name: 'alpha', order: 0, note: '', templateUrl: template, nodesPaths: [], rules, inboundRules: [] }];
  const releaseTemplate = Promise.withResolvers<void>();
  await page.route('**/api/assets/selection', async route => {
    await releaseTemplate.promise;
    await route.fallback();
  });
  await openApplication(page);
  await page.getByRole('article', { name: 'alpha' }).getByRole('button', { name: '编辑' }).click();
  const save = page.getByRole('dialog').getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeDisabled();
  expect(state.stateRequests).toHaveLength(0);
  await page.getByRole('textbox', { name: '备注', exact: true }).fill('keep rules');
  await expect(save).toBeDisabled();
  releaseTemplate.resolve();
  await expect(save).toBeEnabled();
  await expect(page.getByRole('article', { name: 'proxy' })).toBeVisible();
  await save.click();
  await expect.poll(() => state.stateRequests.length).toBe(1);
  expect(state.stateRequests[0].postDataJSON().state.profiles[0].rules).toEqual(rules);
});

test('React profile conflict reapplies order without replacing other administrators’ changes', async ({ page }) => {
  const state = await mockReactApi(page);
  const profile = (name: string, order: number, note = '') => ({ name, order, note, templateUrl: '', nodesPaths: [], rules: [], inboundRules: [] });
  state.profiles = [profile('alpha', 0), profile('beta', 1)];
  await openApplication(page);
  await page.getByRole('button', { name: '排序', exact: true }).click();
  await page.getByRole('button', { name: '下移 alpha', exact: true }).click();
  state.profiles = [profile('alpha', 0, 'updated in another session'), profile('charlie', 1), profile('beta', 2)];
  state.revision = 2;
  await page.route('**/api/state', async route => {
    const request = route.request();
    if (request.method() === 'PUT' && request.postDataJSON().expectedRevision === 'revision-1') {
      return route.fulfill({ status: 409, json: { error: { code: 'REVISION_CONFLICT' } } });
    }
    await route.fallback();
  });
  await page.getByRole('button', { name: '保存顺序', exact: true }).click();
  const conflict = page.getByRole('dialog', { name: '内容已被修改' });
  await conflict.getByRole('button', { name: '覆盖', exact: true }).click();
  await expect.poll(() => state.stateRequests.length).toBe(1);
  expect(state.stateRequests[0].postDataJSON().state.profiles).toEqual([
    profile('beta', 0), profile('charlie', 1), profile('alpha', 2, 'updated in another session'),
  ]);
});

test('React resource ignores a late missing file after the editor was closed and replaced', async ({ page }) => {
  const state = await mockReactApi(page);
  const path = 'sing-sub/nodes/edge.json';
  state.assets = [{ path, note: '' }];
  const requested = Promise.withResolvers<void>();
  const releaseResponse = Promise.withResolvers<void>();
  await page.route('**/api/file?*', async route => {
    requested.resolve();
    await releaseResponse.promise;
    await route.fulfill({ status: 404, json: { error: { code: 'ASSET_NOT_FOUND' } } });
  });
  await page.goto('/#/resources/nodes');
  await page.getByRole('article', { name: 'edge' }).getByRole('button', { name: '编辑' }).click();
  await requested.promise;
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '新建', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const response = page.waitForResponse(result => result.url().includes('/api/file?') && result.status() === 404);
  releaseResponse.resolve();
  await (await response).finished();
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('new-node');
  await expect(dialog).toBeVisible();
});

test('React resource tabs share card text and footer alignment with profiles', async ({ page, hasTouch }) => {
  const state = await mockReactApi(page);
  const name = 'a-long-name-for-the-same-entity-card';
  const note = '一段足够长的备注，用来确认资源卡片和配置卡片使用相同的换行与高度。'.repeat(3);
  state.assets = [{ path: `sing-sub/nodes/${name}.json`, note, updatedAt: '2020-01-01T00:00:00.000Z' }];
  state.templates = [
    { path: `sing-sub/templates/${name}.json`, note },
    { path: 'sing-sub/templates/another-template.json', note: '' },
  ];
  state.profiles = [{ name, order: 0, note, templateUrl: '', nodesPaths: [], rules: [], inboundRules: [] }];
  const card = page.getByRole('article', { name, exact: true });
  const readLayout = async (footer: string) => {
    await expect(card).toBeVisible();
    return card.evaluate((root, { name, note, footer }) => {
      const bounds = root.getBoundingClientRect();
      const text = (value: string) => [...root.querySelectorAll('p')].find(item => item.textContent === value)!;
      const title = text(name).getBoundingClientRect();
      const summary = text(note).getBoundingClientRect();
      const end = root.querySelector(footer)!.getBoundingClientRect();
      return {
        textStart: Math.round(title.left - bounds.left),
        titleTop: Math.round(title.top - bounds.top),
        noteStart: Math.round(summary.left - bounds.left),
        noteTop: Math.round(summary.top - bounds.top),
        noteHeight: Math.round(summary.height),
        footerMiddle: Math.round(end.top + end.height / 2 - bounds.top),
        cardHeight: Math.round(bounds.height),
      };
    }, { name, note, footer });
  };
  await openApplication(page);
  const { footerMiddle, ...profile } = await readLayout('button[data-variant="light"]');
  const expectSharedLayout = async (footer: string) => {
    const { footerMiddle: middle, ...layout } = await readLayout(footer);
    expect(layout).toEqual(profile);
    expect(Math.abs(middle - footerMiddle)).toBeLessThanOrEqual(1);
  };
  await page.goto('/#/resources/nodes');
  await expect(page.getByRole('tab', { name: '节点', exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: /调整.*顺序/ })).toHaveCount(0);
  await expectSharedLayout('time');
  await expect(card.getByText('本地', { exact: true })).toBeVisible();
  const nodeIcon = await card.locator('svg.lucide-hard-drive').boundingBox();
  const nodeCard = await card.boundingBox();
  await page.getByRole('tab', { name: '模板', exact: true }).click();
  await expect(card.getByText('时间未记录', { exact: true })).toBeVisible();
  await expect(card.getByText('本地', { exact: true })).toBeVisible();
  await expectSharedLayout('p:last-child');
  expect(profile.textStart).toBe(hasTouch ? 49 : 37);
  const templateIcon = await card.locator('svg.lucide-hard-drive').boundingBox();
  const templateCard = await card.boundingBox();
  expect(nodeIcon!.x - nodeCard!.x).toBeCloseTo(templateIcon!.x - templateCard!.x);
});

test('React shows template order and clears only the selected group', async ({ page }) => {
  const state = await mockReactApi(page);
  const template = 'sing-sub/templates/groups.json';
  state.templates = [{ path: template, note: '' }];
  state.contents[template] = JSON.stringify({ outbounds: ['two', 'one'].map(tag => ({ type: 'selector', tag })) });
  const rules = [{ group: 'one', filters: [{ action: 'include', keyword: 'HK' }] }, { group: 'two', filters: [{ action: 'exclude', keyword: 'JP' }] }];
  state.profiles = [{ name: 'filter-order', templateUrl: template, nodesPaths: [], rules, inboundRules: [] }];
  await openApplication(page);
  await page.getByRole('article').getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByRole('article').nth(1)).toHaveAccessibleName('two');
  await expect(editor.getByRole('article').nth(2)).toHaveAccessibleName('one');
  await expect(editor.getByRole('button', { name: '排序' })).toHaveCount(0);
  const group = editor.getByRole('article', { name: 'one', exact: true });
  await group.getByRole('button', { name: '清空' }).click();
  await expect(group.getByRole('textbox', { name: '关键词' })).toHaveValue('');
  await editor.getByText('预览', { exact: true }).click();
  await expect.poll(() => state.previewRequests.length).toBeGreaterThan(0);
  expect(state.previewRequests.at(-1)!.postDataJSON().rules).toEqual([rules[1]]);
  expect(state.metadataRequests).toHaveLength(0);
  expect(state.stateRequests).toHaveLength(0);
});


test('React resource orders stay independent and reconcile rename, creation, deletion, and responsive cards', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const state = await mockReactApi(page);
  const note = '这是一段用于验证两行截断的较长备注。'.repeat(15);
  for (const [key, directory] of [['assets', 'nodes'], ['templates', 'templates']] as const) {
    state[key] = ['first', 'second'].map(name => ({ path: `sing-sub/${directory}/${name}.json`, note, updatedAt: '2026-10-14T12:00:00Z' }));
    for (const file of state[key]) state.contents[file.path] = JSON.stringify({ note, inbounds: [], outbounds: [] });
  }
  await openApplication(page);
  for (const directory of ['nodes', 'templates']) {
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
  await page.getByRole('article', { name: 'first', exact: true }).getByRole('button', { name: '删除文件', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(2);
  await page.reload(); await expect(page.getByRole('article').first()).toHaveAccessibleName('renamed');
  await expect(page.getByRole('article').last()).toHaveAccessibleName('new');
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const directory of ['nodes', 'templates']) {
      await page.goto(`/#/resources/${directory}`);
      await expect(page.getByRole('article')).toHaveCount(2);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await expect(async () => {
        const cards = await page.getByRole('article').evaluateAll(elements => elements.map(item => ({ width: item.getBoundingClientRect().width, height: item.getBoundingClientRect().height, overflow: item.scrollWidth - item.clientWidth })));
        expect(Math.abs(cards[0].width - cards[1].width)).toBeLessThanOrEqual(1);
        expect(cards.every(card => card.overflow <= 0 && card.height >= 44), JSON.stringify({ width, directory, cards })).toBe(true);
      }).toPass({ timeout: 5000 });
    }
    if (width === 390 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`cards-${width}-light.png`), fullPage: true });
  }
  await page.getByRole('button', { name: '切换颜色模式', exact: true }).click();
  await page.getByRole('button', { name: '切换语言', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Templates', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cards-desktop-dark-en.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Reorder', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('cards-mobile-dark-en-sorting.png'), fullPage: true });
});

test('React backup keeps recovery actions available for paused WebDAV connections', async ({ page }) => {
  await mockReactApi(page);
  await page.setViewportSize({ width: 320, height: 900 });
  let state = 'missing';
  await page.route('**/api/backup/webdav', route => route.fulfill({ json: { data: {
    version: 'v1', revision: 'r1', state, directory: 'https://fixture.example/' + 'a'.repeat(160) + '/sing-sub/',
  } } }));
  for (state of ['missing', 'auth', 'unsupported', 'uncertain']) {
    await page.goto('/#/backup');
    const dav = page.getByRole('region', { name: 'WebDAV' });
    await expect(dav.getByRole('status')).toContainText('同步已暂停');
    await expect(dav.getByRole('button', { name: 'WebDAV 设置' })).toBeEnabled();
    await expect(dav.getByRole('button', { name: '立即同步' })).toHaveCount(['missing', 'uncertain'].includes(state) ? 1 : 0);
    await expect(dav.getByRole('button', { name: '覆盖云端' })).toHaveCount(state === 'missing' ? 1 : 0);
    await expect(dav.getByRole('button', { name: '查看变更' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.goto('/#/profiles');
    await expect(dav).toHaveCount(0);
  }
});

test('React backup WebDAV connection, review, conflict, offline retry and disconnect', async ({ page, isMobile }) => {
  await mockReactApi(page);
  let state = 'off';
  let version = '';
  let offline = false;
  let pulls = 0;
  await page.route('**/api/backup/webdav', route => {
    if (offline) return route.abort('internetdisconnected');
    const request = route.request();
    const directory = 'https://fixture.example/backup/';
    if (request.method() === 'GET') return route.fulfill({ json: { data: {
      version, revision: 'r1', state, directory: state === 'off' ? undefined : directory + 'sing-sub/',
    } } });
    const body = request.postDataJSON();
    expect(body.version).toBe(version);
    if (body.action === 'connect') {
      expect(body.directory).toBe(directory);
      state = 'changed';
      version = 'v1';
    } else if (body.action === 'preview') {
      return route.fulfill({ json: { data: { preview: { revision: 'r1', modules: ['configs', 'nodes', 'templates'],
        changes: [], issues: [], unchanged: 1 } } } });
    } else if (body.action === 'pull') {
      expect(body.expectedRevision).toBe('r1');
      if (!pulls++) {
        version = 'v2';
        return route.fulfill({ status: 409, json: { error: { code: 'REVISION_CONFLICT' } } });
      }
      state = 'current';
    } else if (body.action === 'disconnect') state = 'off';
    return route.fulfill({ json: { data: {} } });
  });
  await page.goto('/#/backup');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  if (isMobile) await button('连接 WebDAV').tap();
  else await button('连接 WebDAV').press('Enter');
  const modal = page.getByRole('dialog');
  const urlInput = modal.getByLabel(/HTTPS/);
  await urlInput.click();
  await expect(urlInput).toBeFocused();
  await urlInput.fill('https://fixture.example/backup/');
  await expect(modal.getByText('https://fixture.example/backup/sing-sub/sing-sub.json')).toBeVisible();
  await modal.getByLabel(/用户名/).fill('tester');
  await modal.getByLabel(/密码/).fill('fixture');
  await expect(modal.getByText(/明文/)).toBeVisible();
  await button('测试并连接').click();
  await expect(button('覆盖云端')).toBeVisible();
  for (const width of [320, 390, 412, 768, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  }
  await button('覆盖云端').click();
  await expect(modal.getByText(/sing-sub.json/)).toBeVisible();
  await button('取消').click();
  for (let i = 0; i < 2; i++) {
    if (!i) await button('查看变更').click();
    else await modal.getByRole('button', { name: '重试' }).click();
    await button('确认拉取').click();
    await expect(button('确认拉取')).toHaveCount(0);
    await expect.poll(() => pulls).toBe(i + 1);
  }
  await expect(page.getByText('上次同步后本地未变')).toBeVisible();
  offline = true;
  await button('立即同步').click();
  await expect(button('重试')).toBeVisible();
  offline = false;
  await button('重试').click();
  await page.locator('main').getByRole('button', { name: 'WebDAV 设置', exact: true }).click();
  await expect(modal.getByLabel(/密码/)).toHaveValue('');
  await modal.getByLabel(/密码/).fill('fixture');
  await modal.getByLabel(/密码/).clear();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await button('WebDAV 设置').click();
  const disconnect = button('断开连接');
  const before = await disconnect.boundingBox();
  await disconnect.click();
  expect(await disconnect.boundingBox()).toEqual(before);
  await page.getByRole('dialog').filter({ hasText: '云端文件将保留' }).getByRole('button', { name: '断开连接' }).click();
  await expect(button('连接 WebDAV')).toBeVisible();
  await button('切换语言').click();
  await button('Connect WebDAV').click();
  await expect(modal.getByText(/plain text/)).toBeVisible();
});

test('React manages remote sing-box templates from creation through refresh error and detach', async ({ page }) => {
  const state = await mockReactApi(page);
  const templatePath = 'sing-sub/templates/remote-tpl.json';
  const templateUrl = 'https://fixture.example/template.json';
  const templateContent = JSON.stringify({
    log: { level: 'warn' },
    outbounds: [{ type: 'direct', tag: 'DR' }, { type: 'selector', tag: 'MR', outbounds: ['DR'] }],
  }, null, 2);
  let bound = false;
  await page.route('**/api/assets/remote**', async route => {
    const req = route.request();
    const url = req.url();
    if (url.endsWith('/preview')) {
      expect(req.postDataJSON()).toMatchObject({ kind: 'templates', url: templateUrl });
      return route.fulfill({ json: { data: { content: JSON.parse(templateContent) } } });
    }
    if (req.method() === 'PUT') {
      const body = req.postDataJSON();
      expect(body.path).toBe(templatePath);
      expect(body).not.toHaveProperty('tagPrefix');
      bound = true;
      state.templates = [{
        path: templatePath, note: body.note ?? '', updatedAt: new Date().toISOString(),
        remoteSubscription: {
          bindingId: '00000000-0000-4000-8000-000000000001',
          host: 'fixture.example', intervalHours: 24, lastStatus: 'error', lastErrorCode: 'REMOTE_INVALID',
        },
      }];
      state.contents[templatePath] = templateContent;
      state.revision = 'r2';
      return route.fulfill({ json: { data: { success: true, revision: 'r2', state: { profiles: state.profiles } } } });
    }
    if (req.method() === 'DELETE') {
      bound = false;
      state.templates = [{ path: templatePath, note: '', updatedAt: new Date().toISOString() }];
      state.revision = 'r3';
      return route.fulfill({ json: { data: { success: true, revision: 'r3', state: { profiles: state.profiles } } } });
    }
    return route.abort();
  });
  await page.route('**/api/file?*', async route => {
    if (!bound) return route.fallback();
    return route.fulfill({ json: { data: {
      remoteUrl: templateUrl,
      content: templateContent,
      sha: state.revision,
      metadata: {
        note: '',
        editor: {
          remoteSubscription: {
            bindingId: '00000000-0000-4000-8000-000000000001',
            host: 'fixture.example', intervalHours: 24, lastStatus: 'error', lastErrorCode: 'REMOTE_INVALID',
          },
        },
      },
    } } });
  });

  await openApplication(page);
  await page.goto('/#/resources/templates');
  await page.getByRole('button', { name: '新建', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('remote-tpl');
  await dialog.getByRole('combobox', { name: '模板来源' }).click();
  await page.getByRole('option', { name: '远程模板' }).click();
  await expect(dialog.getByRole('textbox', { name: '节点名前缀' })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: '模板链接' }).fill(templateUrl);
  await dialog.getByText('预览', { exact: true }).click();
  await expect(dialog.getByLabel('JSON 预览')).toContainText('"MR"');
  await dialog.getByText('编辑', { exact: true }).click();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();

  const card = page.getByRole('article', { name: 'remote-tpl', exact: true });
  await expect(card.getByText('远程', { exact: true })).toBeVisible();
  await expect(card.getByText('更新失败', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: '立即更新', exact: true })).toBeVisible();

  await card.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: '模板链接' })).toHaveValue(templateUrl);
  await dialog.getByRole('combobox', { name: '模板来源' }).click();
  await page.getByRole('option', { name: '本地模板' }).click();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(card.getByText('本地', { exact: true })).toBeVisible();
});
