import {
  Button, Center, Code, EmptyState, Group, Loader,
  Menu, Modal, ScrollArea, SegmentedControl, Select, Stack, Switch, Text, Textarea, TextInput,
} from '@mantine/core';
import { useDebouncedValue, useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Boxes, Clock, Cloud, HardDrive, Plus, Save, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod/mini';
import { useTranslation } from 'react-i18next';
import { useBeforeUnload } from 'react-router';
import { createTagAllocator } from '../../../shared/node-tags';
import { nodeSetSchema, SAFE_ENTITY_NAME } from '../../../shared/schemas/editor.schema';
import type { RemoteSubscription, EntityMetadata, AssetSummary } from '../../../shared';
import { api } from '../../../src/api/endpoints';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { useSessionDraft } from '../../app/session';
import { EntityCard, EntityCardActions, EntityList } from '../../components/EntityList';
import { EntityEditorHeader } from '../../components/EntityEditorChrome';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { ResourceTime } from './ResourceTime';
import { assetName as basename } from '../../components/entity-name';
import { confirmRevisionReload } from '../../components/revision-conflict';

const subscriptionUrl = z.url({ protocol: /^https$/ }).check(z.maxLength(8192));
const inputStyles = { input: { minHeight: 44 }, option: { minHeight: 44 } };
const CodeEditor = lazy(() => import('../../components/CodeEditor/CodeEditor'));

export type ResourceType = 'node' | 'template';

const directoryByType: Record<ResourceType, 'nodes' | 'templates'> = {
  node: 'nodes', template: 'templates',
};
const titleKeyByType: Record<ResourceType, string> = {
  node: 'nav.nodes', template: 'nav.templates',
};
const emptyKeyByType: Record<ResourceType, string> = {
  node: 'assets.nodesEmpty', template: 'assets.templatesEmpty',
};

interface EditorState {
  requestId: number;
  file: AssetSummary & { isNew?: boolean };
  name: string;
  note: string;
  content: string;
  originalContent: string;
  originalNote: string;
  sha: string | null;
  mode: 'edit' | 'preview';
  metadata?: EntityMetadata;
  remote?: boolean;
  url?: string;
  originalUrl?: string | null;
  prefix?: string;
  hours?: RemoteSubscription['intervalHours'];
  paste?: string;
  preview?: string;
  conversionError?: string;
}

function RemoteSummary({ value }: { value: RemoteSubscription }) {
  const { t } = useTranslation();
  const info = value.subscriptionInfo;
  const period = value.intervalHours ? value.intervalHours + 'h' : t('remote.manual');
  const mb = (bytes: number) => Math.round(bytes / 1048576);
  return <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
    {t('remote.summary', { period, count: value.nodeCount ?? 0 })}
    {value.lastErrorCode && <Text span inherit c="red">{' · ' + t('remote.' + value.lastErrorCode)}</Text>}
    {!!value.skippedCount && ' · ' + t('remote.skip', { count: value.skippedCount })}
    {info && ' · ' + mb((info.upload ?? 0) + (info.download ?? 0)) + (info.total ? '/' + mb(info.total) : '') + ' MiB'}
    {!!info?.expire && ' · ' + t('remote.expires', { date: new Date(info.expire * 1000).toLocaleDateString() })}
  </Text>;
}

function initialContent() {
  return '{\n  "inbounds": [],\n  "outbounds": []\n}';
}

export function ResourcesPage({ type }: { type: ResourceType }) {
  const { t } = useTranslation();
  const mobile = useMediaQuery('(max-width: 48em)');
  const assets = useAssetsStore((state) => state.items);
  const loaded = useAssetsStore((state) => state.loaded);
  const loading = useAssetsStore((state) => state.loading);
  const replaceAssets = useAssetsStore((state) => state.replace);
  const loadAssets = useAssetsStore((state) => state.load);
  const revision = useWorkspaceStore((state) => state.revision);
  const acceptWorkspace = useWorkspaceStore((state) => state.accept);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const editorRequest = useRef(0);
  const writePending = useRef(false);
  const files = assets[directoryByType[type]];
  const paths = useMemo(() => files.map(file => file.path), [files]);
  const filesByPath = useMemo(() => new Map(files.map(file => [file.path, file])), [files]);
  const saveOrder = async (paths: string[]) => {
    if (!revision || writePending.current) return false;
    writePending.current = true;
    try {
      const result = await api.saveMetadata({ operation: 'order', kind: directoryByType[type], paths, expectedRevision: revision });
      if (acceptWorkspace(revision, result.revision)) {
        replaceAssets({ ...useAssetsStore.getState().items, [directoryByType[type]]: paths.map((path, order) => ({ ...filesByPath.get(path)!, order })) });
      }
      return true;
    } catch (error) {
      if (isSessionInterruption(error)) return false;
      if (error instanceof ApiClientError && error.status === 409) confirmRevisionReload(t, () => void reloadWorkspace());
      else notifications.show({ color: 'red', message: t('sorting.saveFailed') });
      return false;
    } finally { writePending.current = false; }
  };

  const refresh = useCallback(async (force = true) => {
    try {
      await loadAssets(force);
    } catch (error) {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message: t('assets.loadFailed') });
    }
  }, [loadAssets, t]);

  const reloadWorkspace = async () => {
    const expected = useWorkspaceStore.getState().revision;
    if (!expected) return;
    try {
      const latest = await api.getState();
      acceptWorkspace(expected, latest.revision, latest.state);
    } catch (error) {
      if (isSessionInterruption(error)) return;
      notifications.show({ color: 'red', message: t('workspace.saveFailed') });
    }
    await refresh();
  };

  useEffect(() => {
    if (!loaded) void refresh(false);
  }, [loaded, refresh]);
  useEffect(() => () => { editorRequest.current += 1; }, []);

  const openFile = async (file: AssetSummary, mode: 'edit' | 'preview' = 'edit') => {
    const requestId = ++editorRequest.current;
    setEditor({ requestId, file, name: basename(file.path), note: file.note, content: '', originalContent: '', originalNote: file.note, sha: null, mode });
    try {
      const data = await api.getFile(file.path, type === 'node' && mode === 'edit');
      const note = data.metadata?.note ?? file.note;
      setEditor((current) => current?.requestId === requestId ? {
        ...current, url: data.remoteUrl ?? '', originalUrl: data.remoteUrl,
        remote: !!data.metadata?.editor?.remoteSubscription, metadata: data.metadata, content: data.content, originalContent: data.content, note, originalNote: note, sha: data.sha,
      } : current);
    } catch (error) {
      if (editorRequest.current !== requestId) return;
      setEditor((current) => current?.requestId === requestId ? null : current);
      if (isSessionInterruption(error)) return;
      if (error instanceof ApiClientError && error.status === 404) void refresh();
      notifications.show({ color: 'red', message: t('assets.loadFailed') });
    }
  };

  const createFile = () => {
    const content = initialContent();
    setEditor({
      requestId: ++editorRequest.current,
      file: { path: `sing-sub/${directoryByType[type]}/untitled.json`, note: '', isNew: true },
      name: '', note: '', content, originalContent: content, originalNote: '', sha: null, mode: 'edit',
    });
  };

  const bound = editor?.metadata?.editor?.remoteSubscription;
  const remote = !!editor?.remote;
  const importing = editor?.paste !== undefined;
  const hours = editor?.hours ?? bound?.intervalHours ?? 24;
  const prefix = editor?.prefix ?? bound?.tagPrefix ?? '';
  const patch = (fields: Partial<EditorState>) => setEditor(current =>
    current && current.requestId === editor?.requestId ? { ...current, ...fields } : current);
  const link = editor?.url?.trim() ?? '';
  const changedUrl = link === (editor?.originalUrl ?? '') ? undefined : link;
  const sourceChanged = changedUrl !== undefined || prefix !== (bound?.tagPrefix ?? '');
  const dirty = Boolean(editor && (
    (!editor.file.isNew && remote !== !!bound) ||
    (remote && (sourceChanged || hours !== (bound?.intervalHours ?? 24))) ||
    editor.paste ||
    editor.content !== editor.originalContent || editor.note !== editor.originalNote
    || (editor.file.isNew ? editor.name !== '' : editor.name !== basename(editor.file.path))
  ));
  useSessionDraft(dirty);
  useBeforeUnload(useCallback(event => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  }, [dirty]));
  const content = editor?.content;
  const [validatedContent] = useDebouncedValue(content, 200);
  const jsonError = useMemo(() => {
    try {
      const value: unknown = JSON.parse(validatedContent ?? '');
      if (type === 'node') {
        const result = nodeSetSchema.safeParse(value);
        if (!result.success) return result.error.issues.some(issue => issue.message === 'duplicateTag')
          ? 'assets.duplicateTag' : 'assets.invalidNodes';
      }
      return !value || typeof value !== 'object' || Array.isArray(value) ? 'assets.invalidJson' : null;
    } catch { return 'assets.invalidJson'; }
  }, [validatedContent, type]);
  const name = editor?.name ?? '';
  const validName = name.length <= 128 && SAFE_ENTITY_NAME.test(name);
  const nameTaken = files.some(file => (editor?.file.isNew || file.path !== editor?.file.path) &&
    basename(file.path).toLowerCase() === name.toLowerCase());
  const invalidUrl = !!link && !subscriptionUrl.safeParse(link).success;
  const valid = validName && !nameTaken && (remote ? !invalidUrl && !!link : content === validatedContent && !jsonError && !editor?.paste);
  const opening = Boolean(editor && !editor.file.isNew && !editor.sha);

  const closeEditor = () => { editorRequest.current += 1; setEditor(null); };
  const requestClose = () => {
    if (writePending.current || importing) return;
    if (!dirty) return closeEditor();
    modals.openConfirmModal({
      title: t('common.unsavedTitle'),
      children: <Text size="sm">{t('common.unsavedMessage')}</Text>,
      labels: { confirm: t('common.discard'), cancel: t('common.cancel') },
      confirmProps: { color: 'red' }, centered: true, onConfirm: closeEditor,
    });
  };

  const remoteError = (error: unknown) => {
    if (isSessionInterruption(error)) return;
    if (error instanceof ApiClientError && error.status === 409) {
      confirmRevisionReload(t, () => void reloadWorkspace());
      return;
    }
    const key = error instanceof ApiClientError && error.code.startsWith('REMOTE_') ? 'remote.' + error.code : 'assets.saveFailed';
    notifications.show({ color: 'red', message: t(key) });
  };

  const update = async (file: AssetSummary) => {
    if (!revision || writePending.current) return;
    writePending.current = true;
    setSaving(true);
    const currentFile = () => editor?.file.path === file.path && editorRequest.current === editor.requestId
      ? useAssetsStore.getState().items.nodes.find(item => item.path === file.path) : undefined;
    try {
      const result = await api.refreshRemote(file.path, revision);
      if (acceptWorkspace(revision, result.revision)) await refresh();
      else await reloadWorkspace();
      const latest = currentFile();
      if (latest) await openFile(latest);
      else notifications.show({ message: t('remote.success') });
    } catch (error) {
      await refresh();
      const latest = currentFile();
      if (!(error instanceof ApiClientError && latest?.remoteSubscription?.lastErrorCode === error.code)) remoteError(error);
      if (latest?.remoteSubscription) patch({
        file: latest,
        metadata: {
          ...editor?.metadata, updatedAt: latest.updatedAt,
          editor: { ...editor?.metadata?.editor, remoteSubscription: latest.remoteSubscription },
        },
      });
    } finally { writePending.current = false; setSaving(false); }
  };

  const convert = async () => {
    if (!editor || writePending.current) return;
    writePending.current = true;
    setSaving(true);
    try {
      patch(remote ? { mode: 'preview', preview: undefined, conversionError: undefined } : { conversionError: undefined });
      const result = await api.previewRemote(remote
        ? { path: bound ? editor.file.path : undefined, url: changedUrl, tagPrefix: prefix }
        : { rawText: editor.paste });
      if (!remote) {
        const nodes = nodeSetSchema.parse(JSON.parse(editor.content));
        const existing = nodes.outbounds ?? [];
        const allocateTag = createTagAllocator(existing.map(node => node.tag));
        const added = result.outbounds.map(node => ({ ...node, tag: allocateTag(node.tag) }));
        const content = JSON.stringify({ ...nodes, outbounds: [...existing, ...added] }, null, 2);
        // Leave the paste draft intact if the JSON changed during conversion.
        setEditor(current => current?.requestId === editor.requestId && current.content === editor.content
          ? { ...current, content, paste: undefined } : current);
        return;
      }
      const old = JSON.parse(editor.originalContent);
      const content = JSON.stringify({ ...(!Array.isArray(old) && !old?.tag ? old : {}),
        inbounds: old?.inbounds ?? [], outbounds: result.outbounds }, null, 2);
      patch({ preview: content });
    } catch (error) {
      const conversionError = error instanceof ApiClientError && error.code.startsWith('REMOTE_') ? 'remote.' + error.code : undefined;
      patch({ mode: 'edit', preview: undefined, conversionError });
      if (!conversionError) remoteError(error);
    }
    finally { writePending.current = false; setSaving(false); }
  };

  const save = async (confirmed = false) => {
    if (!editor || !valid || opening || writePending.current) return;
    if (remote && !bound && !confirmed) {
      const edited = editor.originalContent !== editor.content;
      const old = JSON.parse(editor.originalContent);
      if (edited || old.outbounds?.length || old.length || old.tag) {
        modals.openConfirmModal({ title: t('remote.remote'), children: <Text>{t('remote.overwrite')}</Text>,
          labels: { confirm: t('remote.confirm'), cancel: t('common.cancel') }, centered: true,
          onConfirm: () => void save(true) });
        return;
      }
    }
    const expected = editor.sha ?? revision;
    if (!expected) {
      notifications.show({ color: 'red', message: t('workspace.revisionMissing') });
      return;
    }
    writePending.current = true;
    setSaving(true);
    try {
      const path = `sing-sub/${directoryByType[type]}/${editor.name}.json`;
      const rename = !editor.file.isNew && path !== editor.file.path;
      const write = { path, expectedRevision: expected, oldPath: rename ? editor.file.path : undefined, note: editor.note };
      const content = remote ? '' : JSON.stringify(JSON.parse(editor.content), null, 2);
      const result = remote ? await api.bindRemote({ ...write, createOnly: editor.file.isNew, intervalHours: hours,
        tagPrefix: prefix, url: changedUrl })
        : bound ? await api.detachRemote({ ...write, content }) : await api.putFile({
        metadata: { note: editor.note, editor: editor.metadata?.editor },
        path, content, expectedRevision: expected,
        sha: rename ? null : editor.sha,
        oldPath: rename ? editor.file.path : undefined,
      });
      const accepted = acceptWorkspace(expected, result.revision, result.state);
      if (editorRequest.current === editor.requestId) closeEditor();
      notifications.show({ color: 'green', message: t('assets.saved') });
      if (accepted) await refresh();
      else await reloadWorkspace();
    } catch (error) {
      if (isSessionInterruption(error)) return;
      if (error instanceof ApiClientError && error.code === 'ASSET_ALREADY_EXISTS') {
        notifications.show({ color: 'red', message: t('assets.duplicateName') });
      } else if (error instanceof ApiClientError && error.status === 409) {
        confirmRevisionReload(t, () => editor.file.isNew ? void reloadWorkspace() : void openFile(editor.file));
      } else {
        remoteError(error);
      }
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  };

  const remove = (file: AssetSummary) => modals.openConfirmModal({
    title: t('assets.deleteTitle'),
    children: <Text size="sm">{t('assets.deleteConfirm', { name: basename(file.path) })}</Text>,
    labels: { confirm: t('common.delete'), cancel: t('common.cancel') },
    confirmProps: { color: 'red' }, centered: true,
    onConfirm: async () => {
      const expected = useWorkspaceStore.getState().revision;
      if (!expected || writePending.current) return;
      writePending.current = true;
      try {
        const result = await api.deleteFile(file.path, expected);
        const accepted = acceptWorkspace(expected, result.revision, result.state);
        notifications.show({ color: 'green', message: t('common.delete') });
        if (accepted) await refresh();
        else await reloadWorkspace();
      } catch (error) {
        if (!isSessionInterruption(error)) {
          notifications.show({ color: 'red', message: t('workspace.deleteFailed', { paths: file.path }) });
        }
      } finally {
        writePending.current = false;
      }
    },
  });

  return (
    <>
      <EntityList items={paths} onSave={saveOrder}
        actions={<Button h={44} leftSection={<Plus size={17} />} onClick={createFile}>{t('common.add')}</Button>}
        empty={loading && !loaded ? <Center py={80}><Loader /></Center> : <EmptyState icon={<Boxes />} title={t(emptyKeyByType[type])} variant="light" color="brand">
          {type === 'template' && <EmptyState.Actions><Button onClick={createFile}>{t('assets.newFile')}</Button></EmptyState.Actions>}
        </EmptyState>}>
        {path => {
          const file = filesByPath.get(path)!;
          const name = basename(file.path);
          return <EntityCard id={file.path} name={name} note={file.note}
            onPreview={() => void openFile(file, 'preview')} previewLabel={t('assets.previewFile', { name: basename(file.path) })}
            actions={<EntityCardActions onEdit={() => void openFile(file)}>
              {file.remoteSubscription && <Menu.Item mih={44} disabled={saving} onClick={() => void update(file)}>{t('remote.update')}</Menu.Item>}
              <Menu.Item color="red" leftSection={<Trash2 size={16} />} onClick={() => remove(file)}>{t('assets.removeFile')}</Menu.Item>
            </EntityCardActions>}
            footer={type === 'node' ? <Group gap="xs" c="dimmed">
              <Group gap={4} wrap="nowrap">
                {file.remoteSubscription ? <Cloud size={15} aria-hidden /> : <HardDrive size={15} aria-hidden />}
                <Text size="xs">{t(file.remoteSubscription ? 'remote.remoteType' : 'remote.localType')}</Text>
              </Group>
              <Group gap={4} wrap="nowrap">
                <Clock size={15} aria-hidden />
                <ResourceTime value={file.updatedAt} compact />
              </Group>
            </Group> : <ResourceTime value={file.updatedAt} compact />} />;
        }}
      </EntityList>

      <Modal.Root
        opened={Boolean(editor)} onClose={requestClose} closeOnEscape={!importing} trapFocus={!importing}
        size="xl" fullScreen={mobile} transitionProps={{ transition: 'fade', duration: 120 }}
        closeOnClickOutside={false}
      >
        <Modal.Overlay />
        <Modal.Content aria-label={`${t(titleKeyByType[type])} ${editor?.name || t(editor?.file.isNew ? 'assets.newFile' : 'common.untitled')}`}>
          {editor && (
            <>
              <EntityEditorHeader
                mode={opening ? 'preview' : editor.mode} kind={t(titleKeyByType[type])}
                name={editor.name || t(editor.file.isNew ? 'assets.newFile' : 'common.untitled')}
                note={editor.note} nameLabel={t('common.name')} noteLabel={t('common.note')}
                closeLabel={t('common.close')}
                nameInputProps={{
                  value: editor.name, disabled: saving,
                  error: nameTaken ? t('assets.duplicateName') : name && !validName ? t('assets.invalidName') : null,
                  onChange: (event) => {
                    const name = event.currentTarget.value;
                    setEditor(current => current ? { ...current, name } : current);
                  },
                }}
                noteInputProps={{
                  value: editor.note, disabled: saving,
                  onChange: (event) => {
                    const note = event.currentTarget.value;
                    setEditor(current => current ? { ...current, note } : current);
                  },
                }}
              />
              <Modal.Body>
                <Stack gap="md">
                  {!editor.file.isNew && <ResourceTime value={editor.file.updatedAt} full />}
                  {type === 'node' && !opening && <Group wrap="nowrap" mih={44}>
                    <Select styles={inputStyles} flex={1} miw={0} aria-label={t('remote.source')} allowDeselect={false} disabled={saving || editor.mode === 'preview'}
                      value={remote ? 'remote' : 'local'}
                      data={['local', 'remote'].map(value => ({ value, label: t('remote.' + value) }))}
                      onChange={value => patch({ remote: value === 'remote', conversionError: undefined, preview: undefined })} />
                    {!remote && editor.mode === 'edit' && <Button h={44} variant="light" disabled={saving || content !== validatedContent || !!jsonError} onClick={() => patch({ paste: '' })}>
                      {t('remote.paste')}
                    </Button>}
                  </Group>}
                  <SegmentedControl
                    fullWidth data-testid="resource-mode-control"
                    value={editor.mode}
                    disabled={opening || saving}
                    onChange={mode => {
                      if (mode === 'edit' && bound && editor.originalUrl === undefined) {
                        void openFile(editor.file);
                      } else if (mode === 'preview' && remote && sourceChanged) {
                        void convert();
                      } else {
                        patch({ mode: mode === 'preview' ? 'preview' : 'edit', preview: undefined });
                      }
                    }}
                    data={[{ value: 'edit', label: t('common.edit') }, {
                      value: 'preview', label: t('common.preview'), disabled: remote && (invalidUrl || (!link && editor.mode === 'edit')),
                    }]}
                  />
                  {opening || (remote && saving && editor.mode === 'preview') ? <Center h="52dvh" role="status" aria-label={t('common.loading')}><Loader /></Center> : editor.mode === 'edit' ? remote ? (
                    <Stack mih="52dvh">
                      <TextInput styles={inputStyles} type="url" autoComplete="off" aria-required
                        error={invalidUrl ? t('remote.REMOTE_URL') : !link && editor.originalUrl === null ? t('remote.REMOTE_CREDENTIAL') : undefined} label={t('remote.url')} disabled={saving}
                        placeholder="https://"
                        value={editor.url ?? ''} onChange={event => patch({ url: event.currentTarget.value, conversionError: undefined, preview: undefined })} />
                      <Switch styles={{ body: { minHeight: 44, alignItems: 'center' } }} label={t('remote.auto')} checked={!!hours} disabled={saving} mih={44}
                        onChange={event => patch({ hours: event.currentTarget.checked ? 24 : 0 })} />
                      {!!hours && <Select styles={inputStyles} label={t('remote.period')} disabled={saving} value={hours} allowDeselect={false}
                        data={([24, 72, 168] as const).map(value => ({
                          value, label: t(value === 24 ? 'remote.daily' : value === 72 ? 'remote.threeDays' : 'remote.week'),
                        }))}
                        onChange={value => patch({ hours: value ?? 24 })} />}
                      <TextInput styles={inputStyles} label={t('remote.prefix')} value={prefix} maxLength={128} disabled={saving}
                        onChange={event => patch({ prefix: event.currentTarget.value, conversionError: undefined, preview: undefined })} />
                      {editor.conversionError && <Text role="alert" size="sm" c="red">{t(editor.conversionError)}</Text>}
                      {bound && <RemoteSummary value={bound} />}
                    </Stack>
                  ) : (
                    <Suspense fallback={<Center h="52dvh" role="status" aria-label={t('common.loading')}><Loader /></Center>}>
                      <CodeEditor
                        ariaLabel={t('assets.jsonEditor')} value={editor.content}
                        onChange={(content) => setEditor((current) => current ? { ...current, content } : current)}
                      />
                    </Suspense>
                  ) : (
                    <ScrollArea h="52dvh" type="auto"><Code block aria-label={t('assets.previewJson')}>{remote ? editor.preview ?? editor.originalContent : editor.content}</Code></ScrollArea>
                  )}
                  {!remote && !opening && editor.mode === 'edit' && jsonError && content === validatedContent &&
                    <Text role="alert" size="sm" c="red">{t(jsonError)}</Text>}
                  <Group justify="flex-end" gap={4}>
                    {remote && bound && editor.mode === 'edit' && (
                      <Button h={44} px="xs" mr="auto" variant="light" disabled={dirty || saving} onClick={() => void update(editor.file)}>{t('remote.update')}</Button>
                    )}
                    <Button h={44} px="xs" type="button" variant="subtle" onClick={requestClose}>
                      {t(editor.mode === 'preview' ? 'common.done' : 'common.cancel')}
                    </Button>
                    {editor.mode === 'edit' && (
                      <Button h={44} px="xs" leftSection={<Save size={17} />} loading={saving} disabled={opening || !dirty || !valid} onClick={() => void save()}>{t('common.save')}</Button>
                    )}
                  </Group>
                </Stack>
              </Modal.Body>
            </>
          )}
        </Modal.Content>
      </Modal.Root>
      <Modal opened={importing} title={t('remote.paste')} size="sm" centered
        closeButtonProps={{ 'aria-label': t('common.close'), size: 44 }}
        onClose={() => { if (!writePending.current) patch({ paste: undefined, conversionError: undefined }); }}>
        <Stack>
          <Textarea data-autofocus label={t('remote.links')} rows={6} value={editor?.paste ?? ''} disabled={saving}
            error={editor?.conversionError ? t(editor.conversionError) : undefined}
            onChange={event => patch({ paste: event.currentTarget.value, conversionError: undefined })} />
          <Group justify="flex-end">
            <Button h={44} variant="subtle" disabled={saving} onClick={() => patch({ paste: undefined, conversionError: undefined })}>{t('common.cancel')}</Button>
            <Button h={44} loading={saving} disabled={!editor?.paste?.trim() || content !== validatedContent || !!jsonError}
              onClick={() => void convert()}>{t('remote.convert')}</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
