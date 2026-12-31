import { Alert, Button, Center, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { notifications } from '@mantine/notifications';
import { api } from '../../src/api/endpoints';
import { useWorkspaceStore } from '../stores/workspace';
import { RecoveryContext } from '../components/dialog-step';
import { useSessionStore } from '../stores/session';
import { bootstrapApplication, claimAutomaticRenewal } from './session';
import { ApiClientError } from '../../src/api/client';

export function BootstrapBoundary() {
  const { t } = useTranslation();
  const status = useSessionStore((state) => state.initializationStatus);
  const preservingDraft = useSessionStore((state) => state.preservingDraft);
  const failure = useSessionStore(state => state.failure);
  const title = failure?.code === 'ACCESS_CONFIGURATION' ? t('auth.configuration')
    : failure?.code === 'ACCESS_CHALLENGE' ? t('auth.challenge')
    : failure?.code === 'FORBIDDEN' ? t('auth.forbidden')
    : failure?.code === 'BOOTSTRAP_TIMEOUT' ? t('auth.timeout')
    : failure?.details?.reason === 'ACCESS_KEYS_UNAVAILABLE' ? t('auth.keysUnavailable')
    : t('auth.initializeFailed');
  const diagnostic = [failure?.details?.reason, failure?.requestId].filter(Boolean).join(' ');
  const [hosted, setHosted] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<'auth.resumeUnauthorized' | 'auth.initializeFailed' | null>(null);

  useEffect(() => {
    if (status === 'idle') void bootstrapApplication().catch(() => undefined);
    if (status === 'unauthorized' && !preservingDraft && claimAutomaticRenewal()) window.location.reload();
  }, [status, preservingDraft]);

  useEffect(() => {
    const offline = () => {
      useWorkspaceStore.setState({ offline: true });
      notifications.show({ id: 'offline', color: 'yellow', autoClose: false, message: t('common.offline') });
    };
    const online = async () => {
      notifications.hide('offline');
      useWorkspaceStore.setState({ offline: false });
      if (status !== 'ready') return;
      try {
        const latest = await api.getState();
        if (latest.revision !== useWorkspaceStore.getState().revision) {
          notifications.show({ color: 'yellow', message: t('common.conflictMessage') });
        }
      } catch {
        if (navigator.onLine) notifications.show({ color: 'red', message: t('assets.loadFailed') });
      }
    };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, [status, t]);

  const resume = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      await bootstrapApplication();
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      setCheckError(error instanceof ApiClientError && error.code === 'NOT_AUTHENTICATED'
        ? 'auth.resumeUnauthorized' : 'auth.initializeFailed');
    } finally {
      setChecking(false);
    }
  };

  if (status === 'idle' || status === 'loading') {
    return (
      <Center mih="100dvh">
        <Stack align="center" gap="sm">
          <Loader />
          <Text c="dimmed">{t('auth.initializing')}</Text>
        </Stack>
      </Center>
    );
  }

  if (status === 'failed') {
    return (
      <Center mih="100dvh" p="md">
        <Alert color="red" title={title} maw={440}>
          {diagnostic && <Text size="xs" style={{ overflowWrap: 'anywhere' }}>{diagnostic}</Text>}
          <Button mt="md" variant="light" onClick={() => window.location.reload()}>
            {t('auth.retryInitialize')}
          </Button>
        </Alert>
      </Center>
    );
  }

  if (status === 'unauthorized' && !preservingDraft) {
    return (
      <Center mih="100dvh" p="md">
        <Alert color="yellow" title={t('errors.unauthorized')} maw={440}>
          <Button mt="md" onClick={() => window.location.reload()}>{t('auth.signInAgain')}</Button>
        </Alert>
      </Center>
    );
  }

  const step = preservingDraft ? {
    title: t('errors.unauthorized'),
    body: <Stack gap="md">
          <Text size="sm">{t('auth.resumeDraft')}</Text>
          {checkError && <Alert color="red">{checkError === 'auth.initializeFailed' ? title : t(checkError)}</Alert>}
          <Group justify="flex-end">
            <Button component="a" href={window.location.href} target="_blank" rel="noopener noreferrer">
              {t('auth.signInNewTab')}
            </Button>
            <Button variant="default" loading={checking} onClick={() => void resume()}>{t('auth.resumeEditing')}</Button>
          </Group>
        </Stack>,
  } : undefined;
  return (
    <RecoveryContext.Provider value={{ step, setHosted }}>
      <Outlet />
      {step && !hosted && <Modal opened onClose={() => {}} centered closeOnEscape={false}
        closeOnClickOutside={false} withCloseButton={false} title={step.title}>
        {step.body}
      </Modal>}
    </RecoveryContext.Provider>
  );
}
