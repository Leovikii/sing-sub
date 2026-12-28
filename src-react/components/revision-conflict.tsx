import { Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import type { TFunction } from 'i18next';

export function confirmRevisionReload(t: TFunction, reload: () => void) {
  modals.openConfirmModal({
    title: t('common.conflictTitle'),
    children: <Text size="sm">{t('common.conflictMessage')}</Text>,
    labels: { confirm: t('common.reload'), cancel: t('common.cancel') },
    confirmProps: { h: 44 },
    cancelProps: { h: 44 },
    centered: true,
    onConfirm: reload,
  });
}
