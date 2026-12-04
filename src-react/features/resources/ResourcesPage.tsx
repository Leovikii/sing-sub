import {
  Button, Center, Code, EmptyState, Group, Loader,
  Menu, Modal, ScrollArea, SegmentedControl, Stack, Text,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Boxes, Plus, Save, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EntityMetadata, AssetSummary, StateData } from '../../../shared';
import { api } from '../../../src/api/endpoints';
import { ApiClientError } from '../../../src/api/client';
import { useSessionStore } from '../../stores/session';
import { EntityCard, EntityCardActions, EntityList } from '../../components/EntityList';
import { LegacyOrderImport } from '../../components/LegacyOrderImport';
import { EntityEditorHeader } from '../../components/EntityEditorChrome';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { ResourceTime } from './ResourceTime';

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
}

function basename(path: string) {
  return (path.split('/').pop() ?? path).replace(/\.json$/, '');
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
  const userLogin = useSessionStore(state => state.settings?.userLogin ?? '');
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
      if (error instanceof ApiClientError && error.status === 409) modals.openConfirmModal({
        title: t('common.conflictTitle'), children: <Text size="sm">{t('common.conflictMessage')}</Text>,
        labels: { confirm: t('common.reload'), cancel: t('common.cancel') },
        onConfirm: () => void reloadWorkspace(),
      });
      else notifications.show({ color: 'red', message: t('sorting.saveFailed') });
      return false;
    } finally { writePending.current = false; }
  };

  const refresh = useCallback(async (force = true) => {
    try {
      await loadAssets(force);
    } catch {
      notifications.show({ color: 'red', message: t('assets.loadFailed') });
    }
  }, [loadAssets, t]);

  const reloadWorkspace = async () => {
    const expected = useWorkspaceStore.getState().revision;
    if (!expected) return;
    try {
      const latest = await api.getState();
      acceptWorkspace(expected, latest.revision, latest.state);
    } catch {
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
      const data = await api.getFile(file.path);
      const note = data.metadata?.note ?? file.note;
      setEditor((current) => current?.requestId === requestId ? {
        ...current, metadata: data.metadata, content: data.content, originalContent: data.content, note, originalNote: note, sha: data.sha,
      } : current);
    } catch (error) {
      if (editorRequest.current !== requestId) return;
      setEditor((current) => current?.requestId === requestId ? null : current);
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

  const dirty = Boolean(editor && (
    editor.content !== editor.originalContent || editor.note !== editor.originalNote
    || (editor.file.isNew ? editor.name !== '' : editor.name !== basename(editor.file.path))
  ));
  const content = editor?.content;
  const hasValidJson = useMemo(() => {
    if (!content) return false;
    try { JSON.parse(content); return true; } catch { return false; }
  }, [content]);
  const valid = hasValidJson && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(editor?.name ?? '');
  const opening = Boolean(editor && !editor.file.isNew && !editor.sha);

  const closeEditor = () => { editorRequest.current += 1; setEditor(null); };
  const requestClose = () => {
    if (writePending.current) return;
    if (!dirty) return closeEditor();
    modals.openConfirmModal({
      title: t('common.unsavedTitle'),
      children: <Text size="sm">{t('common.unsavedMessage')}</Text>,
      labels: { confirm: t('common.discard'), cancel: t('common.cancel') },
      confirmProps: { color: 'red' }, centered: true, onConfirm: closeEditor,
    });
  };

  const save = async () => {
    if (!editor || !valid || opening || writePending.current) return;
    const expected = editor.sha ?? revision;
    if (!expected) {
      notifications.show({ color: 'red', message: t('workspace.revisionMissing') });
      return;
    }
    writePending.current = true;
    setSaving(true);
    try {
      const document = JSON.parse(editor.content) as Record<string, unknown>;
      const content = JSON.stringify(document, null, 2);
      const path = `sing-sub/${directoryByType[type]}/${editor.name}.json`;
      const rename = !editor.file.isNew && path !== editor.file.path;
      const result = await api.putFile({
        metadata: { note: editor.note, editor: editor.metadata?.editor },
        path, content, expectedRevision: expected,
        sha: rename ? null : editor.sha,
        oldPath: rename ? editor.file.path : undefined,
        message: `${editor.file.isNew ? 'Create' : rename ? 'Rename' : 'Update'} ${editor.name}.json`,
      });
      const accepted = acceptWorkspace(expected, result.revision);
      if (editorRequest.current === editor.requestId) closeEditor();
      notifications.show({ color: result.warning ? 'yellow' : 'green', message: result.warning ?? t('assets.saved') });
      if (accepted) await refresh();
      else await reloadWorkspace();
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        modals.openConfirmModal({
          title: t('common.conflictTitle'),
          children: <Text size="sm">{t('common.conflictMessage')}</Text>,
          labels: { confirm: t('common.reload'), cancel: t('common.cancel') },
          onConfirm: () => editor.file.isNew ? void reloadWorkspace() : void openFile(editor.file),
        });
      } else {
        notifications.show({ color: 'red', message: t('assets.saveFailed') });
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
      if (!revision || writePending.current) return;
      writePending.current = true;
      let deleted = false;
      const clearReferences = async (current: StateData | null, expected: string) => {
        if (!current) return;
        const nextState = structuredClone(current);
        let changed = false;
        for (const profile of nextState.profiles) {
          if (type === 'node' && profile.nodesPath === file.path) { profile.nodesPath = ''; changed = true; }
          if (type === 'template' && profile.templateUrl === file.path) { profile.templateUrl = ''; changed = true; }
        }
        if (!changed) return;
        const saved = await api.saveState(nextState, expected);
        acceptWorkspace(expected, saved.revision, saved.state ?? nextState);
      };
      try {
        const current = useWorkspaceStore.getState();
        const result = await api.deleteFile(file.path, revision);
        deleted = true;
        if (acceptWorkspace(revision, result.revision)) await clearReferences(current.state, result.revision);
        else throw new Error('Workspace changed during deletion');
        notifications.show({ color: 'green', message: t('common.delete') });
      } catch {
        if (!deleted) {
          notifications.show({ color: 'red', message: t('workspace.deleteFailed', { paths: file.path }) });
          return;
        }
        modals.openConfirmModal({
          title: t('assets.cleanupTitle'), children: <Text size="sm">{t('assets.cleanupHint')}</Text>,
          labels: { confirm: t('common.reload'), cancel: t('common.cancel') },
          onConfirm: async () => {
            const expected = useWorkspaceStore.getState().revision;
            if (!expected) return;
            try {
              const latest = await api.getState();
              await loadAssets(true);
              if (!acceptWorkspace(expected, latest.revision, latest.state)) return;
              if (useAssetsStore.getState().items[directoryByType[type]].some(item => item.path === file.path)) return;
              await clearReferences(latest.state, latest.revision);
            } catch {
              notifications.show({ color: 'red', message: t('assets.cleanupFailed') });
            }
          },
        });
      } finally {
        if (deleted) await refresh();
        writePending.current = false;
      }
    },
  });

  return (
    <>
      <EntityList items={paths} onSave={saveOrder}
        actions={<><LegacyOrderImport key={type} storageKey={`sing-sub.order:${userLogin}:${type}`} items={paths} onImport={saveOrder} /><Button h={44} leftSection={<Plus size={17} />} onClick={createFile}>{t('common.add')}</Button></>}
        empty={loading && !loaded ? <Center py={80}><Loader /></Center> : <EmptyState icon={<Boxes />} title={t(emptyKeyByType[type])} variant="light" color="brand">
          <EmptyState.Actions><Button onClick={createFile}>{t('assets.newFile')}</Button></EmptyState.Actions>
        </EmptyState>}>
        {path => {
          const file = filesByPath.get(path)!;
          const name = basename(file.path);
          return <EntityCard id={file.path} name={name} note={file.note}
            onPreview={() => void openFile(file, 'preview')} previewLabel={t('assets.previewFile', { name: basename(file.path) })}
            actions={<EntityCardActions onEdit={() => void openFile(file)}>
              <Menu.Item color="red" leftSection={<Trash2 size={16} />} onClick={() => remove(file)}>{t('assets.removeFile')}</Menu.Item>
            </EntityCardActions>}
            footer={<ResourceTime value={file.updatedAt} compact />} />;
        }}
      </EntityList>

      <Modal.Root
        opened={Boolean(editor)} onClose={requestClose}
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
                  value: editor.name,
                  error: editor.name && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(editor.name) ? t('assets.invalidName') : null,
                  onChange: (event) => setEditor({ ...editor, name: event.currentTarget.value }),
                }}
                noteInputProps={{
                  value: editor.note,
                  onChange: (event) => setEditor({ ...editor, note: event.currentTarget.value }),
                }}
              />
              <Modal.Body>
                <Stack gap="md">
                  {!editor.file.isNew && <ResourceTime value={editor.file.updatedAt} full />}
                  <SegmentedControl
                    fullWidth data-testid="resource-mode-control"
                    value={editor.mode}
                    disabled={opening || saving}
                    onChange={(mode) => setEditor({ ...editor, mode: mode as 'edit' | 'preview' })}
                    data={[{ value: 'edit', label: t('common.edit') }, { value: 'preview', label: t('common.preview') }]}
                  />
                  {opening ? <Center h="52dvh" role="status" aria-label={t('common.loading')}><Loader /></Center> : editor.mode === 'edit' ? (
                    <Suspense fallback={<Center h="52dvh" role="status" aria-label={t('common.loading')}><Loader /></Center>}>
                      <CodeEditor
                        ariaLabel={t('assets.jsonEditor')} value={editor.content}
                        onChange={(content) => setEditor((current) => current ? { ...current, content } : current)}
                      />
                    </Suspense>
                  ) : (
                    <ScrollArea h="52dvh" type="auto"><Code block aria-label={t('assets.previewJson')}>{editor.content}</Code></ScrollArea>
                  )}
                  <Group justify="flex-end">
                    <Button type="button" variant="subtle" onClick={requestClose}>
                      {t(editor.mode === 'preview' ? 'common.done' : 'common.cancel')}
                    </Button>
                    {editor.mode === 'edit' && (
                      <Button leftSection={<Save size={17} />} loading={saving} disabled={opening || !dirty || !valid} onClick={() => void save()}>{t('common.save')}</Button>
                    )}
                  </Group>
                </Stack>
              </Modal.Body>
            </>
          )}
        </Modal.Content>
      </Modal.Root>
    </>
  );
}
