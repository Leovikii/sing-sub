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
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { useDisclosure, useLocalStorage, useMediaQuery } from '@mantine/hooks';
import {
  Boxes,
  Languages,
  Moon,
  FileArchive,
  Settings,
  Sun,
  LogOut,
  UserRound,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { modals } from '@mantine/modals';
import { NavLink as RouterNavLink, useLocation, useOutlet } from 'react-router';
import { useEffect, useRef, type ReactNode } from 'react';
import { clearApplicationSession } from '../session';
import classes from './AppShell.module.css';

const navigation = [
  { to: '/profiles', label: 'nav.profiles', icon: UserRound },
  { to: '/resources', label: 'nav.resources', icon: Boxes },
  { to: '/backup', label: 'nav.backup', icon: FileArchive },
  { to: '/settings', label: 'nav.settings', icon: Settings },
] as const;

function RouteTransition({ children }: { children: ReactNode }) {
  return <Box data-testid="route-transition" className={classes.route}>{children}</Box>;
}

function Navigation({ compact = false, onNavigate }: { compact?: boolean; onNavigate: () => void }) {
  const { t } = useTranslation();
  const location = useLocation();
  return <Stack gap={4} align={compact ? 'center' : undefined}>
    {navigation.map(({ to, label, icon: Icon }) => compact ? (
      <Tooltip key={to} label={t(label)} position="right" events={{ hover: true, focus: true, touch: true }}>
        <ActionIcon size="var(--nav)" component={RouterNavLink} to={to} onClick={onNavigate} aria-label={t(label)}
          variant={location.pathname === to || location.pathname.startsWith(`${to}/`) ? 'light' : 'subtle'}>
          <Icon size={20} strokeWidth={1.75} />
        </ActionIcon>
      </Tooltip>
    ) : <NavLink key={to} component={RouterNavLink} to={to} label={t(label)} leftSection={<Icon size={20} strokeWidth={1.75} />}
      fw={500} mih="var(--nav)" py={0} onClick={onNavigate}
      styles={{ root: { borderRadius: 'var(--mantine-radius-md)' }, body: { minHeight: 24 } }} />)}
  </Stack>;
}

export function AppShell() {
  const [opened, { toggle, close }] = useDisclosure();
  const [compact, setCompact] = useLocalStorage({ key: 'sing-sub.navigation-collapsed', defaultValue: false, getInitialValueInEffect: false });
  const mobile = useMediaQuery('(width < 48em)');
  useEffect(() => {
    if (!mobile) close();
  }, [mobile, close]);
  const location = useLocation();
  const outlet = useOutlet();
  const { t, i18n } = useTranslation();
  const { setColorScheme } = useMantineColorScheme();
  const computedColorScheme = useComputedColorScheme('light');
  const dark = computedColorScheme === 'dark';

  const toggleLanguage = () => {
    void i18n.changeLanguage(i18n.language === 'zh-CN' ? 'en-US' : 'zh-CN');
  };

  const logoutAfterClose = useRef(false);
  const confirmLogout = () => modals.openConfirmModal({
    title: t('workspace.logoutTitle'),
    children: <Text size="sm">{t('workspace.logoutMessage')}</Text>,
    labels: { confirm: t('nav.logout'), cancel: t('common.cancel') },
    confirmProps: { color: 'red' },
    cancelProps: { 'data-autofocus': true },
    centered: true,
    onConfirm: () => {
      clearApplicationSession();
      window.location.assign('/cdn-cgi/access/logout');
    },
  });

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
              size="sm" w="var(--icon)" h="var(--icon)"
              aria-label={t(opened ? 'nav.closeMenu' : 'nav.openMenu')}
            />
            <Tooltip label={t(compact ? 'nav.expand' : 'nav.collapse')}>
              <ActionIcon size="var(--field)" variant="subtle" visibleFrom="sm" aria-expanded={!compact}
                aria-label={t(compact ? 'nav.expand' : 'nav.collapse')} onClick={() => setCompact(value => !value)}>
                {compact ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
              </ActionIcon>
            </Tooltip>
            <Image src="/favicon.svg" alt="" w={36} h={36} fit="contain" data-testid="app-brand-icon" />
            <Text fw={700} visibleFrom="xs">{t('common.appName')}</Text>
          </Group>
          <Group gap={4}>
            <Tooltip label={t('common.switchLanguage')}>
              <ActionIcon size="var(--field)"
                variant="subtle"
                aria-label={t('common.switchLanguage')}
                onClick={toggleLanguage}
              >
                <Languages size={20} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t('common.switchTheme')}>
              <ActionIcon size="var(--field)"
                variant="subtle"
                aria-label={t('common.switchTheme')}
                onClick={() => setColorScheme(dark ? 'light' : 'dark')}
              >
                {dark ? <Sun size={20} /> : <Moon size={20} />}
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t('nav.logout')}>
              <ActionIcon size="var(--field)" variant="subtle" color="red" aria-label={t('nav.logout')} onClick={confirmLogout}>
                <LogOut size={20} />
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
        closeButtonProps={{ 'aria-label': t('nav.closeMenu'), size: 'var(--icon)' }}
        onExitTransitionEnd={() => {
          if (logoutAfterClose.current) { logoutAfterClose.current = false; confirmLogout(); }
        }} transitionProps={{ duration: 120 }}>
        <Box component="nav" aria-label={t('nav.main')}><Navigation onNavigate={close} /></Box>
        <Divider my="sm" />
        <Button variant="subtle" color="red" fullWidth leftSection={<LogOut size={18} />} onClick={() => { logoutAfterClose.current = true; close(); }}>{t('nav.logout')}</Button>
      </Drawer>

      <MantineAppShell.Main>
        <RouteTransition key={location.pathname.split('/')[1]}>{outlet}</RouteTransition>
      </MantineAppShell.Main>
    </MantineAppShell>
  );
}
