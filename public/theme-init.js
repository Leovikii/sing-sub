(() => {
  const root = globalThis.document.documentElement;
  const mochaBase = '#1e1e2e';
  // Use the Mocha body color even before Mantine generates its theme variables.
  root.style.setProperty('--mantine-color-dark-7', mochaBase);
  let dark = globalThis.matchMedia('(prefers-color-scheme: dark)').matches;
  try {
    const appearance = globalThis.localStorage.getItem('sing-sub.appearance');
    if (appearance === 'dark') dark = true;
    if (appearance === 'light') dark = false;
  } catch {
    dark = globalThis.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  root.dataset.mantineColorScheme = dark ? 'dark' : 'light';
  const themeColor = globalThis.document.querySelector('#theme-color');
  const syncBrowserTheme = () => {
    const scheme = root.dataset.mantineColorScheme;
    const background = scheme === 'dark' ? mochaBase : '#f7f7f8';
    root.style.colorScheme = scheme;
    root.style.backgroundColor = background;
    themeColor?.setAttribute('content', background);
  };
  syncBrowserTheme();
  new globalThis.MutationObserver(syncBrowserTheme).observe(root, { attributeFilter: ['data-mantine-color-scheme'] });
})();
