import {
  ActionIcon, Button, Center, Code, EmptyState, Group, Loader,
  Menu, Modal, ScrollArea, SegmentedControl, Stack, Text, Tooltip,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Boxes, MoreHorizontal, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EntityMetadata, AssetSummary, StateData } from '../../../shared';
import { api } from '../../../src/api/endpoints';
import { ApiClientError } from '../../../src/api/client';
import { useSessionStore } from '../../stores/session';
import { EntityCard, EntityList } from '../../components/EntityList';
import { LegacyOrderImport } from '../../components/LegacyOrderImport';
import { EntityEditorHeader } from '../../components/EntityEditorChrome';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { ResourceTime } from './ResourceTime';
import { useResourceClock } from './use-resource-clock';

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
  const now = useResourceClock();
  const { t } = useTranslation();
  const mobile = useMediaQuery('(max-width: 48em)');
  const assets = useAssetsStore((state) => state.items);
  const loaded = useAssetsStore((state) => state.loaded);
  const loading = useAssetsStore((state) => state.loading);
  const replaceAssets = useAssetsStore((state) => state.replace);
  const setAssetsLoading = useAssetsStore((state) => state.setLoading);
  const revision = useWorkspaceStore((state) => state.revision);
  const workspaceState = useWorkspaceStore((state) => state.state);
  const replaceWorkspace = useWorkspaceStore((state) => state.replace);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const files = assets[directoryByType[type]];
  const userLogin = useSessionStore(state => state.settings?.userLogin ?? '');
  const paths = files.map(file => file.path);
  const saveOrder = async (paths: string[]) => {
    if (!revision) return false;
    try {
      const result = await api.saveMetadata({ operation: 'order', kind: directoryByType[type], paths, expectedRevision: revision });
      replaceWorkspace(workspaceState, result.revision);
      replaceAssets({ ...assets, [directoryByType[type]]: paths.map((path, order) => ({ ...files.find(file => file.path === path)!, order })) });
      return true;
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) modals.openConfirmModal({
        title: t('common.conflictTitle'), children: <Text size="sm">{t('common.conflictMessage')}</Text>,
        labels: { confirm: t('common.reload'), cancel: t('common.cancel') },
        onConfirm: async () => { const state = await api.getState(); replaceWorkspace(state.state, state.revision); await refresh(); },
      });
      else notifications.show({ color: 'red', message: t('sorting.saveFailed') });
      return false;
    }
  };

  const refresh = useCallback(async () => {
    setAssetsLoading(true);
    try {
      replaceAssets(await api.getAssets());
    } catch {
      setAssetsLoading(false);
      notifications.show({ color: 'red', message: t('assets.loadFailed') });
    }
  }, [replaceAssets, setAssetsLoading, t]);

  useEffect(() => {
    if (!loaded) void refresh();
  }, [loaded, refresh]);

  const openFile = async (file: AssetSummary, mode: 'edit' | 'preview' = 'edit') => {
    setEditor({ file, name: basename(file.path), note: file.note, content: '', originalContent: '', originalNote: file.note, sha: null, mode });
    try {
      const data = await api.getFile(file.path);
      const note = data.metadata?.note ?? file.note;
      setEditor((current) => current?.file.path === file.path ? {
        ...current, metadata: data.metadata, content: data.content, originalContent: data.content, note, originalNote: note, sha: data.sha,
      } : current);
    } catch (error) {
      setEditor(null);
      if (error instanceof ApiClientError && error.status === 404) void refresh();
      notifications.show({ color: 'red', message: t('assets.loadFailed') });
    }
  };

  const createFile = () => {
    const content = initialContent();
    setEditor({
      file: { path: `sing-sub/${directoryByType[type]}/untitled.json`, note: '', isNew: true },
      name: '', note: '', content, originalContent: content, originalNote: '', sha: null, mode: 'edit',
    });
  };

  const dirty = Boolean(editor && (
    editor.content !== editor.originalContent || editor.note !== editor.originalNote
    || (editor.file.isNew ? editor.name !== '' : editor.name !== basename(editor.file.path))
  ));
  const valid = useMemo(() => {
    if (!editor || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(editor.name)) return false;
    try { JSON.parse(editor.content); return true; } catch { return false; }
  }, [editor]);

  const closeEditor = () => setEditor(null);
  const requestClose = () => {
    if (!dirty) return closeEditor();
    modals.openConfirmModal({
      title: t('common.unsavedTitle'),
      children: <Text size="sm">{t('common.unsavedMessage')}</Text>,
      labels: { confirm: t('common.discard'), cancel: t('common.cancel') },
      confirmProps: { color: 'red' }, centered: true, onConfirm: closeEditor,
    });
  };

  const save = async () => {
    if (!editor || !valid) return;
    if (!revision && !editor.sha) {
      notifications.show({ color: 'red', message: t('workspace.revisionMissing') });
      return;
    }
    setSaving(true);
    try {
      const document = JSON.parse(editor.content) as Record<string, unknown>;
      const content = JSON.stringify(document, null, 2);
      const path = `sing-sub/${directoryByType[type]}/${editor.name}.json`;
      const rename = !editor.file.isNew && path !== editor.file.path;
      const result = await api.putFile({
        metadata: { note: editor.note, editor: editor.metadata?.editor },
        path, content, expectedRevision: editor.sha ?? revision as string,
        sha: rename ? null : editor.sha,
        oldPath: rename ? editor.file.path : undefined,
        message: `${editor.file.isNew ? 'Create' : rename ? 'Rename' : 'Update'} ${editor.name}.json`,
      });
      replaceWorkspace(workspaceState, result.revision);
      await refresh();
      closeEditor();
      notifications.show({ color: result.warning ? 'yellow' : 'green', message: result.warning ?? t('assets.saved') });
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        modals.openConfirmModal({
          title: t('common.conflictTitle'),
          children: <Text size="sm">{t('common.conflictMessage')}</Text>,
          labels: { confirm: t('common.reload'), cancel: t('common.cancel') },
          onConfirm: () => editor && void openFile(editor.file),
        });
      } else {
        notifications.show({ color: 'red', message: t('assets.saveFailed') });
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = (file: AssetSummary) => modals.openConfirmModal({
    title: t('assets.deleteTitle'),
    children: <Text size="sm">{t('assets.deleteConfirm', { name: basename(file.path) })}</Text>,
    labels: { confirm: t('common.delete'), cancel: t('common.cancel') },
    confirmProps: { color: 'red' }, centered: true,
    onConfirm: async () => {
      if (!revision) return;
      try {
        const deleted = await api.deleteFile(file.path, revision);
        let nextRevision = deleted.revision;
        const nextState: StateData | null = workspaceState ? structuredClone(workspaceState) : null;
        if (nextState) {
          let changed = false;
          for (const profile of nextState.profiles) {
            if (type === 'node' && profile.nodesPath === file.path) { profile.nodesPath = ''; changed = true; }
            if (type === 'template' && profile.templateUrl === file.path) { profile.templateUrl = ''; changed = true; }
          }
          if (changed) nextRevision = (await api.saveState(nextState, nextRevision)).revision;
        }
        replaceWorkspace(nextState, nextRevision);
        await refresh();
        notifications.show({ color: 'green', message: t('common.delete') });
      } catch {
        notifications.show({ color: 'red', message: t('workspace.deleteFailed', { paths: file.path }) });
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
          const file = files.find(item => item.path === path)!;
          return <EntityCard id={file.path} name={basename(file.path)} note={file.note}
            onPreview={() => void openFile(file, 'preview')} previewLabel={t('assets.previewFile', { name: basename(file.path) })}
            actions={<>
              <Tooltip label={t('common.edit')}><ActionIcon size={44} variant="subtle" aria-label={t('common.edit')} onClick={() => void openFile(file)}><Pencil size={18} /></ActionIcon></Tooltip>
              <Menu position="bottom-end" shadow="md" transitionProps={{ transition: 'pop', duration: 120 }}>
                <Menu.Target><ActionIcon size={44} variant="subtle" aria-label={t('common.moreActions')}><MoreHorizontal size={18} /></ActionIcon></Menu.Target>
                <Menu.Dropdown><Menu.Item color="red" leftSection={<Trash2 size={16} />} onClick={() => remove(file)}>{t('assets.removeFile')}</Menu.Item></Menu.Dropdown>
              </Menu>
            </>}
            footer={<ResourceTime value={file.updatedAt} now={now} compact />} />;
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
                mode={editor.mode} kind={t(titleKeyByType[type])}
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
                  {!editor.file.isNew && <ResourceTime value={editor.file.updatedAt} now={now} full />}
                  <SegmentedControl
                    fullWidth data-testid="resource-mode-control"
                    value={editor.mode}
                    onChange={(mode) => setEditor({ ...editor, mode: mode as 'edit' | 'preview' })}
                    data={[{ value: 'edit', label: t('common.edit') }, { value: 'preview', label: t('common.preview') }]}
                  />
                  {editor.mode === 'edit' ? (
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
                      <Button leftSection={<Save size={17} />} loading={saving} disabled={!dirty || !valid} onClick={() => void save()}>{t('common.save')}</Button>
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
