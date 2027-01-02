import { Alert, Badge, Button, Checkbox, Container, Divider, FileButton, Group, Modal, Paper, SimpleGrid, Stack, Text, TextInput, Title, VisuallyHidden } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Clock, Cloud, Download, Undo2, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { WorkflowModal } from '../../components/WorkflowModal';
import type { DialogStep } from '../../components/dialog-step';
import { AssetNotice } from '../../components/AssetNotice';
import { useSessionStore } from '../../stores/session';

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
  const { t } = useTranslation();
  const offline = useWorkspaceStore(s => s.offline);
  const mobile = useMediaQuery('(width < 48em)');
  const profiles = useWorkspaceStore(s => s.state?.profiles.length);
  const items = useAssetsStore(s => s.items);
  const loaded = useAssetsStore(s => s.loaded);
  const uncertain = useAssetsStore(s => !s.loaded || s.failed || s.loading);
  const load = useAssetsStore(s => s.load);
  const [selection, setSelection] = useState<BackupModule[] | null>(null);
  const nodes = selection?.includes('nodes');
  const remoteNodes = nodes && (uncertain || items.nodes.some(node => node.remoteSubscription));
  const remoteTemplates = selection?.includes('templates') && (uncertain || items.templates.some(tpl => tpl.remoteSubscription));
  const links = remoteNodes || remoteTemplates;
  const [davModal, setDavModal] = useState(false);
  const [step, setStep] = useState<DialogStep>();
  const [username, setUsername] = useState(false);
  const [password, setPassword] = useState(false);
  const [stale, setStale] = useState(false);
  const [touched, setTouched] = useState(false);
  const recovering = useSessionStore(s => s.preservingDraft);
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
  const resetPassword = useCallback(() => setPassword(false), []);
  const dirty = username || password || directory !== (dav?.directory ?? '');
  const connected = !!dav && state !== 'off';
  const paused = connected && state !== 'current' && state !== 'pending';
  const showDavActions = connected && state !== 'auth' && state !== 'unsupported';
  const version = dav?.version ?? '';
  let target = '';
  if (davModal && directory) {
    try { target = davFolder(directory) + 'sing-sub.json'; } catch { /* incomplete input */ }
  }
  const field = { required: true, styles: { input: { minHeight: 'var(--field)' } } };

  useSessionDraft(!!pending);
  const cancelStep = () => setStep(undefined);
  useEffect(() => {
    let active = true;
    void api.davStatus().then(value => {
      if (active) setDav(value);
    }, () => { if (active) setDav(null); });
    return () => { active = false; };
  }, [refresh]);
  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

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
      setIssues([]);
      try {
        const result = await api.dav(command);
        if (result.failure) {
          notifications.show({ color: 'red', message: t(`dav.${result.failure}`) });
        } else {
          onSuccess?.();
        }
        if (result.preview) {
          setStale(false);
          setPending({ cloud: result.version ?? command.version, preview: result.preview });
        }
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.status !== 409) throw error;
        notifications.show({ color: 'yellow', message: t('backup.stale') });
      } finally { setRefresh(value => value + 1); }
    });
  }

  function confirmDav(action: 'disconnect' | 'overwrite') {
    if (!dav) return;
    const label = t(`dav.${action}`);
    const body = <Text style={{ overflowWrap: 'anywhere' }}>
      {t(state === 'missing' ? 'dav.recreate' : 'dav.replace')} {dav.directory}sing-sub.json
    </Text>;
    if (action === 'disconnect') {
      setStep({ body: t('dav.keep'), cancel: cancelStep, confirm: label,
        apply: () => void send({ action, version }, () => { cancelStep(); setDavModal(false); }),
      });
      return;
    }
    modals.openConfirmModal({
      title: label, children: body,
      confirmProps: { color: 'red' }, cancelProps: { 'data-autofocus': true },
      labels: { confirm: label, cancel: t('common.cancel') },
      onConfirm: () => void send({ action, version, expectedRevision: dav.revision, confirm: true }),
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
    if (!checked.issues.length) {
      setStale(false);
      setPending({ text, preview: checked });
    }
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
    if (!pending || stale) return;
    const apply = () => void run('restore', async () => {
      try {
        if (cloud) {
          const result = await api.dav({ action: 'pull', version: cloud, expectedRevision: pending.preview.revision, confirm: true });
          if (result.failure) {
            cancelStep();
            setStale(true);
            setRefresh(value => value + 1);
            notifications.show({ color: 'red', message: t(`dav.${result.failure}`) });
            return;
          }
          if (result.recordFailed) notifications.show({ color: 'yellow', message: t('dav.recordFailed') });
        } else await api.restoreBackup(pending.text, pending.preview.revision);
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.status !== 409) throw error;
        cancelStep();
        setStale(true);
        if (cloud) setRefresh(value => value + 1);
        else await review(pending.text);
        notifications.show({ color: 'yellow', message: t('backup.stale') });
        return;
      }
      cancelStep();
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
    if (deleted) setStep({
      body: t(undo ? 'backup.remove' : 'backup.deleteConfirm', { count: deleted }),
      cancel: cancelStep, confirm: confirmLabel, apply,
    });
    else apply();
  }

  return <Container size="lg" onDragOver={event => event.preventDefault()} onDrop={event => event.preventDefault()}>
    <Stack gap="lg">
      <Title order={1}>{t('nav.backup')}</Title>
      <AssetNotice />
      <Modal closeButtonProps={{ 'aria-label': t('common.close'), size: 'var(--icon)' }} opened={selection !== null} onClose={() => setSelection(null)} title={t('backup.download')}>
        <Stack>
          <Checkbox.Group<BackupModule> label={<VisuallyHidden>{t('backup.modules')}</VisuallyHidden>} value={selection ?? []} onChange={setSelection}>
            <Group>
              {backupModules.map(kind => <Checkbox key={kind} value={kind} label={t(moduleLabels[kind])}
                styles={{ label: { minHeight: 'var(--field)', display: 'flex', alignItems: 'center' }, body: { alignItems: 'center' } }} />)}
            </Group>
          </Checkbox.Group>
          {(nodes || links) && <Text size="sm">{t(!links ? 'backup.nodeSecrets' : nodes ? 'backup.allSecrets' : 'backup.linkSecrets')}</Text>}
          {links && <Text size="sm">{t(!remoteTemplates ? 'backup.remoteInputs' : remoteNodes ? 'backup.remoteBoth' : 'backup.templateScope')}</Text>}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setSelection(null)}>{t('common.cancel')}</Button>
            <Button disabled={!selection?.length} onClick={download}>{t('backup.export')}</Button>
          </Group>
        </Stack>
      </Modal>
      {davModal && <WorkflowModal title="WebDAV" size="md" onClose={() => setDavModal(false)} dirty={dirty} busy={busy} step={step}>
        {(footer, pendingAction) => <>
        <Modal.Header><Text fw={600}>WebDAV</Text><Modal.CloseButton aria-label={t('common.close')} size="var(--icon)" /></Modal.Header>
        <Modal.Body>
        <form onSubmit={event => {
          event.preventDefault();
          if (pendingAction || offline || busy || !target) return;
          const data = new FormData(event.currentTarget);
          void send({ action: 'connect', version, directory: String(data.get('directory')),
            username: String(data.get('username')), password: String(data.get('password')) }, () => setDavModal(false));
        }}>
          <Stack>
            <TextInput {...field} type="url" name="directory" label={t('dav.directory')} value={directory}
              onBlur={() => setTouched(true)} error={touched && !target ? t('dav.directoryError') : undefined}
              onChange={event => setDirectory(event.currentTarget.value)} />
            {(target || connected) && <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{connected ? dav.directory + 'sing-sub.json' : target}</Text>}
            <TextInput {...field} name="username" onChange={event => setUsername(!!event.currentTarget.value)} autoComplete="username" label={t('dav.username')} />
            <TextInput key={String(recovering)} ref={resetPassword} {...field} type="password" name="password" onChange={event => setPassword(!!event.currentTarget.value)} autoComplete="off" label={t('dav.password')} />
            <Text size="sm">{t('dav.warning')}</Text>
            {footer({
              label: t('dav.test'), disabled: offline || !target,
              disconnect: connected && (!offline || step) ? () => confirmDav('disconnect') : undefined,
            })}
          </Stack>
        </form>
        </Modal.Body>
        </>}
      </WorkflowModal>}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md" style={{ alignItems: 'start' }}>
        <Paper role="region" aria-label={t('backup.local')} withBorder radius="lg" p="lg"
          onDragOver={() => setDragOver(true)}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false); }}
          onDrop={event => {
            setDragOver(false);
            if (busy || davModal || pending || selection) return;
            if (event.dataTransfer.files.length === 1) select(event.dataTransfer.files[0]);
            else notifications.show({ color: 'red', message: t('backup.oneFile') });
          }}
          style={{
            background: 'var(--entity-card-bg, var(--mantine-color-body))',
            borderStyle: dragOver ? 'dashed' : 'solid',
            borderColor: dragOver ? 'var(--mantine-primary-color-filled)' : undefined,
          }}>
          <Stack>
            <Group justify="space-between" gap="xs">
              <Title order={2} size="h4">{t('backup.local')}</Title>
              <Text size="sm" c="dimmed">{t('backup.drop')}</Text>
            </Group>
            <Group gap="lg" style={{ fontVariantNumeric: 'tabular-nums' }}>
              <Text>{t('nav.profiles')} <strong>{profiles ?? '—'}</strong></Text>
              <Text>{t('nav.nodes')} <strong>{loaded ? items.nodes.length : '—'}</strong></Text>
              <Text>{t('nav.templates')} <strong>{loaded ? items.templates.length : '—'}</strong></Text>
            </Group>
            <Divider />
            <Group gap="sm" justify="flex-end">
              {dav?.undoAt && <Button w={actionWidth} mr="auto" variant="subtle" loading={busyAction === 'undo'} disabled={busy} leftSection={<Undo2 size={17} />}
                onClick={() => void run('undo', () => review())}>{t('backup.undoAction')}</Button>}
              <Button w={actionWidth} variant="light" loading={busyAction === 'download'} disabled={busy} leftSection={<Download size={17} />} onClick={() => setSelection([...backupModules])}>{t('backup.download')}</Button>
              <FileButton accept=".json,application/json" resetRef={reset} onChange={select}>
                {props => <Button w={actionWidth} variant="light" loading={busyAction === 'choose'} disabled={busy} leftSection={<Upload size={17} />} {...props}>{t('backup.choose')}</Button>}
              </FileButton>
            </Group>
          </Stack>
        </Paper>
        <Paper role="region" aria-label="WebDAV" withBorder radius="lg" p="lg"
          style={{ background: 'var(--entity-card-bg, var(--mantine-color-body))' }}>
          <Stack>
            <Group justify="space-between" gap="xs">
              <Title order={2} size="h4">WebDAV</Title>
              {state && <Badge miw="max-content" size="lg" variant="dot" tt="none" role="status" color={davColors[state]}>
                {t(paused ? 'dav.paused' : `dav.${state}`)}
              </Badge>}
            </Group>
            {dav === null ? <Group gap="xs" role="status">
              <Text size="sm">{t('dav.retry')}</Text>
              <Button variant="subtle" onClick={() => setRefresh(value => value + 1)}>{t('common.retry')}</Button>
            </Group> : !dav ? <Text size="sm" c="dimmed" role="status">{t('common.loading')}</Text>
              : !connected ? <Text size="sm" c="dimmed">{t('dav.intro')}</Text>
              : <Stack gap={4}>
                {paused && <Text size="sm">{t(`dav.${state}`)}</Text>}
                <Group gap={6} wrap="nowrap" c="dimmed">
                  <Cloud size={15} style={{ flexShrink: 0 }} aria-hidden />
                  <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{dav.directory}sing-sub.json</Text>
                </Group>
                {dav.syncedAt && <Group gap={6} wrap="nowrap" c="dimmed">
                  <Clock size={15} aria-hidden />
                  <ResourceTime value={dav.syncedAt} label="dav.time" compact />
                </Group>}
              </Stack>}
            {dav && <>
              <Divider />
              <Group gap="sm" justify="flex-end">
                <Button w={actionWidth} mr="auto" variant="default" disabled={busy}
                  onClick={() => { setUsername(false); setPassword(false); setTouched(false); setDirectory(dav.directory ?? ''); setDavModal(true); }}>{t(connected ? 'dav.settings' : 'dav.connect')}</Button>
                {showDavActions && <>
                  <Button w={actionWidth} variant={state === 'pending' ? 'filled' : 'light'} loading={busyAction === 'sync'} disabled={offline || busy} onClick={() => void send({ action: 'sync', version })}>{t('dav.sync')}</Button>
                  {state === 'changed' && <Button w={actionWidth} variant="light" loading={busyAction === 'preview'} disabled={busy}
                    onClick={() => void send({ action: 'preview', version })}>{t('backup.review')}</Button>}
                  {(state === 'changed' || state === 'missing') && <Button w={actionWidth} variant="light" color="red" loading={busyAction === 'overwrite'} disabled={offline || busy}
                    onClick={() => confirmDav('overwrite')}>{t('dav.overwrite')}</Button>}
                </>}
              </Group>
            </>}
          </Stack>
        </Paper>
      </SimpleGrid>
      {issues.length > 0 && <Alert color="red" style={{ overflowWrap: 'anywhere' }}>
        {issues.map((issue, index) => <Text key={index} size="sm">
          {issue.node ? t('backup.credential', { name: issue.node }) : !issue.line ? issue.profile
            ? t('backup.retained', { name: issue.profile }) : t('backup.corrupt') : <>{t('backup.line', { line: issue.line })}{issue.column ? ':' + issue.column : ''} {t(`backup.${issue.code}`)}</>}
        </Text>)}
      </Alert>}
      {preview && <WorkflowModal busy={busy} step={step} onClose={() => setPending(undefined)}
        title={t('backup.preview')} size="lg" mobile={mobile}>
        {footer => <Stack gap="md" p="md" h={mobile ? '100dvh' : undefined} mah={mobile ? undefined : '80dvh'}>
          <Group justify="space-between" wrap="nowrap">
            <Text fw={600}>{t('backup.preview')}</Text>
            <Modal.CloseButton size="var(--icon)" aria-label={t('common.close')} />
          </Group>
          <Group justify="space-between" gap="xs">
            <Text size="sm">{scope}</Text>
            {undo && preview.undoAt && <ResourceTime value={preview.undoAt} />}
          </Group>
          {undo && preview.changes.some(item => item.action === 'delete' && (item.section === 'Subscriptions' || item.section === 'RemoteTemplates')) &&
            <Text size="sm">{t('backup.lost')}</Text>}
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
          {footer(stale ? {
            label: t('common.retry'), extra: t('backup.stale'), disabled: offline,
            apply: () => cloud ? void send({ action: 'preview', version }) : void run('choose', () => review(pending.text)),
          } : { label: confirmLabel, disabled: offline || (!cloud && !preview.changes.length), apply: restore })}
        </Stack>}
      </WorkflowModal>}
    </Stack>
  </Container>;
}
