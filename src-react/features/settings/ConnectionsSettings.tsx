import { Stack } from '@mantine/core';
import { RepositorySettings } from './RepositorySettings';
import { SubscriptionSettings } from './SubscriptionSettings';

export function ConnectionsSettings() {
  return (
    <Stack gap="md">
      <SubscriptionSettings />
      <RepositorySettings />
    </Stack>
  );
}
