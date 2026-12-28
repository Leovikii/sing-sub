import { Alert, Button, Center, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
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
  const diagnostic = [failure?.details?.reason, failure?.requestId].filter(Boolean).join(' · ');
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<'auth.resumeUnauthorized' | 'auth.initializeFailed' | null>(null);

  useEffect(() => {
    if (status === 'idle') void bootstrapApplication().catch(() => undefined);
    if (status === 'unauthorized' && !preservingDraft && claimAutomaticRenewal()) window.location.reload();
  }, [status, preservingDraft]);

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
          <Button mt="md" mih={44} variant="light" onClick={() => window.location.reload()}>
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
          <Button mt="md" mih={44} onClick={() => window.location.reload()}>{t('auth.signInAgain')}</Button>
        </Alert>
      </Center>
    );
  }

  return (
    <>
      <Outlet />
      <Modal opened={preservingDraft} onClose={() => {}} centered zIndex={1000} closeOnEscape={false}
        closeOnClickOutside={false} withCloseButton={false} title={t('errors.unauthorized')}>
        <Stack gap="md">
          <Text size="sm">{t('auth.resumeDraft')}</Text>
          {checkError && <Alert color="red">{checkError === 'auth.initializeFailed' ? title : t(checkError)}</Alert>}
          <Group justify="flex-end">
            <Button component="a" href={window.location.href} target="_blank" rel="noopener noreferrer" mih={44}>
              {t('auth.signInNewTab')}
            </Button>
            <Button variant="default" mih={44} loading={checking} onClick={() => void resume()}>{t('auth.resumeEditing')}</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
