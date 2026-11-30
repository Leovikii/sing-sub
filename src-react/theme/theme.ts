import { createTheme, localStorageColorSchemeManager, virtualColor, type CSSVariablesResolver } from '@mantine/core';

export const colorSchemeManager = localStorageColorSchemeManager({
  key: 'sing-sub.appearance',
});

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 6, dark: 4 },
  autoContrast: true,
  colors: {
    brand: virtualColor({ name: 'brand', light: 'pink', dark: 'mochaPink' }),
    mochaPink: ['#fdf2fa', '#fbe6f6', '#f9daef', '#f7ceeb', '#f5c2e7', '#eeaddb', '#dc92c7', '#bc72aa', '#9b548c', '#793a6c'],
    dark: ['#cdd6f4', '#bac2de', '#a6adc8', '#9399b2', '#585b70', '#45475a', '#313244', '#1e1e2e', '#181825', '#11111b'],
  },
  defaultRadius: 'md',
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  headings: {
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  cursorType: 'pointer',
  respectReducedMotion: true,
});

export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {},
  dark: {
    '--app-shell-background': 'var(--mantine-color-dark-8)',
    '--mantine-color-brand-light': 'color-mix(in srgb, var(--mantine-color-brand-4) 15%, transparent)',
    '--mantine-color-brand-light-hover': 'color-mix(in srgb, var(--mantine-color-brand-4) 22%, transparent)',
    '--mantine-color-brand-light-color': 'var(--mantine-color-brand-4)',
    '--mantine-color-bright': 'var(--mantine-color-dark-0)',
    '--mantine-color-default-color': 'var(--mantine-color-dark-0)',
    '--mantine-color-error': '#f38ba8',
    '--mantine-color-success': '#a6e3a1',
  },
});
