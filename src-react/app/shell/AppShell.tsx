import {
  ActionIcon,
  AppShell as MantineAppShell,
  Box,
  Burger,
  Divider,
  Drawer,
  Button,
  Group,
  Image,
  NavLink,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
  Transition,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { useDisclosure, useMounted, useLocalStorage, useMediaQuery } from '@mantine/hooks';
import {
  Boxes,
  Languages,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  LogOut,
  UserRound,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { modals } from '@mantine/modals';
import { NavLink as RouterNavLink, useLocation, useNavigate, useOutlet } from 'react-router-dom';
import type { ReactNode } from 'react';
import { clearApplicationSession } from '../session';
import { useSessionStore } from '../../stores/session';

const navigation = [
  { to: '/profiles', label: 'nav.profiles', icon: UserRound },
  { to: '/resources', label: 'nav.resources', icon: Boxes },
  { to: '/sync', label: 'nav.sync', icon: RefreshCw },
  { to: '/settings', label: 'nav.settings', icon: Settings },
] as const;

function RouteTransition({ children }: { children: ReactNode }) {
  const mounted = useMounted();

  return (
    <Transition mounted={mounted} transition="fade" duration={120} timingFunction="ease-out">
      {(styles) => <Box data-testid="route-transition" style={styles}>{children}</Box>}
    </Transition>
  );
}

function Navigation({ compact = false, onNavigate }: { compact?: boolean; onNavigate: () => void }) {
  const { t } = useTranslation();
  const location = useLocation();
  return <Stack gap={4}>
    {navigation.map(({ to, label, icon: Icon }) => compact ? (
      <Tooltip key={to} label={t(label)} position="right" events={{ hover: true, focus: true, touch: true }}>
        <ActionIcon component={RouterNavLink} to={to} onClick={onNavigate} aria-label={t(label)} size={44}
          variant={location.pathname === to || location.pathname.startsWith(`${to}/`) ? 'light' : 'subtle'}>
          <Icon size={18} />
        </ActionIcon>
      </Tooltip>
    ) : <NavLink key={to} component={RouterNavLink} to={to} label={t(label)} leftSection={<Icon size={18} />}
      mih={44} onClick={onNavigate}
      styles={{ root: { borderRadius: 'var(--mantine-radius-md)' }, body: { minHeight: 24 } }} />)}
  </Stack>;
}

export function AppShell() {
  const [opened, { toggle, close }] = useDisclosure();
  const [compact, setCompact] = useLocalStorage({ key: 'sing-sub.navigation-collapsed', defaultValue: false, getInitialValueInEffect: false });
  const mobile = useMediaQuery('(max-width: 47.99em)');
  const location = useLocation();
  const outlet = useOutlet();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const { setColorScheme } = useMantineColorScheme();
  const computedColorScheme = useComputedColorScheme('light');
  const dark = computedColorScheme === 'dark';
  const logout = useSessionStore((state) => state.logout);

  const toggleLanguage = () => {
    void i18n.changeLanguage(i18n.language === 'zh-CN' ? 'en-US' : 'zh-CN');
  };

  const confirmLogout = () => { close(); modals.openConfirmModal({
    title: t('workspace.logoutTitle'),
    children: <Text size="sm">{t('workspace.logoutMessage')}</Text>,
    labels: { confirm: t('nav.logout'), cancel: t('common.cancel') },
    confirmProps: { color: 'red' },
    centered: true,
    onConfirm: async () => {
      await logout();
      clearApplicationSession();
      navigate('/connect', { replace: true });
    },
  }); };

  return (
    <MantineAppShell
      transitionDuration={120}
      header={{ height: 64 }}
      navbar={{ width: compact ? 64 : 216, breakpoint: 'sm', collapsed: { mobile: true } }}
      padding="md"
    >
      <MantineAppShell.Header bg="var(--app-shell-background, var(--mantine-color-body))">
        <Group h="100%" px="sm" gap="xs" justify="space-between">
          <Group gap="xs">
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="sm"
              size="sm" w={44} h={44}
              aria-label={t(opened ? 'nav.closeMenu' : 'nav.openMenu')}
            />
            <Tooltip label={t(compact ? 'nav.expand' : 'nav.collapse')}>
              <ActionIcon size={44} variant="subtle" visibleFrom="sm" aria-expanded={!compact}
                aria-label={t(compact ? 'nav.expand' : 'nav.collapse')} onClick={() => setCompact(value => !value)}>
                {compact ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
              </ActionIcon>
            </Tooltip>
            <Image src="/favicon.svg" alt="" w={36} h={36} fit="contain" data-testid="app-brand-icon" />
            <Text fw={700} visibleFrom="xs">{t('common.appName')}</Text>
          </Group>
          <Group gap={0}>
            <Tooltip label={t('common.switchLanguage')}>
              <ActionIcon
                variant="subtle"
                size={44}
                aria-label={t('common.switchLanguage')}
                onClick={toggleLanguage}
              >
                <Languages size={19} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t('common.switchTheme')}>
              <ActionIcon
                variant="subtle"
                size={44}
                aria-label={t('common.switchTheme')}
                onClick={() => setColorScheme(dark ? 'light' : 'dark')}
              >
                {dark ? <Sun size={19} /> : <Moon size={19} />}
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t('nav.logout')}>
              <ActionIcon variant="subtle" color="red" size={44} aria-label={t('nav.logout')} onClick={confirmLogout}>
                <LogOut size={19} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>
      </MantineAppShell.Header>

      <MantineAppShell.Navbar p={10} aria-label={t('nav.main')} visibleFrom="sm"
        bg="var(--app-shell-background, var(--mantine-color-body))">
        <MantineAppShell.Section grow component={ScrollArea}>
          <Navigation compact={compact} onNavigate={close} />
        </MantineAppShell.Section>
        {!compact && <><Divider my="sm" /><MantineAppShell.Section>
          <Text c="dimmed" size="xs" px="sm">v{__APP_VERSION__}</Text>
        </MantineAppShell.Section></>}
      </MantineAppShell.Navbar>
      <Drawer opened={opened && Boolean(mobile)} onClose={close} title={t('nav.main')}
        size="min(280px, calc(100vw - 48px))" padding="sm"
        closeButtonProps={{ 'aria-label': t('nav.closeMenu'), size: 44 }}
        transitionProps={{ duration: 120 }}>
        <Box component="nav" aria-label={t('nav.main')}><Navigation onNavigate={close} /></Box>
        <Divider my="sm" />
        <Button variant="subtle" color="red" h={44} fullWidth leftSection={<LogOut size={18} />} onClick={confirmLogout}>{t('nav.logout')}</Button>
      </Drawer>

      <MantineAppShell.Main>
        <RouteTransition key={location.pathname.split('/')[1]}>{outlet}</RouteTransition>
      </MantineAppShell.Main>
    </MantineAppShell>
  );
}
