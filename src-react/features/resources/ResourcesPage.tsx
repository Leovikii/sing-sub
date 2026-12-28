import {
  Badge, Box, Button, Center, Code, Collapse, EmptyState, Group, Loader,
  Menu, Modal, ScrollArea, SegmentedControl, Select, Stack, Switch, Text, Textarea, TextInput,
} from '@mantine/core';
import { useDebouncedValue, useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Boxes, Clock, Cloud, HardDrive, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod/mini';
import { useTranslation } from 'react-i18next';
import { createTagAllocator } from '../../../shared/node-tags';
import { nodeSetSchema, SAFE_ENTITY_NAME } from '../../../shared/schemas/editor.schema';
import type { RemoteSubscription, EntityMetadata, AssetSummary } from '../../../shared';
import { api } from '../../../src/api/endpoints';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { useSessionDraft } from '../../app/session';
import { EntityCard, EntityCardActions, EntityList } from '../../components/EntityList';
import { EntityEditorHeader } from '../../components/EntityEditorChrome';
import { UnsavedLeaveGuard } from '../../components/UnsavedLeaveGuard';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { ResourceTime } from './ResourceTime';
import { assetName as basename } from '../../components/entity-name';
import { confirmRevisionReload } from '../../components/revision-conflict';
import classes from './ResourcesPage.module.css';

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
  previewKey?: string;
  conversionError?: string;
}

function safeParseObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function RemoteSummary({ value, type }: { value: RemoteSubscription; type: ResourceType }) {
  const { t } = useTranslation();
  const info = value.subscriptionInfo;
  const period = value.intervalHours ? value.intervalHours + 'h' : t('remote.manual');
  const mb = (bytes: number) => Math.round(bytes / 1048576);
  return <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
    {type === 'node'
      ? t('remote.summary', { period, count: value.nodeCount ?? 0 })
      : t('remote.templateSummary', { period })}
    {value.lastErrorCode && <Text span inherit c="red">{' · ' + t('remote.' + value.lastErrorCode)}</Text>}
    {type === 'node' && !!value.skippedCount && ' · ' + t('remote.skip', { count: value.skippedCount })}
    {type === 'node' && info && ' · ' + mb((info.upload ?? 0) + (info.download ?? 0)) + (info.total ? '/' + mb(info.total) : '') + ' MiB'}
    {type === 'node' && !!info?.expire && ' · ' + t('remote.expires', { date: new Date(info.expire * 1000).toLocaleDateString() })}
  </Text>;
}

function initialContent(type: ResourceType) {
  return type === 'node' ? '{\n  "inbounds": [],\n  "outbounds": []\n}' : '{}';
}

function ResourceEditorModal({
  type, editor, files, saving, onPatch, onClose, onSave, onUpdate, onConvert, onReopen,
}: {
  type: ResourceType;
  editor: EditorState;
  files: AssetSummary[];
  saving: boolean;
  onPatch: (fields: Partial<EditorState> | ((current: EditorState) => EditorState)) => void;
  onClose: () => void;
  onSave: (editor: EditorState) => Promise<void>;
  onUpdate: (file: AssetSummary) => Promise<void>;
  onConvert: (editor: EditorState) => Promise<void>;
  onReopen: (file: AssetSummary) => Promise<void>;
}) {
  const { t } = useTranslation();
  const mobile = useMediaQuery('(max-width: 48em)');
  const bound = editor.metadata?.editor?.remoteSubscription;
  const remote = !!editor.remote;
  const importing = editor.paste !== undefined;
  const hours = editor.hours ?? bound?.intervalHours ?? 24;
  const prefix = editor.prefix ?? bound?.tagPrefix ?? '';
  const link = editor.url?.trim() ?? '';
  const changedUrl = link === (editor.originalUrl ?? '') ? undefined : link;
  const sourceChanged = changedUrl !== undefined || (type === 'node' && prefix !== (bound?.tagPrefix ?? ''));
  const previewKey = `${link}\0${type === 'node' ? prefix : ''}`;
  const dirty = Boolean(
    (!editor.file.isNew && remote !== !!bound) ||
    (remote && (sourceChanged || hours !== (bound?.intervalHours ?? 24))) ||
    editor.paste ||
    editor.content !== editor.originalContent || editor.note !== editor.originalNote
    || (editor.file.isNew ? editor.name !== '' : editor.name !== basename(editor.file.path)),
  );
  useSessionDraft(dirty);

  const [validatedContent] = useDebouncedValue(editor.content, 200);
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

  const name = editor.name;
  const validName = name.length <= 128 && SAFE_ENTITY_NAME.test(name);
  const nameTaken = files.some(file => (editor.file.isNew || file.path !== editor.file.path) &&
    basename(file.path).toLowerCase() === name.toLowerCase());
  const invalidUrl = !!link && !subscriptionUrl.safeParse(link).success;
  const valid = validName && !nameTaken && (remote ? !invalidUrl && !!link : editor.content === validatedContent && !jsonError && !editor.paste);
  const opening = Boolean(!editor.file.isNew && !editor.sha);

  const requestClose = () => {
    if (saving || importing) return;
    if (!dirty) return onClose();
    modals.openConfirmModal({
      title: t('common.unsavedTitle'),
      children: <Text size="sm">{t('common.unsavedMessage')}</Text>,
      labels: { confirm: t('common.discard'), cancel: t('common.cancel') },
      confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 }, centered: true, onConfirm: onClose,
    });
  };

  return (
    <>
      <UnsavedLeaveGuard dirty={dirty} message={t('common.unsavedMessage')} />
      <Modal.Root
        opened onClose={requestClose} closeOnEscape={!importing} trapFocus={!importing}
        size="xl" fullScreen={mobile} transitionProps={{ transition: 'fade', duration: 120 }}
        closeOnClickOutside={false}
      >
        <Modal.Overlay />
        <Modal.Content aria-label={`${t(titleKeyByType[type])} ${editor.name || t(editor.file.isNew ? 'assets.newFile' : 'common.untitled')}`}>
          <Box h={mobile ? '100%' : undefined} mih={0} style={{ display: 'flex', flexDirection: 'column' }}>
            <EntityEditorHeader
              mode={opening ? 'preview' : editor.mode} kind={t(titleKeyByType[type])}
              name={editor.name || t(editor.file.isNew ? 'assets.newFile' : 'common.untitled')}
              note={editor.note} nameLabel={t('common.name')} noteLabel={t('common.note')}
              closeLabel={t('common.close')}
              nameInputProps={{
                value: editor.name, disabled: saving,
                error: nameTaken ? t('assets.duplicateName') : name && !validName ? t('assets.invalidName') : null,
                onChange: (event) => onPatch({ name: event.currentTarget.value }),
              }}
              noteInputProps={{
                value: editor.note, disabled: saving,
                onChange: (event) => onPatch({ note: event.currentTarget.value }),
              }}
            />
            <Modal.Body flex={mobile ? 1 : undefined} mih={0} style={{ display: 'flex', flexDirection: 'column' }}>
              <Stack gap="md" h={mobile ? '100%' : undefined} flex={mobile ? 1 : undefined} mih={0}>
                {!editor.file.isNew && <ResourceTime value={editor.file.updatedAt} full />}
                {!opening && <Group wrap="nowrap" mih={44}>
                  <Select styles={inputStyles} flex={1} miw={0}
                    aria-label={t(type === 'node' ? 'remote.source' : 'remote.templateSource')}
                    allowDeselect={false} disabled={saving || editor.mode === 'preview'}
                    value={remote ? 'remote' : 'local'}
                    data={[
                      { value: 'local', label: t(type === 'node' ? 'remote.local' : 'remote.localTemplate') },
                      { value: 'remote', label: t(type === 'node' ? 'remote.remote' : 'remote.remoteTemplate') },
                    ]}
                    onChange={value => onPatch({ remote: value === 'remote', conversionError: undefined, preview: undefined, previewKey: undefined })} />
                  {type === 'node' && !remote && editor.mode === 'edit' && (
                    <Button h={44} variant="light" disabled={saving || editor.content !== validatedContent || !!jsonError} onClick={() => onPatch({ paste: '' })}>
                      {t('remote.paste')}
                    </Button>
                  )}
                </Group>}
                <SegmentedControl
                  fullWidth data-testid="resource-mode-control"
                  value={editor.mode}
                  disabled={opening || saving}
                  onChange={mode => {
                    if (mode === 'edit' && bound && editor.originalUrl === undefined) {
                      void onReopen(editor.file);
                    } else if (mode === 'preview' && remote && sourceChanged && editor.previewKey !== previewKey) {
                      void onConvert(editor);
                    } else {
                      onPatch({ mode: mode === 'preview' ? 'preview' : 'edit' });
                    }
                  }}
                  data={[{ value: 'edit', label: t('common.edit') }, {
                    value: 'preview', label: t('common.preview'), disabled: remote && (invalidUrl || (!link && editor.mode === 'edit')),
                  }]}
                />
                {opening || (remote && saving && editor.mode === 'preview') ? (
                  <Center h={mobile ? undefined : '52dvh'} flex={mobile ? 1 : undefined} role="status" aria-label={t('common.loading')}><Loader /></Center>
                ) : (
                  <Box key={editor.mode} className={classes.modePanel} flex={mobile ? 1 : undefined} mih={0}
                    style={{ display: 'flex', flexDirection: 'column' }}>
                    {editor.mode === 'edit' ? remote ? (
                      <Stack mih={mobile ? undefined : '52dvh'} flex={mobile ? 1 : undefined}>
                        <TextInput styles={inputStyles} type="url" autoComplete="off" aria-required
                          error={invalidUrl ? t('remote.REMOTE_URL') : !link && editor.originalUrl === null ? t('remote.REMOTE_CREDENTIAL') : undefined}
                          label={t(type === 'node' ? 'remote.url' : 'remote.templateUrl')} disabled={saving}
                          placeholder="https://"
                          value={editor.url ?? ''} onChange={event => onPatch({ url: event.currentTarget.value, conversionError: undefined, preview: undefined, previewKey: undefined })} />
                        <Switch styles={{ body: { minHeight: 44, alignItems: 'center' } }} label={t('remote.auto')} checked={!!hours} disabled={saving} mih={44}
                          onChange={event => onPatch({ hours: event.currentTarget.checked ? 24 : 0 })} />
                        <Collapse expanded={!!hours} transitionDuration={120}>
                          <Select styles={inputStyles} label={t('remote.period')} disabled={saving} value={String(hours || 24)} allowDeselect={false}
                            data={([24, 72, 168] as const).map(value => ({
                              value: String(value), label: t(value === 24 ? 'remote.daily' : value === 72 ? 'remote.threeDays' : 'remote.week'),
                            }))}
                            onChange={value => onPatch({ hours: Number(value ?? 24) as RemoteSubscription['intervalHours'] })} />
                        </Collapse>
                        {type === 'node' && (
                          <TextInput styles={inputStyles} label={t('remote.prefix')} value={prefix} maxLength={128} disabled={saving}
                            onChange={event => onPatch({ prefix: event.currentTarget.value, conversionError: undefined, preview: undefined, previewKey: undefined })} />
                        )}
                        {editor.conversionError && <Text role="alert" size="sm" c="red">{t(editor.conversionError)}</Text>}
                        {bound && <RemoteSummary value={bound} type={type} />}
                      </Stack>
                    ) : (
                      <Suspense fallback={<Center h={mobile ? undefined : '52dvh'} flex={mobile ? 1 : undefined} role="status" aria-label={t('common.loading')}><Loader /></Center>}>
                        <CodeEditor
                          ariaLabel={t('assets.jsonEditor')} value={editor.content} fullHeight={mobile}
                          onChange={(content) => onPatch({ content })}
                        />
                      </Suspense>
                    ) : (
                      <ScrollArea h={mobile ? undefined : '52dvh'} flex={mobile ? 1 : undefined} mih={0} type="auto">
                        <Code block aria-label={t('assets.previewJson')}>{remote ? editor.preview ?? editor.originalContent : editor.content}</Code>
                      </ScrollArea>
                    )}
                  </Box>
                )}
                {!remote && !opening && editor.mode === 'edit' && jsonError && editor.content === validatedContent &&
                  <Text role="alert" size="sm" c="red">{t(jsonError)}</Text>}
                <Group justify="flex-end" gap={4}>
                  {remote && bound && editor.mode === 'edit' && (
                    <Button h={44} px="xs" mr="auto" variant="light" disabled={dirty || saving} onClick={() => void onUpdate(editor.file)}>{t('remote.update')}</Button>
                  )}
                  <Button h={44} px="xs" type="button" variant="subtle" onClick={requestClose}>
                    {t(editor.mode === 'preview' ? 'common.done' : 'common.cancel')}
                  </Button>
                  {editor.mode === 'edit' && (
                    <Button h={44} px="xs" leftSection={<Save size={17} />} loading={saving} disabled={opening || !dirty || !valid} onClick={() => void onSave(editor)}>{t('common.save')}</Button>
                  )}
                </Group>
              </Stack>
            </Modal.Body>
          </Box>
        </Modal.Content>
      </Modal.Root>
      {type === 'node' && (
        <Modal opened={importing} title={t('remote.paste')} size="sm" centered
          closeButtonProps={{ 'aria-label': t('common.close'), size: 44 }}
          onClose={() => { if (!saving) onPatch({ paste: undefined, conversionError: undefined }); }}>
          <Stack>
            <Textarea data-autofocus label={t('remote.links')} rows={6} value={editor.paste ?? ''} disabled={saving}
              error={editor.conversionError ? t(editor.conversionError) : undefined}
              onChange={event => onPatch({ paste: event.currentTarget.value, conversionError: undefined })} />
            <Group justify="flex-end">
              <Button h={44} variant="subtle" disabled={saving} onClick={() => onPatch({ paste: undefined, conversionError: undefined })}>{t('common.cancel')}</Button>
              <Button h={44} loading={saving} disabled={!editor.paste?.trim() || editor.content !== validatedContent || !!jsonError}
                onClick={() => void onConvert(editor)}>{t('remote.convert')}</Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </>
  );
}

export function ResourcesPage({ type }: { type: ResourceType }) {
  const { t } = useTranslation();
  const assets = useAssetsStore((state) => state.items);
  const loaded = useAssetsStore((state) => state.loaded);
  const loading = useAssetsStore((state) => state.loading);
  const replaceAssets = useAssetsStore((state) => state.replace);
  const loadAssets = useAssetsStore((state) => state.load);
  const acceptWorkspace = useWorkspaceStore((state) => state.accept);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [refreshingPath, setRefreshingPath] = useState<string | null>(null);
  const editorRequest = useRef(0);
  const writePending = useRef(false);
  const kind = directoryByType[type];
  const files = assets[kind];
  const paths = useMemo(() => files.map(file => file.path), [files]);
  const filesByPath = useMemo(() => new Map(files.map(file => [file.path, file])), [files]);

  const refresh = useCallback(async (force = true) => {
    try {
      await loadAssets(force);
    } catch (error) {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message: t('assets.loadFailed') });
    }
  }, [loadAssets, t]);

  const reloadWorkspace = useCallback(async () => {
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
  }, [acceptWorkspace, refresh, t]);

  const saveOrder = async (nextPaths: string[]) => {
    const revision = useWorkspaceStore.getState().revision;
    if (!revision || writePending.current) return false;
    writePending.current = true;
    try {
      const result = await api.saveMetadata({ operation: 'order', kind, paths: nextPaths, expectedRevision: revision });
      if (acceptWorkspace(revision, result.revision)) {
        const latestItems = useAssetsStore.getState().items;
        const latestByPath = new Map(latestItems[kind].map(file => [file.path, file]));
        const reordered = nextPaths.flatMap((path, order) => {
          const item = latestByPath.get(path);
          return item ? [{ ...item, order }] : [];
        });
        replaceAssets({ ...latestItems, [kind]: reordered });
        return true;
      }
      await reloadWorkspace();
      return false;
    } catch (error) {
      if (isSessionInterruption(error)) return false;
      if (error instanceof ApiClientError && error.status === 409) confirmRevisionReload(t, () => void reloadWorkspace());
      else notifications.show({ color: 'red', message: t('sorting.saveFailed') });
      return false;
    } finally { writePending.current = false; }
  };

  useEffect(() => {
    if (!loaded) void refresh(false);
  }, [loaded, refresh]);
  useEffect(() => () => { editorRequest.current += 1; }, []);

  const openFile = useCallback(async (file: AssetSummary, mode: 'edit' | 'preview' = 'edit') => {
    const requestId = ++editorRequest.current;
    setEditor({ requestId, file, name: basename(file.path), note: file.note, content: '', originalContent: '', originalNote: file.note, sha: null, mode });
    try {
      const data = await api.getFile(file.path, mode === 'edit');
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
  }, [refresh, t]);

  const createFile = () => {
    const content = initialContent(type);
    setEditor({
      requestId: ++editorRequest.current,
      file: { path: `sing-sub/${kind}/untitled.json`, note: '', isNew: true },
      name: '', note: '', content, originalContent: content, originalNote: '', sha: null, mode: 'edit',
    });
  };

  const patchEditor = useCallback((fields: Partial<EditorState> | ((current: EditorState) => EditorState)) => {
    setEditor(current => {
      if (!current) return current;
      return typeof fields === 'function' ? fields(current) : { ...current, ...fields };
    });
  }, []);

  const closeEditor = useCallback(() => { editorRequest.current += 1; setEditor(null); }, []);

  const remoteError = useCallback((error: unknown) => {
    if (isSessionInterruption(error)) return;
    if (error instanceof ApiClientError && error.status === 409) {
      confirmRevisionReload(t, () => void reloadWorkspace());
      return;
    }
    const key = error instanceof ApiClientError && error.code.startsWith('REMOTE_') ? 'remote.' + error.code : 'assets.saveFailed';
    notifications.show({ color: 'red', message: t(key) });
  }, [reloadWorkspace, t]);

  const update = useCallback(async (file: AssetSummary) => {
    const revision = useWorkspaceStore.getState().revision;
    if (!revision || writePending.current) return;
    writePending.current = true;
    setSaving(true);
    setRefreshingPath(file.path);
    const currentFile = () => useAssetsStore.getState().items[kind].find(item => item.path === file.path);
    try {
      const result = await api.refreshRemote(file.path, revision);
      if (acceptWorkspace(revision, result.revision)) await refresh();
      else await reloadWorkspace();
      const latest = currentFile();
      notifications.show({ color: 'green', message: t('remote.success') });
      if (latest) {
        setEditor(current => {
          if (current?.file.path === file.path) {
            void openFile(latest);
          }
          return current;
        });
      }
    } catch (error) {
      await refresh();
      const latest = currentFile();
      if (!(error instanceof ApiClientError && latest?.remoteSubscription?.lastErrorCode === error.code)) remoteError(error);
      if (latest?.remoteSubscription) {
        setEditor(current => current?.file.path === file.path ? {
          ...current,
          file: latest,
          metadata: {
            ...current.metadata, updatedAt: latest.updatedAt,
            editor: { ...current.metadata?.editor, remoteSubscription: latest.remoteSubscription },
          },
        } : current);
      }
    } finally {
      writePending.current = false;
      setSaving(false);
      setRefreshingPath(null);
    }
  }, [acceptWorkspace, kind, openFile, refresh, reloadWorkspace, remoteError, t]);

  const convert = useCallback(async (active: EditorState) => {
    if (writePending.current) return;
    const bound = active.metadata?.editor?.remoteSubscription;
    const remote = !!active.remote;
    const prefix = active.prefix ?? bound?.tagPrefix ?? '';
    const link = active.url?.trim() ?? '';
    const changedUrl = link === (active.originalUrl ?? '') ? undefined : link;
    const previewKey = `${link}\0${type === 'node' ? prefix : ''}`;
    writePending.current = true;
    setSaving(true);
    try {
      patchEditor(remote ? { mode: 'preview', preview: undefined, previewKey: undefined, conversionError: undefined } : { conversionError: undefined });
      if (remote && type === 'template') {
        const result = await api.previewRemoteTemplate({ path: bound ? active.file.path : undefined, url: changedUrl });
        patchEditor({ preview: JSON.stringify(result.content, null, 2), previewKey });
        return;
      }
      const result = await api.previewRemote(remote
        ? { path: bound ? active.file.path : undefined, url: changedUrl, tagPrefix: prefix }
        : { rawText: active.paste });
      if (!remote) {
        const nodes = nodeSetSchema.parse(JSON.parse(active.content));
        const existing = nodes.outbounds ?? [];
        const allocateTag = createTagAllocator(existing.map(node => node.tag));
        const added = result.outbounds.map(node => ({ ...node, tag: allocateTag(node.tag) }));
        const content = JSON.stringify({ ...nodes, outbounds: [...existing, ...added] }, null, 2);
        // Leave the paste draft intact if the JSON changed during conversion.
        setEditor(current => current?.requestId === active.requestId && current.content === active.content
          ? { ...current, content, paste: undefined } : current);
        return;
      }
      const old = safeParseObject(active.originalContent);
      const content = JSON.stringify({ ...old, inbounds: Array.isArray(old.inbounds) ? old.inbounds : [], outbounds: result.outbounds }, null, 2);
      patchEditor({ preview: content, previewKey });
    } catch (error) {
      const conversionError = error instanceof ApiClientError && error.code.startsWith('REMOTE_') ? 'remote.' + error.code : undefined;
      patchEditor({ mode: 'edit', preview: undefined, previewKey: undefined, conversionError });
      if (!conversionError) remoteError(error);
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  }, [patchEditor, remoteError, type]);

  const persistResource = useCallback(async (active: EditorState) => {
    if (writePending.current) return;
    const bound = active.metadata?.editor?.remoteSubscription;
    const remote = !!active.remote;
    const hours = active.hours ?? bound?.intervalHours ?? 24;
    const prefix = active.prefix ?? bound?.tagPrefix ?? '';
    const link = active.url?.trim() ?? '';
    const changedUrl = link === (active.originalUrl ?? '') ? undefined : link;

    const expected = active.sha ?? useWorkspaceStore.getState().revision;
    if (!expected) {
      notifications.show({ color: 'red', message: t('workspace.revisionMissing') });
      return;
    }
    writePending.current = true;
    setSaving(true);
    try {
      const path = `sing-sub/${kind}/${active.name}.json`;
      const rename = !active.file.isNew && path !== active.file.path;
      const write = { path, expectedRevision: expected, oldPath: rename ? active.file.path : undefined, note: active.note };
      const content = remote ? '' : JSON.stringify(JSON.parse(active.content), null, 2);
      const result = remote
        ? await api.bindRemote({
          ...write,
          createOnly: active.file.isNew,
          intervalHours: hours,
          ...(type === 'node' ? { tagPrefix: prefix } : {}),
          url: changedUrl,
        })
        : bound
          ? await api.detachRemote({ ...write, content })
          : await api.putFile({
            metadata: { note: active.note, editor: active.metadata?.editor },
            path, content, expectedRevision: expected,
            sha: rename ? null : active.sha,
            oldPath: rename ? active.file.path : undefined,
          });
      const accepted = acceptWorkspace(expected, result.revision, result.state);
      if (editorRequest.current === active.requestId) closeEditor();
      notifications.show({ color: 'green', message: t('assets.saved') });
      if (accepted) await refresh();
      else await reloadWorkspace();
    } catch (error) {
      if (isSessionInterruption(error)) return;
      if (error instanceof ApiClientError && error.code === 'ASSET_ALREADY_EXISTS') {
        notifications.show({ color: 'red', message: t('assets.duplicateName') });
      } else if (error instanceof ApiClientError && error.status === 409) {
        confirmRevisionReload(t, () => active.file.isNew ? void reloadWorkspace() : void openFile(active.file));
      } else {
        remoteError(error);
      }
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  }, [acceptWorkspace, closeEditor, kind, openFile, refresh, reloadWorkspace, remoteError, t, type]);

  const save = useCallback(async (active: EditorState) => {
    if (writePending.current) return;
    const bound = active.metadata?.editor?.remoteSubscription;
    if (active.remote && !bound) {
      const edited = active.originalContent !== active.content;
      const old = safeParseObject(active.originalContent);
      const hasExisting = type === 'node'
        ? Boolean((Array.isArray(old.outbounds) && old.outbounds.length) || active.originalContent.trim().startsWith('[') || 'tag' in old)
        : Object.keys(old).length > 0;
      if (edited || hasExisting) {
        modals.openConfirmModal({
          title: t(type === 'node' ? 'remote.remote' : 'remote.remoteTemplate'),
          children: <Text>{t(type === 'node' ? 'remote.overwrite' : 'remote.templateOverwrite')}</Text>,
          labels: { confirm: t('remote.confirm'), cancel: t('common.cancel') },
          confirmProps: { h: 44 }, cancelProps: { h: 44 }, centered: true,
          onConfirm: () => void persistResource(active),
        });
        return;
      }
    }
    await persistResource(active);
  }, [persistResource, t, type]);

  const remove = (file: AssetSummary) => modals.openConfirmModal({
    title: t('assets.deleteTitle'),
    children: <Text size="sm">{t('assets.deleteConfirm', { name: basename(file.path) })}</Text>,
    labels: { confirm: t('common.delete'), cancel: t('common.cancel') },
    confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 }, centered: true,
    onConfirm: async () => {
      const expected = useWorkspaceStore.getState().revision;
      if (!expected || writePending.current) return;
      writePending.current = true;
      setSaving(true);
      try {
        const result = await api.deleteFile(file.path, expected);
        const accepted = acceptWorkspace(expected, result.revision, result.state);
        notifications.show({ color: 'green', message: t('assets.deleted') });
        if (accepted) await refresh();
        else await reloadWorkspace();
      } catch (error) {
        if (isSessionInterruption(error)) return;
        if (error instanceof ApiClientError && error.status === 409) {
          confirmRevisionReload(t, () => void reloadWorkspace());
        } else {
          notifications.show({ color: 'red', message: t('workspace.deleteFailed', { paths: file.path }) });
        }
      } finally {
        writePending.current = false;
        setSaving(false);
      }
    },
  });

  return (
    <>
      <EntityList items={paths} onSave={saveOrder}
        actions={<Button h={44} leftSection={<Plus size={17} />} onClick={createFile}>{t('common.add')}</Button>}
        empty={loading && !loaded ? <Center py={80}><Loader /></Center> : <EmptyState icon={<Boxes />} title={t(emptyKeyByType[type])} variant="light" color="brand">
          {type === 'template' && <EmptyState.Actions><Button h={44} onClick={createFile}>{t('assets.newFile')}</Button></EmptyState.Actions>}
        </EmptyState>}>
        {path => {
          const file = filesByPath.get(path)!;
          const name = basename(file.path);
          const hasRemoteError = file.remoteSubscription?.lastStatus === 'error' || !!file.remoteSubscription?.lastErrorCode;
          return <EntityCard id={file.path} name={name} note={file.note}
            onPreview={() => void openFile(file, 'preview')} previewLabel={t('assets.previewFile', { name })}
            actions={<EntityCardActions onEdit={() => void openFile(file)}>
              {file.remoteSubscription && (
                <Menu.Item mih={44} disabled={saving}
                  leftSection={<RefreshCw size={16} className={refreshingPath === file.path ? classes.spinning : undefined} />}
                  onClick={() => void update(file)}>
                  {t('remote.update')}
                </Menu.Item>
              )}
              <Menu.Item mih={44} color="red" leftSection={<Trash2 size={16} />} onClick={() => remove(file)}>{t('assets.removeFile')}</Menu.Item>
            </EntityCardActions>}
            footer={<Group gap="xs" c="dimmed" wrap="wrap">
              <Group gap={4} wrap="nowrap">
                {file.remoteSubscription ? <Cloud size={15} aria-hidden /> : <HardDrive size={15} aria-hidden />}
                <Text size="xs">{t(file.remoteSubscription ? 'remote.remoteType' : 'remote.localType')}</Text>
              </Group>
              <Group gap={4} wrap="nowrap">
                <Clock size={15} aria-hidden />
                <ResourceTime value={file.updatedAt} compact />
              </Group>
              {hasRemoteError && <Badge size="xs" color="red" variant="light" tt="none">{t('remote.errorBadge')}</Badge>}
            </Group>} />;
        }}
      </EntityList>

      {editor && (
        <ResourceEditorModal
          type={type}
          editor={editor}
          files={files}
          saving={saving}
          onPatch={patchEditor}
          onClose={closeEditor}
          onSave={save}
          onUpdate={update}
          onConvert={convert}
          onReopen={(file) => openFile(file)}
        />
      )}
    </>
  );
}
