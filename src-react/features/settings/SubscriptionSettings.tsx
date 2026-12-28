import { ActionIcon, Button, Group, Paper, PasswordInput, Stack, Text, Tooltip } from '@mantine/core';
import { useClipboard } from '@mantine/hooks';
import { useEffect } from 'react';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { api } from '../../../src/api/endpoints';
import { confirmRevisionReload } from '../../components/revision-conflict';
import { useSessionStore } from '../../stores/session';
import { useWorkspaceStore } from '../../stores/workspace';

export function SubscriptionSettings() {
  const { t } = useTranslation();
  const token = useSessionStore((state) => state.settings?.subToken ?? '');
  const loading = useSessionStore((state) => state.loading);
  const resetSubscriptionToken = useSessionStore((state) => state.resetSubscriptionToken);
  const clipboard = useClipboard({ timeout: 2000 });
  useEffect(() => {
    if (clipboard.error) notifications.show({ color: 'red', message: t('workspace.copyFailed') });
  }, [clipboard.error, t]);

  const reloadWorkspace = async () => {
    try {
      const latest = await api.getState();
      useWorkspaceStore.getState().replace(latest.state, latest.revision);
      notifications.show({ color: 'yellow', message: t('workspace.reloadNotice') });
    } catch (error) {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message: t('workspace.saveFailed') });
    }
  };

  const rotate = async (revision: string | null) => {
    if (!revision) {
      notifications.show({ color: 'red', message: t('workspace.revisionMissing') });
      return;
    }
    try {
      const result = await resetSubscriptionToken({ expectedRevision: revision, confirm: true });
      const workspace = useWorkspaceStore.getState();
      if (workspace.revision === revision) workspace.replace(workspace.state, result.revision);
      notifications.show({ color: 'green', message: t('workspace.settingsSaved') });
    } catch (error) {
      if (isSessionInterruption(error)) return;
      if (error instanceof ApiClientError && error.status === 409) {
        confirmRevisionReload(t, () => void reloadWorkspace());
      } else {
        notifications.show({ color: 'red', message: t('workspace.settingsFailed', { message: t('errors.generic') }) });
      }
    }
  };

  const confirmRotate = () => modals.openConfirmModal({
    title: t('subscription.reset'),
    children: <Text size="sm">{t('subscription.rotateConfirm')}</Text>,
    labels: { confirm: t('common.confirm'), cancel: t('common.cancel') },
    confirmProps: { color: 'red', h: 44 },
    cancelProps: { h: 44 },
    centered: true,
    onConfirm: () => void rotate(useWorkspaceStore.getState().revision),
  });

  return (
    <Paper withBorder radius="lg" p="lg" style={{ background: 'var(--entity-card-bg, var(--mantine-color-body))' }}>
      <Stack gap="xl">
        <Stack gap="xs">
          <Text fw={600}>{t('subscription.token')}</Text>
          <Group align="flex-end" wrap="nowrap">
            <PasswordInput value={token} readOnly aria-label={t('subscription.token')} ff="monospace" flex={1}
              styles={{ input: { minHeight: 44 }, innerInput: { minHeight: 42 } }}
              visibilityToggleButtonProps={{ 'aria-label': t('subscription.toggleToken'), style: { minWidth: 44, minHeight: 44 } }} />
            <Tooltip label={t(clipboard.copied ? 'common.copied' : 'common.copy')}>
              <ActionIcon size={44} color={clipboard.copied ? 'teal' : 'gray'} variant="light"
                aria-label={t(clipboard.copied ? 'common.copied' : 'common.copy')} onClick={() => clipboard.copy(token)}>
                {clipboard.copied ? <Check size={18} /> : <Copy size={18} />}
              </ActionIcon>
            </Tooltip>
          </Group>
        </Stack>
        <Group justify="space-between" align="center" wrap="wrap">
          <Text fw={600}>{t('subscription.reset')}</Text>
          <Button h={44} color="red" variant="light" loading={loading} leftSection={<RefreshCw size={17} />} onClick={confirmRotate}>
            {t('subscription.rotate')}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
