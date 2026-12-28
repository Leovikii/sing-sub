import { Alert, Badge, Button, Checkbox, Container, Divider, FileButton, Group, Modal, Paper, Stack, Text, TextInput, Title } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Clock, Cloud, Download, Undo2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { davFolder, type DavCommand, type DavStatus } from '../../../shared/webdav';
import { ResourceTime } from '../resources/ResourceTime';
import { backupFilename } from './filename';
import { diffLines } from './diff-lines';
import { backupLimit, backupModules, parseBackup, type BackupModule, type BackupChange, type BackupIssue, type BackupPreview } from '../../../shared/backup';
import { api } from '../../../src/api/endpoints';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { useSessionDraft } from '../../app/session';

const actionWidth = { base: '100%', xs: 'auto' };
const moduleLabels = { configs: 'nav.profiles', nodes: 'nav.nodes', templates: 'nav.templates' } as const;
const colors = { add: 'teal', modify: 'yellow', delete: 'red' };
const labels = {
  Configs: 'nav.profiles', Nodes: 'nav.nodes', Templates: 'nav.templates',
  Subscriptions: 'backup.subscriptions', RemoteTemplates: 'backup.remoteTemplates',
} as const;
const davColors: Record<DavStatus['state'], string> = {
  off: 'gray', current: 'teal', pending: 'yellow',
  changed: 'orange', missing: 'orange', uncertain: 'orange',
  auth: 'red', unsupported: 'red',
};

type BusyAction = 'sync' | 'preview' | 'overwrite' | 'disconnect' | 'connect' | 'download' | 'choose' | 'undo' | 'restore' | null;

function Diff({ before, after }: BackupChange) {
  const { t } = useTranslation();
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  if (!lines.length) return <Text size="sm">{t('backup.hidden')}</Text>;
  return <pre style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '36vh', overflow: 'auto', fontSize: 13 }}>
    {lines.map((line, index) => typeof line === 'number'
      ? <span key={index} style={{ color: 'var(--mantine-color-dimmed)' }}>… {t('backup.omitted', { count: line })} …{'\n'}</span>
      : <span key={index} style={{
      color: line[0] === '+' ? 'var(--mantine-color-teal-text)' : line[0] === '-' ? 'var(--mantine-color-red-text)' : undefined,
    }}>{line}{'\n'}</span>)}
  </pre>;
}

export function BackupPage() {
  const { t, i18n } = useTranslation();
  const mobile = useMediaQuery('(max-width: 48em)');
  const profiles = useWorkspaceStore(s => s.state?.profiles.length);
  const items = useAssetsStore(s => s.items);
  const loaded = useAssetsStore(s => s.loaded);
  const load = useAssetsStore(s => s.load);
  const [selection, setSelection] = useState<BackupModule[] | null>(null);
  const [davModal, setDavModal] = useState(false);
  const [directory, setDirectory] = useState('');
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [dragOver, setDragOver] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [dav, setDav] = useState<DavStatus | null>();
  const [pending, setPending] = useState<{ cloud?: string; text?: string; preview: BackupPreview }>();
  const [issues, setIssues] = useState<BackupIssue[]>([]);
  const busyRef = useRef(false);
  const busy = busyAction !== null;
  const reset = useRef<() => void>(null);
  const preview = pending?.preview;
  const cloud = pending?.cloud;
  const undo = pending && !cloud && pending.text === undefined;
  const confirmLabel = t(cloud ? 'dav.pull' : undo ? 'backup.undo' : 'backup.restore');
  const scope = cloud ? t('dav.direction') : undo ? t('backup.direction') : preview && t('backup.scope', { modules: preview.modules.map(kind => t(moduleLabels[kind])).join(' / ') });
  const deleted = preview?.changes.filter(item => item.action === 'delete').length ?? 0;
  const state = dav?.state;
  const connected = !!dav && state !== 'off';
  const showDavActions = connected && state !== 'auth' && state !== 'unsupported';
  const version = dav?.version ?? '';
  let target = '';
  if (davModal && directory) {
    try { target = davFolder(directory) + 'sing-sub.json'; } catch { /* incomplete input */ }
  }
  const field = { required: true, styles: { input: { minHeight: 44 } } };

  useSessionDraft(Boolean(pending));
  useEffect(() => {
    let active = true;
    void api.davStatus().then(value => {
      if (active) setDav(value);
    }, () => { if (active) setDav(null); });
    return () => { active = false; };
  }, [refresh]);
  useEffect(() => {
    void load().catch(error => {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message: i18n.t('assets.loadFailed') });
    });
  }, [load, i18n]);

  async function run(actionName: Exclude<BusyAction, null>, action: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyAction(actionName);
    try { await action(); }
    catch (error) {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message:
        error instanceof ApiClientError && error.code.startsWith('REMOTE_') ? t('backup.remote') : t('errors.generic') });
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  }

  function send(command: DavCommand, onSuccess?: () => void) {
    const name: Exclude<BusyAction, null> = command.action === 'connect' ? 'connect'
      : command.action === 'disconnect' ? 'disconnect'
      : command.action === 'preview' ? 'preview'
      : command.action === 'overwrite' ? 'overwrite' : 'sync';
    return run(name, async () => {
      setPending(undefined);
      setIssues([]);
      try {
        const result = await api.dav(command);
        if (result.failure) {
          notifications.show({ color: 'red', message: t(`dav.${result.failure}`) });
        } else {
          onSuccess?.();
        }
        if (result.preview) setPending({ cloud: result.version ?? command.version, preview: result.preview });
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.status !== 409) throw error;
        notifications.show({ color: 'yellow', message: t('backup.stale') });
      } finally { setRefresh(value => value + 1); }
    });
  }

  function confirmDav(action: 'disconnect' | 'overwrite') {
    if (!dav) return;
    const label = t(`dav.${action}`);
    modals.openConfirmModal({
      title: label,
      children: <Text style={{ overflowWrap: 'anywhere' }}>
        {t(action === 'disconnect' ? 'dav.keep' : state === 'missing' ? 'dav.recreate' : 'dav.replace')} {dav.directory}sing-sub.json
      </Text>,
      confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 },
      labels: { confirm: label, cancel: t('common.cancel') },
      onConfirm: () => {
        if (action === 'disconnect') {
          void send({ action, version }, () => setDavModal(false));
        } else {
          void send({ action, version, expectedRevision: dav.revision, confirm: true });
        }
      },
    });
  }

  function download() {
    if (!selection?.length) return;
    const modules = selection;
    setSelection(null);
    void run('download', async () => {
      const { text } = await api.downloadBackup(modules);
      const link = document.createElement('a');
      link.download = backupFilename(modules);
      link.href = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    });
  }

  async function review(text?: string) {
    setPending(undefined);
    setIssues([]);
    let checked: BackupPreview;
    try { checked = await api.previewBackup(text); }
    catch (error) {
      if (text !== undefined || !(error instanceof ApiClientError) || ![404, 422].includes(error.status)) throw error;
      setRefresh(value => value + 1);
      notifications.show({ color: 'red', message: t(error.status === 404 ? 'backup.missing' : 'backup.corrupt') });
      return;
    }
    setIssues(checked.issues);
    setPending(checked.issues.length ? undefined : { text, preview: checked });
  }

  function select(file: File | null) {
    if (!file) return;
    reset.current?.();
    void run('choose', async () => {
      setPending(undefined);
      setIssues([]);
      if (file.size > backupLimit) return setIssues([{ line: 1, code: 'limit' }]);
      const bytes = await file.arrayBuffer();
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { return setIssues([{ line: 1, code: 'invalid' }]); }
      const local = parseBackup(text);
      if (local.issues.length) return setIssues(local.issues);
      await review(text);
    });
  }

  function restore() {
    if (!pending) return;
    const apply = () => void run('restore', async () => {
      try {
        if (cloud) {
          const result = await api.dav({ action: 'pull', version: cloud, expectedRevision: pending.preview.revision, confirm: true });
          if (result.failure) {
            setPending(undefined);
            setRefresh(value => value + 1);
            notifications.show({ color: 'red', message: t(`dav.${result.failure}`) });
            return;
          }
          if (result.recordFailed) notifications.show({ color: 'yellow', message: t('dav.recordFailed') });
        } else await api.restoreBackup(pending.text, pending.preview.revision);
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.status !== 409) throw error;
        setPending(undefined);
        if (cloud) setRefresh(value => value + 1);
        else await review(pending.text);
        notifications.show({ color: 'yellow', message: t('backup.stale') });
        return;
      }
      setPending(undefined);
      setRefresh(value => value + 1);
      useAssetsStore.getState().reset();
      try {
        const current = await api.getState();
        useWorkspaceStore.getState().replace(current.state, current.revision);
        await load(true);
        notifications.show({ color: 'green', message: t(undo ? 'backup.undone' : 'backup.done') });
      } catch (error) {
        if (!isSessionInterruption(error)) notifications.show({ color: 'yellow', message: t('backup.refresh') });
      }
    });
    if (deleted) modals.openConfirmModal({
      title: t(undo ? 'backup.remove' : 'backup.deleteConfirm', { count: deleted }),
      children: <Stack><Text>{scope}</Text>
        {undo && preview?.changes.some(item => item.action === 'delete' && (item.section === 'Subscriptions' || item.section === 'RemoteTemplates')) &&
          <Text>{t('backup.lost')}</Text>}</Stack>,
      confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 },
      labels: { confirm: confirmLabel, cancel: t('common.cancel') }, onConfirm: apply,
    });
    else apply();
  }

  return <Container size="lg"
    onDragOver={event => { event.preventDefault(); if (!dragOver) setDragOver(true); }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false); }}
    onDrop={event => {
      event.preventDefault();
      setDragOver(false);
      if (event.dataTransfer.files.length === 1) select(event.dataTransfer.files[0]);
    }}>
    <Stack gap="lg">
      <Title order={1}>{t('nav.backup')}</Title>
      <Modal closeButtonProps={{ 'aria-label': t('common.close'), size: 44 }} opened={selection !== null} onClose={() => setSelection(null)} title={t('backup.download')}>
        <Stack>
          <Checkbox.Group<BackupModule> label={t('backup.modules')} value={selection ?? []} onChange={setSelection}>
            <Group>
              {backupModules.map(kind => <Checkbox key={kind} value={kind} label={t(moduleLabels[kind])}
                styles={{ label: { minHeight: 44, display: 'flex', alignItems: 'center' }, body: { alignItems: 'center' } }} />)}
            </Group>
          </Checkbox.Group>
          <Text size="sm">{t('backup.private')}</Text>
          {selection?.includes('nodes') && <Text size="sm">{t('backup.nodeSecrets')} {items.nodes.some(node => node.remoteSubscription) && t('backup.remoteInputs')}</Text>}
          {selection?.includes('templates') && items.templates.some(tpl => tpl.remoteSubscription) && <Text size="sm">{t('backup.templateSecrets')}</Text>}
          <Group justify="flex-end">
            <Button h={44} variant="default" onClick={() => setSelection(null)}>{t('common.cancel')}</Button>
            <Button h={44} disabled={!selection?.length} onClick={download}>{t('backup.download')}</Button>
          </Group>
        </Stack>
      </Modal>
      <Modal opened={davModal} onClose={() => { if (!busy) setDavModal(false); }} title="WebDAV"
        closeButtonProps={{ 'aria-label': t('common.close'), size: 44 }}>
        {davModal && <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void send({ action: 'connect', version, directory: String(data.get('directory')),
            username: String(data.get('username')), password: String(data.get('password')) }, () => setDavModal(false));
        }}>
          <Stack>
            <TextInput {...field} type="url" name="directory" label={t('dav.directory')} value={directory}
              onChange={event => setDirectory(event.currentTarget.value)} />
            {target && <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{target}</Text>}
            <TextInput {...field} name="username" autoComplete="username" label={t('dav.username')} />
            <TextInput {...field} type="password" name="password" autoComplete="off" label={t('dav.password')} />
            <Text size="sm">{t('dav.warning')}</Text>
            <Button h={44} w={actionWidth} loading={busyAction === 'connect'} disabled={busy || !target} type="submit">{t('dav.test')}</Button>
            {connected && <Button h={44} w={actionWidth} type="button" color="red" variant="light" loading={busyAction === 'disconnect'} disabled={busy}
              onClick={() => confirmDav('disconnect')}>{t('dav.disconnect')}</Button>}
          </Stack>
        </form>}
      </Modal>
      <Paper role="region" aria-label={t('nav.backup')} withBorder radius="lg" p="lg"
        style={{
          background: 'var(--entity-card-bg, var(--mantine-color-body))',
          borderStyle: dragOver ? 'dashed' : 'solid',
          borderColor: dragOver ? 'var(--mantine-primary-color-filled)' : undefined,
          transition: 'border-color 120ms ease',
        }}>
        <Stack>
          <Group justify="space-between" gap="sm">
            <Group gap="lg">
              <Text>{t('nav.profiles')} <strong>{profiles ?? '—'}</strong></Text>
              <Text>{t('nav.nodes')} <strong>{loaded ? items.nodes.length : '—'}</strong></Text>
              <Text>{t('nav.templates')} <strong>{loaded ? items.templates.length : '—'}</strong></Text>
            </Group>
            {state ? <Badge size="lg" variant="dot" tt="none" role="status" color={davColors[state]}>
              {t(`dav.${state}`)}
            </Badge> : dav === undefined && <Text size="sm" c="dimmed" role="status">{t('common.loading')}</Text>}
          </Group>
          {dav === null ? <Group gap="xs" role="status">
            <Text size="sm">{t('dav.retry')}</Text>
            <Button h={44} variant="subtle" onClick={() => setRefresh(value => value + 1)}>{t('common.retry')}</Button>
          </Group> : dav?.syncedAt && <Group gap={4} wrap="nowrap" c="dimmed">
            <Clock size={15} aria-hidden />
            <ResourceTime value={dav.syncedAt} label="dav.time" compact />
          </Group>}
          {showDavActions && <Group gap="sm">
            <Button h={44} w={actionWidth} loading={busyAction === 'sync'} disabled={busy} onClick={() => void send({ action: 'sync', version })}>{t('dav.sync')}</Button>
            {state === 'changed' && <Button h={44} w={actionWidth} variant="light" loading={busyAction === 'preview'} disabled={busy}
              onClick={() => void send({ action: 'preview', version })}>{t('backup.review')}</Button>}
            {(state === 'changed' || state === 'missing') && <Button h={44} w={actionWidth} variant="light" color="red" loading={busyAction === 'overwrite'} disabled={busy}
              onClick={() => confirmDav('overwrite')}>{t('dav.overwrite')}</Button>}
          </Group>}
          <Divider />
          <Group gap="sm">
            <Button h={44} w={actionWidth} variant={showDavActions ? 'subtle' : 'light'} loading={busyAction === 'download'} disabled={busy} leftSection={<Download size={17} />} onClick={() => setSelection([...backupModules])}>{t('backup.download')}</Button>
            <FileButton accept=".json,application/json" resetRef={reset} onChange={select}>
              {props => <Button h={44} w={actionWidth} variant={showDavActions ? 'subtle' : 'light'} loading={busyAction === 'choose'} disabled={busy} leftSection={<Upload size={17} />} {...props}>{t('backup.choose')}</Button>}
            </FileButton>
            {dav?.undoAt && <Button h={44} w={actionWidth} variant="subtle" loading={busyAction === 'undo'} disabled={busy} leftSection={<Undo2 size={17} />}
              onClick={() => void run('undo', () => review())}>{t('backup.undoAction')}</Button>}
          </Group>
        </Stack>
      </Paper>
      <Paper role="region" aria-label="WebDAV" withBorder radius="lg" p="lg"
        style={{ background: 'var(--entity-card-bg, var(--mantine-color-body))' }}>
        <Group justify="space-between" align="center" gap="sm">
          <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
            <Title order={2} size="h4">WebDAV</Title>
            {connected && dav.directory ? <Group gap={6} wrap="nowrap" c="dimmed">
              <Cloud size={15} style={{ flexShrink: 0 }} aria-hidden />
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{dav.directory}sing-sub.json</Text>
            </Group> : <Text size="sm" c="dimmed">{dav === null ? t('dav.retry') : dav ? t('dav.off') : t('common.loading')}</Text>}
          </Stack>
          {dav && <Button h={44} w={actionWidth} variant={connected ? 'default' : 'filled'} disabled={busy}
            onClick={() => { setDirectory(dav.directory ?? ''); setDavModal(true); }}>{t(connected ? 'dav.settings' : 'dav.connect')}</Button>}
        </Group>
      </Paper>
      {issues.length > 0 && <Alert color="red" style={{ overflowWrap: 'anywhere' }}>
        {issues.map((issue, index) => <Text key={index} size="sm">
          {issue.node ? t('backup.credential', { name: issue.node }) : !issue.line ? issue.profile
            ? t('backup.retained', { name: issue.profile }) : t('backup.corrupt') : <>{t('backup.line', { line: issue.line })}{issue.column ? ':' + issue.column : ''} · {t(`backup.${issue.code}`)}</>}
        </Text>)}
      </Alert>}
      <Modal
        opened={Boolean(preview)}
        onClose={() => { if (!busy) setPending(undefined); }}
        title={t('backup.preview')}
        size="lg"
        fullScreen={mobile}
        centered
        closeButtonProps={{ 'aria-label': t('common.close'), size: 44 }}
        styles={{
          content: { display: 'flex', flexDirection: 'column', maxHeight: mobile ? undefined : '85dvh' },
          body: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 },
        }}
      >
        {preview && <Stack gap="md" style={{ minHeight: 0, flex: 1 }}>
          <Group justify="space-between" gap="xs">
            <Text size="sm">{scope}</Text>
            {undo && preview.undoAt && <ResourceTime value={preview.undoAt} />}
          </Group>
          {preview.stale && <Alert color="yellow">{t('backup.stale')}</Alert>}
          <Group>
            {(['add', 'modify', 'delete'] as const).map(action => <Badge key={action} variant="light" color={colors[action]}>
              {t(`backup.${action}`)} {preview.changes.filter(item => item.action === action).length}
            </Badge>)}
            <Text size="sm" c="dimmed">{t('backup.unchanged')} {preview.unchanged}</Text>
          </Group>
          {preview.changes.length > 0 && <div style={{ overflowY: 'auto', minHeight: 0, flex: 1 }}>
            <Stack gap="sm">
              {preview.changes.map(change => (
                <Paper key={change.section + '/' + change.name} withBorder radius="md" p="sm">
                  <Stack gap="xs">
                    <Group gap="sm">
                      <Badge color={colors[change.action]}>{t(`backup.${change.action}`)}</Badge>
                      <Text component="span" size="sm" c="dimmed">{t(labels[change.section])}</Text>
                      <Text component="span" fw={500} style={{ overflowWrap: 'anywhere' }}>{change.name}</Text>
                    </Group>
                    <Diff {...change} />
                  </Stack>
                </Paper>
              ))}
            </Stack>
          </div>}
          <Group justify="flex-end">
            <Button h={44} variant="default" disabled={busy} onClick={() => setPending(undefined)}>{t('common.cancel')}</Button>
            <Button h={44} loading={busyAction === 'restore'} disabled={!cloud && !preview.changes.length} onClick={restore}>{confirmLabel}</Button>
          </Group>
        </Stack>}
      </Modal>
    </Stack>
  </Container>;
}
