import { Button, Group, Modal, Text } from '@mantine/core';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useBeforeUnload, useBlocker } from 'react-router';

export function UnsavedLeaveGuard({ dirty, message }: { dirty: boolean; message: string }) {
  const { t } = useTranslation();
  const blocker = useBlocker(dirty);
  useBeforeUnload(useCallback((event) => {
    if (dirty) { event.preventDefault(); event.returnValue = ''; }
  }, [dirty]));
  return (
    <Modal
      opened={blocker.state === 'blocked'}
      onClose={() => blocker.state === 'blocked' && blocker.reset()}
      title={t('common.unsavedTitle')}
      centered
      closeButtonProps={{ 'aria-label': t('common.close'), size: 'var(--icon)' }}
    >
      <Text size="sm">{message}</Text>
      <Group justify="flex-end" mt="md">
        <Button data-autofocus variant="default" onClick={() => blocker.state === 'blocked' && blocker.reset()}>{t('common.cancel')}</Button>
        <Button color="red" onClick={() => blocker.state === 'blocked' && blocker.proceed()}>{t('common.discard')}</Button>
      </Group>
    </Modal>
  );
}
