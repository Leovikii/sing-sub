import {
  createTheme,
  localStorageColorSchemeManager,
  Menu,
  Modal,
  SegmentedControl,
  Tooltip,
  virtualColor,
  type CSSVariablesResolver,
} from '@mantine/core';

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
  components: {
    Modal: Modal.extend({
      defaultProps: {
        centered: true,
        transitionProps: { transition: 'fade', duration: 120 },
        closeButtonProps: { size: 44 },
      },
    }),
    Menu: Menu.extend({
      defaultProps: {
        transitionProps: { transition: 'pop', duration: 120 },
      },
    }),
    Tooltip: Tooltip.extend({
      defaultProps: {
        transitionProps: { transition: 'fade', duration: 100 },
      },
    }),
    SegmentedControl: SegmentedControl.extend({
      defaultProps: {
        transitionDuration: 120,
      },
    }),
  },
});

export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    '--entity-card-bg': 'var(--mantine-color-body)',
    '--entity-card-hover-border': 'color-mix(in srgb, var(--mantine-primary-color-filled) 45%, var(--mantine-color-default-border))',
    '--entity-card-hover-shadow': '0 4px 14px color-mix(in srgb, var(--mantine-color-black) 6%, transparent)',
  },
  dark: {
    '--app-shell-background': 'var(--mantine-color-dark-8)',
    '--entity-card-bg': 'color-mix(in srgb, var(--mantine-color-dark-6) 38%, var(--mantine-color-body))',
    '--entity-card-hover-border': 'color-mix(in srgb, var(--mantine-primary-color-filled) 55%, var(--mantine-color-default-border))',
    '--entity-card-hover-shadow': '0 6px 18px color-mix(in srgb, var(--mantine-color-black) 28%, transparent)',
    '--mantine-color-brand-light': 'color-mix(in srgb, var(--mantine-color-brand-4) 15%, transparent)',
    '--mantine-color-brand-light-hover': 'color-mix(in srgb, var(--mantine-color-brand-4) 22%, transparent)',
    '--mantine-color-brand-light-color': 'var(--mantine-color-brand-4)',
    '--mantine-color-bright': 'var(--mantine-color-dark-0)',
    '--mantine-color-default-color': 'var(--mantine-color-dark-0)',
    '--mantine-color-error': '#f38ba8',
    '--mantine-color-success': '#a6e3a1',
  },
});
