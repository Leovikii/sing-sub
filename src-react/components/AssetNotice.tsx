import { Alert, Button, Group } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { useAssetsStore } from '../stores/assets';

export function AssetNotice() {
  const { t } = useTranslation();
  const { failed, loaded, loading, load } = useAssetsStore();
  return failed && <Alert color="red">
    <Group justify="space-between">
      {t(loaded ? 'assets.stale' : 'assets.loadFailed')}
      <Button variant="light" loading={loading} onClick={() => void load(true).catch(() => undefined)}>
        {t('common.retry')}
      </Button>
    </Group>
  </Alert>;
}
