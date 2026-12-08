import {
  Badge,
  Button,
  Code,
  Group,
  Loader,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { GitFork, Pencil, Unplug } from 'lucide-react';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useSyncStore } from '../../stores/sync';
import { useWorkspaceStore } from '../../stores/workspace';
import { useSessionDraft } from '../../app/session';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';

export function RepositorySettings() {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const revision = useWorkspaceStore((state) => state.revision);
  const [loadedRevision, setLoadedRevision] = useState<typeof revision>();
  const [recentConnection, setRecentConnection] = useState<{ repository?: string; defaultBranch?: string } | null>(null);
  const status = useSyncStore((state) => state.status);
  const loading = useSyncStore((state) => state.loading);
  const operating = useSyncStore((state) => state.operating);
  const load = useSyncStore((state) => state.load);
  const connect = useSyncStore((state) => state.connect);
  const disconnect = useSyncStore((state) => state.disconnect);
  const connection = status?.connected ? status : status ? null : recentConnection;
  const awaitingStatus = loadedRevision !== revision;

  const form = useForm({
    mode: 'controlled',
    initialValues: { ownerRepo: '', pat: '' },
    validate: zod4Resolver(z.object({
      ownerRepo: z.string().trim().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/, t('repository.invalidOwnerRepo')),
      pat: z.string().trim().min(1, t('repository.patRequired')),
    })),
  });
  useSessionDraft((editing || !connection) && form.isDirty());

  useEffect(() => {
    let active = true;
    void load().catch(error => {
      if (active && !isSessionInterruption(error)) notifications.show({ color: 'red', message: t('errors.generic') });
    }).finally(() => {
      if (active) setLoadedRevision(revision);
    });
    return () => { active = false; };
  }, [load, revision, t]);

  const beginEdit = () => {
    const values = { ownerRepo: connection?.repository ?? '', pat: '' };
    form.setValues(values);
    form.resetDirty(values);
    setEditing(true);
  };

  const submit = form.onSubmit(async ({ ownerRepo, pat }) => {
    const [owner, repo] = ownerRepo.trim().split('/');
    try {
      const connected = await connect({ owner, repo, pat: pat.trim() });
      form.reset();
      setEditing(false);
      setRecentConnection(connected);
      notifications.show({ color: 'green', message: t('repository.connected') });
      await load(true).catch(error => {
        if (!isSessionInterruption(error)) notifications.show({ color: 'yellow', message: t('sync.refreshFailedAfterWrite') });
      });
    } catch (error) {
      if (isSessionInterruption(error)) return;
      const reason = error instanceof ApiClientError && error.status === 403 ? error.details?.reason : undefined;
      const key = reason === 'REPOSITORY_NOT_PRIVATE' ? 'repository.privateRequired'
        : reason === 'REPOSITORY_READ_ONLY' ? 'repository.writeRequired'
        : reason === 'REPOSITORY_ACCESS_DENIED' || reason === 'REPOSITORY_UNAVAILABLE' ? 'repository.unavailable'
        : 'errors.generic';
      notifications.show({ color: 'red', message: t(key) });
    }
  });

  const confirmDisconnect = () => modals.openConfirmModal({
    title: t('common.disconnect'),
    children: <Text size="sm">{t('repository.connectionHint')}</Text>,
    labels: { confirm: t('common.disconnect'), cancel: t('common.cancel') },
    confirmProps: { color: 'red' },
    centered: true,
    onConfirm: async () => {
      try {
        await disconnect();
        setRecentConnection(null);
        await load().catch(error => {
          if (!isSessionInterruption(error)) notifications.show({ color: 'yellow', message: t('sync.refreshFailedAfterWrite') });
        });
      } catch (error) {
        if (!isSessionInterruption(error)) notifications.show({ color: 'red', message: t('errors.generic') });
      }
    },
  });

  return (
    <Stack gap="lg">
      <Paper withBorder radius="lg" p="lg" aria-busy={loading || operating}>
        <Stack gap="lg">
          <Group justify="space-between" align="flex-start" wrap="wrap">
            <div>
              <Text fw={600}>{t('repository.connection')}</Text>
              <Text c="dimmed" size="sm">{t('repository.connectionHint')}</Text>
            </div>
            {!connection && !status && (awaitingStatus || loading || operating) ? <Loader size="sm" aria-label={t('common.loading')} /> :
              <Badge color={connection ? 'teal' : 'gray'} variant="light">
              {connection?.repository ?? t('common.notConnected')}
            </Badge>}
          </Group>

          {!connection && !status && (awaitingStatus || loading) && !editing ? null : connection && !editing ? (
            <Stack gap="md">
              <Group justify="space-between">
                <Text fw={600}>{t('repository.defaultBranch')}</Text>
                <Code>{connection.defaultBranch}</Code>
              </Group>
              <Group justify="flex-end">
                <Button variant="light" disabled={operating} leftSection={<Pencil size={17} />} onClick={beginEdit}>
                  {t('repository.replace')}
                </Button>
                <Button color="red" variant="subtle" leftSection={<Unplug size={17} />} loading={operating} onClick={confirmDisconnect}>
                  {t('common.disconnect')}
                </Button>
              </Group>
            </Stack>
          ) : (
            <form onSubmit={submit}>
              <Stack gap="md">
                <Group grow align="flex-start">
                  <TextInput
                    label={t('repository.ownerRepo')}
                    placeholder={t('repository.ownerRepoPlaceholder')}
                    autoComplete="off"
                    {...form.getInputProps('ownerRepo')}
                  />
                  <PasswordInput
                    label={t('repository.pat')}
                    autoComplete="new-password"
                    {...form.getInputProps('pat')}
                  />
                </Group>
                <Group justify="flex-end">
                  {connection && (
                    <Button type="button" variant="subtle" onClick={() => { form.reset(); setEditing(false); }}>{t('common.cancel')}</Button>
                  )}
                  <Button type="submit" loading={operating} leftSection={<GitFork size={17} />}>
                    {t('repository.connect')}
                  </Button>
                </Group>
              </Stack>
            </form>
          )}
        </Stack>
      </Paper>

    </Stack>
  );
}
