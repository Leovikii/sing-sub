import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { useTranslation } from 'react-i18next';
import { RouterProvider } from 'react-router/dom';
import { router } from './router';
import { colorSchemeManager, cssVariablesResolver, theme } from '../theme/theme';

export function App() {
  const { t } = useTranslation();
  return (
    <MantineProvider
      colorSchemeManager={colorSchemeManager}
      cssVariablesResolver={cssVariablesResolver}
      defaultColorScheme="auto"
      theme={theme}
    >
      <ModalsProvider modalProps={{ centered: true, transitionProps: { transition: 'fade', duration: 120 }, closeButtonProps: { size: 'var(--icon)', 'aria-label': t('common.close') } }}>
        <Notifications position="bottom-right" containerWidth={320} transitionDuration={120} limit={2} />
        <RouterProvider router={router} />
      </ModalsProvider>
    </MantineProvider>
  );
}
