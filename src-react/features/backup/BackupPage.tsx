import { Accordion, Alert, Badge, Button, Checkbox, Container, FileButton, Group, Modal, Paper, Stack, Text, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { diffLines } from './diff-lines';
import { backupLimit, backupModules, parseBackup, type BackupModule, type BackupChange, type BackupIssue, type BackupPreview } from '../../../shared/backup';
import { api } from '../../../src/api/endpoints';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { useSessionDraft } from '../../app/session';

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
  const [pending, setPending] = useState<{ text: string; preview: BackupPreview }>();
  const [issues, setIssues] = useState<BackupIssue[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const reset = useRef<() => void>(null);
  const preview = pending?.preview;
  const scope = preview && t('backup.scope', { modules: preview.modules.map(kind => t(moduleLabels[kind])).join(' / ') });
  const deleted = preview?.changes.filter(item => item.action === 'delete').length ?? 0;
  useSessionDraft(Boolean(pending));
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

  function download() {
    if (!selection?.length) return;
    setSelection(null);
    void run(async () => {
      const { text } = await api.downloadBackup(selection);
      const link = document.createElement('a');
      link.download = 'sing-sub.md';
      link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    });
  }

  async function review(text: string) {
    setExpanded(null);
    const checked = await api.previewBackup(text);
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
        await api.restoreBackup(pending.text, pending.preview.revision);
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.status !== 409) throw error;
        setPending(undefined);
        await review(pending.text);
        notifications.show({ color: 'yellow', message: t('backup.stale') });
        return;
      }
      setPending(undefined);
      useAssetsStore.getState().reset();
      try {
        const current = await api.getState();
        useWorkspaceStore.getState().replace(current.state, current.revision);
        await load(true);
        notifications.show({ color: 'green', message: t('backup.done') });
      } catch {
        notifications.show({ color: 'yellow', message: t('backup.refresh') });
      }
    });
    if (deleted) modals.openConfirmModal({
      title: t('backup.deleteConfirm', { count: deleted }), children: scope, confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 },
      labels: { confirm: t('backup.restore'), cancel: t('common.cancel') }, onConfirm: apply,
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
      <Paper withBorder radius="lg" p="lg">
        <Stack>
          <Group justify="space-between">
            <Group gap="lg">
              {([['profiles', profiles], ['nodes', items.nodes.length], ['templates', items.templates.length]] as const)
                .map(([key, count]) => <Text key={key}>{t(`nav.${key}`)} <strong>{loaded ? count : '—'}</strong></Text>)}
            </Group>
            {items.updatedAt && <Text size="sm" c="dimmed">{t('backup.updated')} {new Date(items.updatedAt).toLocaleString()}</Text>}
          </Group>
          <Group>
            <Button h={44} disabled={busy} leftSection={<Download size={17} />} onClick={() => setSelection([...backupModules])}>{t('backup.download')}</Button>
            <FileButton accept=".md,text/markdown" resetRef={reset} onChange={select}>
              {props => <Button h={44} variant="light" loading={busy} leftSection={<Upload size={17} />} {...props}>{t('backup.choose')}</Button>}
            </FileButton>
          </Group>
        </Stack>
      </Paper>
      {issues.length > 0 && <Alert color="red" style={{ overflowWrap: 'anywhere' }}>
        {issues.map((issue, index) => <Text key={index} size="sm">
          {issue.profile ? t('backup.retained', { name: issue.profile }) : <>{t('backup.line', { line: issue.line })}{issue.column ? ':' + issue.column : ''} · {t(`backup.${issue.code}`)}</>}
        </Text>)}
      </Alert>}
      {preview && <>
        <Title order={2}>{t('backup.preview')}</Title>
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
          <Button h={44} loading={busy} disabled={!preview.changes.length} onClick={restore}>{t('backup.restore')}</Button>
        </Group>
      </>}
    </Stack>
  </Container>;
}
