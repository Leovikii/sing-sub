/* oxlint-disable react/only-export-components -- route modules intentionally compose lazy components */
import { Center, Loader } from '@mantine/core';
import { lazy, type ReactNode, Suspense } from 'react';
import { Navigate, createHashRouter } from 'react-router';
import { BootstrapBoundary } from './BootstrapBoundary';
import { ResourcesLayout } from '../features/resources/ResourcesLayout';
import { SettingsLayout } from '../features/settings/SettingsLayout';
import { AppShell } from './shell/AppShell';

const ProfilesPage = lazy(() => import('../features/profiles/ProfilesPage').then((module) => ({ default: module.ProfilesPage })));
const ResourcesPage = lazy(() => import('../features/resources/ResourcesPage').then((module) => ({ default: module.ResourcesPage })));
const BackupPage = lazy(() => import('../features/backup/BackupPage').then((module) => ({ default: module.BackupPage })));
const GeneralSettings = lazy(() => import('../features/settings/GeneralSettings').then((module) => ({ default: module.GeneralSettings })));
const SubscriptionSettings = lazy(() => import('../features/settings/SubscriptionSettings').then((module) => ({ default: module.SubscriptionSettings })));

function deferred(element: ReactNode) {
  return <Suspense fallback={<Center mih="50dvh"><Loader /></Center>}>{element}</Suspense>;
}

export const router = createHashRouter([
  {
    element: <BootstrapBoundary />,
    children: [{
      element: <AppShell />,
      children: [
        { index: true, element: <Navigate replace to="/profiles" /> },
        { path: 'profiles', element: deferred(<ProfilesPage />) },
        {
          path: 'resources',
          element: <ResourcesLayout />,
          children: [
            { index: true, element: <Navigate replace to="nodes" /> },
            { path: 'nodes', element: deferred(<ResourcesPage type="node" />) },
            { path: 'templates', element: deferred(<ResourcesPage type="template" />) },
            { path: '*', element: <Navigate replace to="/resources/nodes" /> },
          ],
        },
        { path: 'backup', element: deferred(<BackupPage />) },
        {
          path: 'settings',
          element: <SettingsLayout />,
          children: [
            { index: true, element: <Navigate replace to="/settings/general" /> },
            { path: 'general', element: deferred(<GeneralSettings />) },
            { path: 'connections', element: deferred(<SubscriptionSettings />) },
            { path: 'about', element: <Navigate replace to="/settings/general" /> },
            { path: '*', element: <Navigate replace to="/settings/general" /> },
          ],
        },
        { path: '*', element: <Navigate replace to="/profiles" /> },
      ],
    }],
  },
]);
