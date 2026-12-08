import { ActionIcon, Button, Group, Paper, PasswordInput, Stack, Text, Tooltip } from '@mantine/core';
import { useClipboard } from '@mantine/hooks';
import { useEffect } from 'react';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isSessionInterruption } from '../../../src/api/client';
import { useSessionStore } from '../../stores/session';
import { useWorkspaceStore } from '../../stores/workspace';

export function SubscriptionSettings() {
  const { t } = useTranslation();
  const token = useSessionStore((state) => state.settings?.subToken ?? '');
  const loading = useSessionStore((state) => state.loading);
  const saveSettings = useSessionStore((state) => state.saveSettings);
  const clipboard = useClipboard({ timeout: 2000 });
  useEffect(() => {
    if (clipboard.error) notifications.show({ color: 'red', message: t('workspace.copyFailed') });
  }, [clipboard.error, t]);

  const rotate = async (revision: string | null) => {
    if (!revision) {
      notifications.show({ color: 'red', message: t('workspace.revisionMissing') });
      return;
    }
    try {
      const result = await saveSettings({ expectedRevision: revision, rotateSubscriptionToken: true });
      const workspace = useWorkspaceStore.getState();
      if (workspace.revision === revision) workspace.replace(workspace.state, result.revision);
      notifications.show({ color: 'green', message: t('workspace.settingsSaved') });
    } catch (error) {
      if (isSessionInterruption(error)) return;
      notifications.show({ color: 'red', message: t('workspace.settingsFailed', { message: t('errors.generic') }) });
    }
  };

  const confirmRotate = () => modals.openConfirmModal({
    title: t('subscription.reset'),
    children: <Text size="sm">{t('subscription.rotateConfirm')}</Text>,
    labels: { confirm: t('common.confirm'), cancel: t('common.cancel') },
    confirmProps: { color: 'red' },
    centered: true,
    onConfirm: () => void rotate(useWorkspaceStore.getState().revision),
  });

  return (
    <Paper withBorder radius="lg" p="lg">
      <Stack gap="xl">
        <Stack gap="xs">
          <Text fw={600}>{t('subscription.token')}</Text>
          <Group align="flex-end" wrap="nowrap">
            <PasswordInput value={token} readOnly aria-label={t('subscription.token')} ff="monospace" flex={1}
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
          <div>
            <Text fw={600}>{t('subscription.reset')}</Text>
            <Text c="dimmed" size="sm">{t('subscription.rotateHint')}</Text>
          </div>
          <Button color="red" variant="light" loading={loading} leftSection={<RefreshCw size={17} />} onClick={confirmRotate}>
            {t('subscription.rotate')}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
