import { Button, Group, Modal, Paper, Stack, Text, TextInput, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { davFolder, type DavCommand, type DavStatus } from '../../../shared/webdav';
import { ResourceTime } from '../resources/ResourceTime';

export function DavCard({ status, busy, send, retry }: {
  status?: DavStatus | null;
  busy: boolean;
  send: (command: DavCommand) => Promise<void>;
  retry: () => void;
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const [directory, setDirectory] = useState('');
  let target = '';
  if (opened && directory) {
    try { target = davFolder(directory) + 'sing-sub.md'; } catch { /* incomplete input */ }
  }
  const field = { required: true, styles: { input: { minHeight: 44 } } };
  const button = { h: 44, disabled: busy, w: { base: '100%', xs: 'auto' } };
  const state = status?.state;
  const connected = state !== 'off';
  const version = status?.version ?? '';
  function confirm(action: 'disconnect' | 'overwrite') {
    if (!status) return;
    const label = t(`dav.${action}`);
    modals.openConfirmModal({
      title: label, children: <Text style={{ overflowWrap: 'anywhere' }}>
        {t(action === 'disconnect' ? 'dav.keep' : state === 'missing' ? 'dav.recreate' : 'dav.replace')} {status.directory}sing-sub.md
      </Text>,
      confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 },
      labels: { confirm: label, cancel: t('common.cancel') },
      onConfirm: () => {
        setOpened(false);
        void send(action === 'disconnect' ? { action, version } :
          { action, version, expectedRevision: status.revision, confirm: true });
      },
    });
  }
  return <Paper role="region" aria-label="WebDAV" withBorder radius="lg" p="lg">
    <Stack>
      <Title order={2} size="h3">WebDAV</Title>
      <Text role="status">{state ? t(`dav.${state}`) : t(status === null ? 'dav.retry' : 'common.loading')}</Text>
      {status?.syncedAt && <ResourceTime value={status.syncedAt} label="dav.time" />}
      {status === null && <Button {...button} onClick={retry}>{t('common.retry')}</Button>}
      {status && <Group gap="sm">
        {connected && state !== 'auth' && state !== 'unsupported' &&
          <Button {...button} onClick={() => void send({ action: 'sync', version })}>{t('dav.sync')}</Button>}
        {state === 'changed' && <Button {...button} variant="light"
          onClick={() => void send({ action: 'preview', version })}>{t('backup.review')}</Button>}
        {(state === 'changed' || state === 'missing') && <Button {...button} variant="light" color="red"
          onClick={() => confirm('overwrite')}>{t('dav.overwrite')}</Button>}
        <Button {...button} variant={connected ? 'default' : 'filled'}
          onClick={() => { setDirectory(status.directory ?? ''); setOpened(true); }}>{t(connected ? 'nav.settings' : 'dav.connect')}</Button>
      </Group>}
    </Stack>
    <Modal opened={opened} onClose={() => setOpened(false)} title="WebDAV"
      closeButtonProps={{ 'aria-label': t('common.close'), size: 44 }}>
      {opened && <form onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setOpened(false);
        void send({ action: 'connect', version, directory: String(data.get('directory')),
          username: String(data.get('username')), password: String(data.get('password')) });
      }}>
        <Stack>
          <TextInput {...field} type="url" name="directory" label={t('dav.directory')} value={directory}
            onChange={event => setDirectory(event.currentTarget.value)} />
          {target && <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{target}</Text>}
          <TextInput {...field} name="username" autoComplete="username" label={t('dav.username')} />
          <TextInput {...field} type="password" name="password" autoComplete="off" label={t('dav.password')} />
          <Text size="sm">{t('dav.warning')}</Text>
          <Button {...button} disabled={busy || !target} type="submit">{t('dav.test')}</Button>
          {connected && <Button {...button} type="button" color="red" variant="light"
            onClick={() => confirm('disconnect')}>{t('dav.disconnect')}</Button>}
        </Stack>
      </form>}
    </Modal>
  </Paper>;
}
