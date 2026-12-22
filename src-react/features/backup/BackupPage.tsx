import { Accordion, Alert, Badge, Button, Checkbox, Container, FileButton, Group, Modal, Paper, Stack, Text, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DavCommand, DavStatus } from '../../../shared/webdav';
import { DavCard } from './DavCard';
import { ResourceTime } from '../resources/ResourceTime';
import { backupFilename } from './filename';
import { diffLines } from './diff-lines';
import { backupLimit, backupModules, parseBackup, type BackupModule, type BackupChange, type BackupIssue, type BackupStatus, type BackupPreview } from '../../../shared/backup';
import { api } from '../../../src/api/endpoints';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { useSessionDraft } from '../../app/session';

const actionWidth = { base: '100%', xs: 'auto' };
const moduleLabels = { configs: 'nav.profiles', nodes: 'nav.nodes', templates: 'nav.templates' } as const;
const colors = { add: 'teal', modify: 'yellow', delete: 'red' };
const labels = { Configs: 'nav.profiles', Nodes: 'nav.nodes', Templates: 'nav.templates', Subscriptions: 'backup.subscriptions' } as const;

function Diff({ before, after }: BackupChange) {
  const { t } = useTranslation();
  const lines = diffLines(before, after);
  if (!lines.length) return <Text size="sm">{t('backup.hidden')}</Text>;
  return <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '48vh', overflow: 'auto', fontSize: 13 }}>
    {lines.map((line, index) => typeof line === 'number'
      ? <span key={index} style={{ color: 'var(--mantine-color-dimmed)' }}>… {t('backup.omitted', { count: line })} …{'\n'}</span>
      : <span key={index} style={{
      color: line[0] === '+' ? 'var(--mantine-color-teal-text)' : line[0] === '-' ? 'var(--mantine-color-red-text)' : undefined,
    }}>{line}{'\n'}</span>)}
  </pre>;
}

export function BackupPage() {
  const { t, i18n } = useTranslation();
  const profiles = useWorkspaceStore(s => s.state?.profiles.length);
  const { items, load, loaded } = useAssetsStore();
  const [selection, setSelection] = useState<BackupModule[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<BackupStatus>();
  const exportState = !status?.exportedAt ? 'noExport' : status.current ? 'current' : 'different';
  const [refresh, setRefresh] = useState(0);
  const [dav, setDav] = useState<DavStatus | null>();
  const [pending, setPending] = useState<{ cloud?: string; text?: string; preview: BackupPreview }>();
  const [issues, setIssues] = useState<BackupIssue[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const reset = useRef<() => void>(null);
  const preview = pending?.preview;
  const cloud = pending?.cloud;
  const undo = pending && !cloud && pending.text === undefined;
  const confirm = t(cloud ? 'dav.pull' : undo ? 'backup.undo' : 'backup.restore');
  const scope = cloud ? t('dav.direction') : undo ? t('backup.direction') : preview && t('backup.scope', { modules: preview.modules.map(kind => t(moduleLabels[kind])).join(' / ') });
  const deleted = preview?.changes.filter(item => item.action === 'delete').length ?? 0;
  useSessionDraft(Boolean(pending));
  useEffect(() => {
    let active = true;
    void api.davStatus().then(value => {
      if (active) setDav(value);
    }, () => { if (active) setDav(null); });
    void api.backupStatus().then(value => {
      if (active) setStatus(value);
    }, () => { if (active) setStatus({ unavailable: true }); });
    return () => { active = false; };
  }, [refresh]);
  useEffect(() => {
    void load().catch(error => {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message: i18n.t('assets.loadFailed') });
    });
  }, [load, i18n]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await action(); }
    catch (error) {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message:
        error instanceof ApiClientError && error.code.startsWith('REMOTE_') ? t('backup.remote') : t('errors.generic') });
    } finally { setBusy(false); }
  }

  function send(command: DavCommand) {
    return run(async () => {
      setExpanded(null);
      setPending(undefined);
      setIssues([]);
      try {
        const result = await api.dav(command);
        if (result.failure) notifications.show({ color: 'red', message: t(`dav.${result.failure}`) });
        if (result.preview) setPending({ cloud: result.version ?? command.version, preview: result.preview });
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.status !== 409) throw error;
        notifications.show({ color: 'yellow', message: t('backup.stale') });
      } finally { setRefresh(value => value + 1); }
    });
  }

  function download() {
    if (!selection?.length) return;
    setSelection(null);
    void run(async () => {
      const { text, recordFailed } = await api.downloadBackup(selection);
      const link = document.createElement('a');
      link.download = backupFilename(selection);
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
      link.click();
      if (recordFailed) notifications.show({ color: 'yellow', message: t('backup.recordFailed') });
      if (selection.length === backupModules.length) setRefresh(value => value + 1);
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    });
  }

  async function review(text?: string) {
    setExpanded(null);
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
    void run(async () => {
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
    const apply = () => void run(async () => {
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
      } catch {
        notifications.show({ color: 'yellow', message: t('backup.refresh') });
      }
    });
    if (deleted) modals.openConfirmModal({
      title: t(undo ? 'backup.remove' : 'backup.deleteConfirm', { count: deleted }),
      children: <Stack><Text>{scope}</Text>
        {undo && preview?.changes.some(item => item.action === 'delete' && item.section === 'Subscriptions') &&
          <Text>{t('backup.lost')}</Text>}</Stack>,
      confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 },
      labels: { confirm, cancel: t('common.cancel') }, onConfirm: apply,
    });
    else apply();
  }

  return <Container size="lg" onDragOver={event => event.preventDefault()} onDrop={event => {
    event.preventDefault();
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
          <Group justify="flex-end">
            <Button h={44} variant="default" onClick={() => setSelection(null)}>{t('common.cancel')}</Button>
            <Button h={44} disabled={!selection?.length} onClick={download}>{t('backup.download')}</Button>
          </Group>
        </Stack>
      </Modal>
      <Paper role="region" aria-label={t('nav.backup')} withBorder radius="lg" p="lg">
        <Stack>
          <Group justify="space-between">
            <Group gap="lg">
              {([['profiles', profiles], ['nodes', items.nodes.length], ['templates', items.templates.length]] as const)
                .map(([key, count]) => <Text key={key}>{t(`nav.${key}`)} <strong>{loaded ? count : '—'}</strong></Text>)}
            </Group>
            {status && !status.unavailable && <Badge size="lg" variant="dot" tt="none" role="status"
              color={{ noExport: 'gray', current: 'teal', different: 'yellow' }[exportState]}>
              {t(`backup.${exportState}`)}
            </Badge>}
          </Group>
          {status?.unavailable ? <Group gap="xs" role="status">
            <Text size="sm">{t('backup.unavailable')}</Text>
            <Button h={44} variant="subtle" onClick={() => setRefresh(value => value + 1)}>{t('common.retry')}</Button>
          </Group> : status?.exportedAt && <ResourceTime value={status.exportedAt} label="backup.exported" />}
          <Group gap="sm">
            <Button h={44} w={actionWidth} disabled={busy} leftSection={<Download size={17} />} onClick={() => setSelection([...backupModules])}>{t('backup.download')}</Button>
            <FileButton accept=".md,text/markdown" resetRef={reset} onChange={select}>
              {props => <Button h={44} w={actionWidth} variant="light" loading={busy} leftSection={<Upload size={17} />} {...props}>{t('backup.choose')}</Button>}
            </FileButton>
            {status?.undoAt && <Button h={44} w={actionWidth} variant="default" disabled={busy}
              onClick={() => void run(() => review())}>{t('backup.review')}</Button>}
          </Group>
        </Stack>
      </Paper>
      <DavCard status={dav} busy={busy} send={send} retry={() => setRefresh(value => value + 1)} />
      {issues.length > 0 && <Alert color="red" style={{ overflowWrap: 'anywhere' }}>
        {issues.map((issue, index) => <Text key={index} size="sm">
          {issue.node ? t('backup.credential', { name: issue.node }) : !issue.line ? issue.profile
            ? t('backup.retained', { name: issue.profile }) : t('backup.corrupt') : <>{t('backup.line', { line: issue.line })}{issue.column ? ':' + issue.column : ''} · {t(`backup.${issue.code}`)}</>}
        </Text>)}
      </Alert>}
      {preview && <>
        <Group justify="space-between" gap="xs">
          <Title order={2}>{t('backup.preview')}</Title>
          {undo && preview.undoAt && <ResourceTime value={preview.undoAt} />}
        </Group>
        <Text>{scope}</Text>
        {preview.stale && <Alert color="yellow">{t('backup.stale')}</Alert>}
        <Group>
          {(['add', 'modify', 'delete'] as const).map(action => <Badge key={action} variant="light" color={colors[action]}>
            {t(`backup.${action}`)} {preview.changes.filter(item => item.action === action).length}
          </Badge>)}
          <Text size="sm" c="dimmed">{t('backup.unchanged')} {preview.unchanged}</Text>
        </Group>
        <Accordion variant="separated" value={expanded} onChange={setExpanded} transitionDuration={120}>
          {preview.changes.map(change => {
            const key = change.section + '/' + change.name;
            return <Accordion.Item key={key} value={key}>
              <Accordion.Control>
                <Group gap="sm">
                  <Badge color={colors[change.action]}>{t(`backup.${change.action}`)}</Badge>
                  <Text component="span" size="sm" c="dimmed">{t(labels[change.section])}</Text>
                  <Text component="span" style={{ overflowWrap: 'anywhere' }}>{change.name}</Text>
                </Group>
              </Accordion.Control>
              <Accordion.Panel>{expanded === key && <Diff {...change} />}</Accordion.Panel>
            </Accordion.Item>;
          })}
        </Accordion>
        <Group justify="flex-end">
          <Button h={44} variant="default" disabled={busy} onClick={() => setPending(undefined)}>{t('common.cancel')}</Button>
          <Button h={44} loading={busy} disabled={!cloud && !preview.changes.length} onClick={restore}>{confirm}</Button>
        </Group>
      </>}
    </Stack>
  </Container>;
}
