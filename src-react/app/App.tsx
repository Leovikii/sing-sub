import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { RouterProvider } from 'react-router/dom';
import { router } from './router';
import { colorSchemeManager, cssVariablesResolver, theme } from '../theme/theme';

export function App() {
  return (
    <MantineProvider
      colorSchemeManager={colorSchemeManager}
      cssVariablesResolver={cssVariablesResolver}
      defaultColorScheme="auto"
      theme={theme}
    >
      <ModalsProvider modalProps={{ centered: true, transitionProps: { transition: 'fade', duration: 120 }, closeButtonProps: { size: 44 } }}>
        <Notifications position="top-right" />
        <RouterProvider router={router} />
      </ModalsProvider>
    </MantineProvider>
  );
}
