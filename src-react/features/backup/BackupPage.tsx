import { Accordion, Alert, Badge, Button, Container, FileButton, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backupLimit, parseBackup, type BackupChange, type BackupIssue, type BackupPreview } from '../../../shared/backup';
import { api } from '../../../src/api/endpoints';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { useSessionDraft } from '../../app/session';

const colors = { add: 'teal', modify: 'yellow', delete: 'red' };
const labels = { Configs: 'nav.profiles', Nodes: 'nav.nodes', Templates: 'nav.templates', Subscriptions: 'backup.subscriptions' } as const;

function Diff({ before, after }: BackupChange) {
  const left = before?.trimEnd().split('\n') ?? [];
  const right = after?.trimEnd().split('\n') ?? [];
  const lines: string[] = [];
  let a = 0, b = 0;
  while (a < left.length || b < right.length) {
    if (left[a] === right[b]) {
      lines.push('  ' + left[a++]);
      b++;
      continue;
    }
    // Bound lookahead even for unrelated multi-megabyte templates.
    const added = right.slice(b, b + 32).indexOf(left[a]);
    const removed = left.slice(a, a + 32).indexOf(right[b]);
    if (added > 0 && (removed < 0 || added < removed)) lines.push('+ ' + right[b++]);
    else if (removed > 0) lines.push('- ' + left[a++]);
    else {
      if (a < left.length) lines.push('- ' + left[a++]);
      if (b < right.length) lines.push('+ ' + right[b++]);
    }
  }
  return <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '48vh', overflow: 'auto', fontSize: 13 }}>
    {lines.map((line, index) => <span key={index} style={{
      color: line[0] === '+' ? 'var(--mantine-color-teal-text)' : line[0] === '-' ? 'var(--mantine-color-red-text)' : undefined,
    }}>{line}{'\n'}</span>)}
  </pre>;
}

export function BackupPage() {
  const { t, i18n } = useTranslation();
  const profiles = useWorkspaceStore(s => s.state?.profiles.length);
  const { items, load, loaded } = useAssetsStore();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ text: string; preview: BackupPreview }>();
  const [issues, setIssues] = useState<BackupIssue[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const reset = useRef<() => void>(null);
  const preview = pending?.preview;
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
    modals.openConfirmModal({
      title: t('backup.download'), children: <Stack gap="xs">
        <Text>{t('backup.private')}</Text>
        {items.nodes.some(node => node.remoteSubscription) && <Text>{t('backup.remoteInputs')}</Text>}
      </Stack>,
      labels: { confirm: t('backup.download'), cancel: t('common.cancel') },
      onConfirm: () => void run(async () => {
        const { text } = await api.downloadBackup();
        const link = document.createElement('a');
        link.download = 'sing-sub.md';
        link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
      }),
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
      title: t('backup.deleteConfirm', { count: deleted }), confirmProps: { color: 'red' },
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
            <Button disabled={busy} leftSection={<Download size={17} />} onClick={download}>{t('backup.download')}</Button>
            <FileButton accept=".md,text/markdown" resetRef={reset} onChange={select}>
              {props => <Button variant="light" loading={busy} leftSection={<Upload size={17} />} {...props}>{t('backup.choose')}</Button>}
            </FileButton>
          </Group>
        </Stack>
      </Paper>
      {issues.length > 0 && <Alert color="red">
        {issues.map((issue, index) => <Text key={index} size="sm">
          {t('backup.line', { line: issue.line })}{issue.column ? ':' + issue.column : ''} · {t(`backup.${issue.code}`)}
        </Text>)}
      </Alert>}
      {preview && <>
        <Title order={2}>{t('backup.preview')}</Title>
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
          <Button variant="default" disabled={busy} onClick={() => setPending(undefined)}>{t('common.cancel')}</Button>
          <Button loading={busy} disabled={!preview.changes.length} onClick={restore}>{t('backup.restore')}</Button>
        </Group>
      </>}
    </Stack>
  </Container>;
}
