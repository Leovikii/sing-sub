import {
  Badge, Box, Button, Center, Code, Collapse, EmptyState, Group, Loader,
  Modal, ScrollArea, SegmentedControl, Select, Stack, Switch, Text, TextInput, Tooltip,
} from '@mantine/core';
import { useDebouncedValue, useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { Boxes, Clock, Cloud, HardDrive, Plus, RefreshCw } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod/mini';
import { useTranslation } from 'react-i18next';
import { createTagAllocator } from '../../../shared/node-tags';
import { nodeSetSchema, SAFE_ENTITY_NAME } from '../../../shared/schemas/editor.schema';
import type { RemoteSubscription, EntityMetadata, AssetSummary } from '../../../shared';
import { api } from '../../../src/api/endpoints';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { EntityCard, EntityCardActions, EntityList } from '../../components/EntityList';
import { EntityEditorHeader } from '../../components/EntityEditorChrome';
import { editorScrollStyles, useEditorSize } from '../../components/useEditorSize';
import { WorkflowModal } from '../../components/WorkflowModal';
import type { DialogStep } from '../../components/dialog-step';
import { AssetNotice } from '../../components/AssetNotice';
import { useAssetsStore } from '../../stores/assets';
import { useWorkspaceStore } from '../../stores/workspace';
import { ResourceTime } from './ResourceTime';
import { assetName as basename } from '../../components/entity-name';
import { confirmRevisionReload } from '../../components/revision-conflict';
import classes from '../../components/EntityEditorChrome.module.css';

const subscriptionUrl = z.url({ protocol: /^https$/ }).check(z.maxLength(8192));
const inputStyles = { input: { minHeight: 'var(--field)' }, option: { minHeight: 'var(--field)' } };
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
  failed?: boolean;
  reading?: boolean;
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
  lastPeriod?: RemoteSubscription['intervalHours'];
  hours?: RemoteSubscription['intervalHours'];
  paste?: string;
  preview?: string;
  previewKey?: string;
  conversionError?: string;
}

function safeParseObject(raw: string) {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function remoteFields(editor: EditorState) {
  const opening = !editor.file.isNew && !editor.sha;
  const bound = opening ? editor.file.remoteSubscription : editor.metadata?.editor?.remoteSubscription;
  const remote = opening ? !!bound : !!editor.remote;
  const prefix = editor.prefix ?? bound?.tagPrefix ?? '';
  const hours = editor.hours ?? bound?.intervalHours ?? 24;
  const link = editor.url?.trim() ?? '';
  const changedUrl = link === (editor.originalUrl ?? '') ? undefined : link;
  return { opening, bound, remote, prefix, hours, link, changedUrl };
}

function RemoteSummary({ value, type }: { value: RemoteSubscription; type: ResourceType }) {
  const { t, i18n } = useTranslation();
  const info = value.subscriptionInfo;
  const period = value.intervalHours ? value.intervalHours + 'h' : t('remote.manual');
  const mb = (bytes: number) => Math.round(bytes / 1048576);
  return <Group gap="xs" fz="sm" c="dimmed" style={{ overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
    <span>{type === 'node'
      ? t('remote.summary', { period, count: value.nodeCount ?? 0 })
      : t('remote.templateSummary', { period })}</span>
    {value.lastErrorCode && <Text span inherit c="red">{t('remote.' + value.lastErrorCode)}</Text>}
    {type === 'node' && !!value.skippedCount && <span>{t('remote.skip', { count: value.skippedCount })}</span>}
    {type === 'node' && info && <span>{mb((info.upload ?? 0) + (info.download ?? 0))}{info.total ? '/' + mb(info.total) : ''} MiB</span>}
    {type === 'node' && !!info?.expire && <span>{t('remote.expires', { date: new Date(info.expire * 1000).toLocaleDateString(i18n.language) })}</span>}
  </Group>;
}

function initialContent(type: ResourceType) {
  return type === 'node' ? '{\n  "inbounds": [],\n  "outbounds": []\n}' : '{}';
}

function ResourceEditorModal({
  type, editor, files, step, saving, onPatch, onClose, onSave, onUpdate, onConvert, onReopen,
}: {
  type: ResourceType;
  editor: EditorState;
  files: AssetSummary[];
  step?: DialogStep;
  saving: boolean;
  onPatch: (fields: Partial<EditorState>) => void;
  onClose: () => void;
  onSave: (editor: EditorState) => Promise<void>;
  onUpdate: (file: AssetSummary) => Promise<void>;
  onConvert: (editor: EditorState) => Promise<void>;
  onReopen: (file: AssetSummary) => Promise<void>;
}) {
  const { t } = useTranslation();
  const mobile = useMediaQuery('(width < 48em)');
  const size = useEditorSize(mobile);
  const offline = useWorkspaceStore(s => s.offline);
  const { opening, bound, remote, prefix, hours, link, changedUrl } = remoteFields(editor);
  const importing = editor.paste !== undefined;
  const sourceChanged = changedUrl !== undefined || (type === 'node' && prefix !== (bound?.tagPrefix ?? ''));
  const previewKey = `${link}\0${type === 'node' ? prefix : ''}`;
  const dirty = !opening && Boolean(
    (!editor.file.isNew && remote !== !!bound) ||
    (remote && (sourceChanged || hours !== (bound?.intervalHours ?? 24))) ||
    editor.paste ||
    editor.content !== editor.originalContent || editor.note !== editor.originalNote
    || (editor.file.isNew ? editor.name !== '' : editor.name !== basename(editor.file.path)),
  );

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
  const [localEditor, setLocalEditor] = useState(editor.mode === 'edit');
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!opening || editor.failed) return;
    const timer = setTimeout(() => setSlow(true), 150);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [opening, editor.failed]);

  const cancelPaste = () => onPatch({ paste: undefined, conversionError: undefined });
  const loading = <Center h={remote ? 120 : '52dvh'} flex="1 1 auto" mih={0}>
    {(!opening || slow) && <Loader role="status" aria-label={t('common.loading')} />}
  </Center>;

  return (
    <WorkflowModal draft={editor} dirty={dirty} busy={saving} mobile={mobile} onClose={onClose} step={step} onCancel={importing ? cancelPaste : undefined}
      title={`${t(titleKeyByType[type])} ${editor.name || t(editor.file.isNew ? 'assets.newFile' : 'common.untitled')}`}>
      {(footer) => (
          <Box h={size.height} mah={size.maxHeight} mih={0} style={{ display: 'flex', flexDirection: 'column' }}>
            <EntityEditorHeader
              mode={editor.mode} kind={t(titleKeyByType[type])}
              name={editor.name || t(editor.file.isNew ? 'assets.newFile' : 'common.untitled')}
              note={editor.note} nameLabel={t('common.name')} noteLabel={t('common.note')}
              closeLabel={t('common.close')}
              nameInputProps={{
                value: editor.name, disabled: opening || saving || importing,
                error: nameTaken ? t('assets.duplicateName') : name && !validName ? t('assets.invalidName') : null,
                onChange: (event) => onPatch({ name: event.currentTarget.value }),
              }}
              noteInputProps={{
                value: editor.note, disabled: opening || saving || importing,
                onChange: (event) => onPatch({ note: event.currentTarget.value }),
              }}
            />
            <Modal.Body flex="1 1 auto" mih={0} style={{ display: 'flex', flexDirection: 'column' }}>
              <Stack gap="md" flex="1 1 auto" mih={0}>
                {!editor.file.isNew && <ResourceTime value={editor.file.updatedAt} full />}
                <Group wrap="nowrap" mih="var(--field)">
                  <Select styles={inputStyles} flex={1} miw={0}
                    aria-label={t(type === 'node' ? 'remote.source' : 'remote.templateSource')}
                    allowDeselect={false} disabled={opening || importing || saving || editor.mode === 'preview'}
                    value={remote ? 'remote' : 'local'}
                    data={[
                      { value: 'local', label: t(type === 'node' ? 'remote.local' : 'remote.localTemplate') },
                      { value: 'remote', label: t(type === 'node' ? 'remote.remote' : 'remote.remoteTemplate') },
                    ]}
                    onChange={value => onPatch({ remote: value === 'remote', conversionError: undefined, preview: undefined, previewKey: undefined })} />
                  {type === 'node' && !remote && editor.mode === 'edit' && (
                    <Button variant="light" disabled={opening || importing || saving || editor.content !== validatedContent || !!jsonError} onClick={() => onPatch({ paste: '' })}>
                      {t('remote.paste')}
                    </Button>
                  )}
                </Group>
                <SegmentedControl style={{ flexShrink: 0 }}
                  fullWidth data-testid="resource-mode-control"
                  value={editor.mode}
                  disabled={opening || importing || editor.reading || saving}
                  onChange={mode => {
                    if (mode === 'edit') setLocalEditor(true);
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
                {opening && !(remote && editor.mode === 'edit') ? loading : (
                  <Box className={classes.modePanel} flex="1 1 auto" mih={0}
                    style={{ display: 'flex', flexDirection: 'column' }}>
                    {editor.mode === 'edit' && remote && (
                      <Stack mih={0} aria-busy={opening} style={{ overflowY: 'auto', position: 'relative' }}>
                        {slow && opening && <Box role="status" aria-label={t('common.loading')} pos="absolute" inset={0}
                          style={{ background: 'var(--mantine-color-body)', zIndex: 1 }}>
                          <Stack>{Array.from({ length: (hours ? 3 : 2) + Number(type === 'node') }, (_, i) =>
                            <Box key={i} h="var(--field)" bg="var(--mantine-color-default-hover)" />)}</Stack>
                        </Box>}
                        <TextInput styles={inputStyles} type="url" autoComplete="off" aria-required
                          error={invalidUrl ? t('remote.REMOTE_URL') : !link && editor.originalUrl === null ? t('remote.REMOTE_CREDENTIAL') : undefined}
                          label={t(type === 'node' ? 'remote.url' : 'remote.templateUrl')} disabled={opening || saving}
                          placeholder="https://"
                          value={editor.url ?? ''} onChange={event => onPatch({ url: event.currentTarget.value, conversionError: undefined, preview: undefined, previewKey: undefined })} />
                        <Switch styles={{ body: { minHeight: 'var(--field)', alignItems: 'center' } }} label={t('remote.auto')} checked={!!hours} disabled={opening || saving} mih="var(--field)"
                          onChange={event => onPatch(event.currentTarget.checked ? { hours: editor.lastPeriod ?? 24 } : { hours: 0, lastPeriod: hours })} />
                        <Collapse expanded={!!hours} transitionDuration={120}>
                          <Select styles={inputStyles} label={t('remote.period')} disabled={opening || saving} value={String(hours || 24)} allowDeselect={false}
                            data={([24, 72, 168] as const).map(value => ({
                              value: String(value), label: t(value === 24 ? 'remote.daily' : value === 72 ? 'remote.threeDays' : 'remote.week'),
                            }))}
                            onChange={value => onPatch({ hours: Number(value ?? 24) as RemoteSubscription['intervalHours'] })} />
                        </Collapse>
                        {type === 'node' && (
                          <TextInput styles={inputStyles} label={t('remote.prefix')} value={prefix} maxLength={128} disabled={opening || saving}
                            onChange={event => onPatch({ prefix: event.currentTarget.value, conversionError: undefined, preview: undefined, previewKey: undefined })} />
                        )}
                        {editor.conversionError && <Text role="alert" size="sm" c="red">{t(editor.conversionError)}</Text>}
                        {bound && <RemoteSummary value={bound} type={type} />}
                      </Stack>
                    )}
                    {!remote && localEditor && <div style={{ display: editor.mode === 'edit' ? 'contents' : 'none' }}>
                      <Suspense fallback={loading}>
                        <CodeEditor ariaLabel={t('assets.jsonEditor')} value={editor.content} fullHeight={mobile}
                          paste={editor.paste === undefined ? undefined : {
                            value: editor.paste, error: editor.conversionError,
                            change: paste => onPatch({ paste, conversionError: undefined }),
                          }}
                          onChange={content => onPatch({ content })}
                        />
                      </Suspense>
                    </div>}
                    {editor.mode === 'preview' && (
                      <ScrollArea {...size.viewport('preview')} styles={editorScrollStyles} flex="1 1 auto" mih={0} type="auto">
                        <Code block aria-label={t('assets.previewJson')}>{remote ? editor.preview ?? editor.originalContent : editor.content}</Code>
                      </ScrollArea>
                    )}
                  </Box>
                )}
                {!remote && !opening && editor.mode === 'edit' && jsonError && editor.content === validatedContent &&
                  <Text role="alert" size="sm" c="red">{t(jsonError)}</Text>}
                {footer(importing ? {
                  label: t('remote.convert'), compact: true, disabled: !editor.paste?.trim() || editor.content !== validatedContent || !!jsonError,
                  apply: () => void onConvert(editor),
                } : editor.failed ? {
                  label: t('common.retry'), compact: true, apply: () => void onReopen(editor.file), extra: <Text size="sm">{t('assets.loadFailed')}</Text>,
                } : {
                  disabled: offline || opening || !dirty || !valid,
                  apply: () => void onSave(editor),
                  extra: editor.reading || (saving && remote) ? <Loader size="sm" role="status" aria-label={t('common.loading')} />
                    : remote && bound && editor.mode === 'edit' ?
                      <Button px="xs" variant="light" disabled={opening || offline || dirty || saving} onClick={() => void onUpdate(editor.file)}>{t('remote.update')}</Button>
                    : type === 'template' && bound && !remote && <Text size="sm">{t('remote.detachTemplate')}</Text>,
                })}
              </Stack>
            </Modal.Body>
          </Box>
      )}
    </WorkflowModal>
  );
}

export function ResourcesPage({ type }: { type: ResourceType }) {
  const { t } = useTranslation();
  const assets = useAssetsStore((state) => state.items);
  const loaded = useAssetsStore((state) => state.loaded);
  const failed = useAssetsStore(state => state.failed);
  const offline = useWorkspaceStore(s => s.offline);
  const batch = useAssetsStore(state => state.batch);
  const [step, setStep] = useState<DialogStep>();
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
    await loadAssets(force).catch(() => undefined);
  }, [loadAssets]);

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

  const openFile = useCallback(async (file: AssetSummary, mode: 'edit' | 'preview' = 'edit', reload = false) => {
    const requestId = ++editorRequest.current;
    if (reload) setEditor(current => current && { ...current, reading: true, failed: false });
    else setEditor({ requestId, file, name: basename(file.path), note: file.note, content: '', originalContent: '', originalNote: file.note, sha: null, mode });
    try {
      const data = await api.getFile(file.path, mode === 'edit');
      const note = data.metadata?.note ?? file.note;
      if (editorRequest.current !== requestId) return;
      setEditor({
        requestId, file, mode, name: basename(file.path), url: data.remoteUrl ?? '', originalUrl: data.remoteUrl,
        remote: !!data.metadata?.editor?.remoteSubscription, metadata: data.metadata, content: data.content, originalContent: data.content, note, originalNote: note, sha: data.sha,
      });
    } catch (error) {
      if (editorRequest.current !== requestId) return;
      setEditor(current => current && { ...current, requestId, reading: false, failed: !current.sha });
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

  const patchEditor = useCallback((fields: Partial<EditorState>) => {
    setEditor(current => current && { ...current, ...fields });
  }, []);

  const closeEditor = useCallback(() => { editorRequest.current += 1; setEditor(null); }, []);

  const conflict = useCallback((reload: () => void) => {
    if (!editor) return confirmRevisionReload(t, reload);
    setStep({
      body: t('common.reloadLoss'), confirm: t('common.reload'),
      cancel: () => setStep(undefined), apply: () => { setStep(undefined); reload(); },
    });
  }, [editor, t]);

  const remoteError = useCallback((error: unknown) => {
    if (isSessionInterruption(error)) return;
    if (error instanceof ApiClientError && error.status === 409) {
      conflict(() => void reloadWorkspace());
      return;
    }
    const key = error instanceof ApiClientError && error.code.startsWith('REMOTE_') ? 'remote.' + error.code : 'assets.saveFailed';
    notifications.show({ color: 'red', message: t(key) });
  }, [conflict, reloadWorkspace, t]);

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
      if (latest && editor?.file.path === file.path) await openFile(latest, 'edit', true);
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
  }, [acceptWorkspace, editor, kind, openFile, refresh, reloadWorkspace, remoteError, t]);

  const convert = useCallback(async (active: EditorState) => {
    if (writePending.current) return;
    const { bound, remote, prefix, link, changedUrl } = remoteFields(active);
    const previewKey = `${link}\0${type === 'node' ? prefix : ''}`;
    writePending.current = true;
    setSaving(true);
    try {
      patchEditor({ conversionError: undefined });
      if (remote && type === 'template') {
        const result = await api.previewRemoteTemplate({ path: bound ? active.file.path : undefined, url: changedUrl });
        patchEditor({ mode: 'preview', preview: JSON.stringify(result.content, null, 2), previewKey });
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
      const old = safeParseObject(active.originalContent) ?? {};
      const content = JSON.stringify({ ...old, inbounds: Array.isArray(old.inbounds) ? old.inbounds : [], outbounds: result.outbounds }, null, 2);
      patchEditor({ mode: 'preview', preview: content, previewKey });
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
    const { bound, remote, prefix, hours, changedUrl } = remoteFields(active);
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
      if (editorRequest.current === active.requestId) { setStep(undefined); closeEditor(); }
      notifications.show({ color: 'green', message: t('assets.saved') });
      if (accepted) await refresh();
      else await reloadWorkspace();
    } catch (error) {
      if (isSessionInterruption(error)) return;
      if (error instanceof ApiClientError && error.code === 'ASSET_ALREADY_EXISTS') {
        notifications.show({ color: 'red', message: t('assets.duplicateName') });
      } else if (error instanceof ApiClientError && error.status === 409) {
        conflict(() => {
          setSaving(true);
          void (active.file.isNew ? reloadWorkspace() : openFile(active.file, 'edit', true)).finally(() => setSaving(false));
        });
      } else {
        remoteError(error);
      }
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  }, [acceptWorkspace, closeEditor, conflict, kind, openFile, refresh, reloadWorkspace, remoteError, t, type]);

  const save = useCallback(async (active: EditorState) => {
    if (writePending.current) return;
    const bound = active.metadata?.editor?.remoteSubscription;
    if (active.remote && (!bound || active.content !== active.originalContent)) {
      const old = safeParseObject(active.originalContent);
      const next = safeParseObject(active.content);
      const edited = active.originalContent !== active.content;
      // Binding keeps the server's inbounds, not unsaved local edits.
      const local = ({ outbounds: _, ...rest }: Record<string, unknown>) => JSON.stringify(rest);
      if (edited && (bound || !next || !old || type === 'node' &&
        (!nodeSetSchema.safeParse(next).success || local(old) !== local(next)))) {
        notifications.show({ color: 'yellow', message: t('remote.saveLocal') });
        return;
      }
      const replaces = [old, next].some(value => !value || (type === 'node'
        ? !!(Array.isArray(value.outbounds) && value.outbounds.length) || 'tag' in value
        : Object.keys(value).length > 0));
      if (!bound && replaces) {
        setStep({
          body: t(type === 'node' ? 'remote.overwrite' : 'remote.templateOverwrite'),
          confirm: t('common.replace'), cancel: () => setStep(undefined),
          apply: () => void persistResource(active),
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
    confirmProps: { color: 'red' }, cancelProps: { 'data-autofocus': true }, centered: true,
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

  const updateAll = async () => {
    const revision = useWorkspaceStore.getState().revision;
    if (!revision || writePending.current || useAssetsStore.getState().batch) return;
    useAssetsStore.setState({ batch: kind });
    writePending.current = true;
    try {
      const { revision: next, summary } = await api.refreshAll(kind, revision);
      if (acceptWorkspace(revision, next)) await refresh();
      else await reloadWorkspace();
      const { failed, deferred, updated, total } = summary;
      const message = !failed && !deferred && !updated ? t('remote.current')
        : failed === total ? t('remote.allFailed', { count: failed })
        : t('remote.result', { ...summary });
      notifications.show({
        color: failed && failed === total ? 'red' : failed || deferred ? 'yellow' : 'green',
        message: [t(titleKeyByType[type]), message, failed ? t('remote.check') : '', deferred ? t('remote.later') : ''].filter(Boolean).join(' '),
        autoClose: failed || deferred ? 5000 : 3000,
      });
    } catch (error) {
      remoteError(error);
    } finally {
      writePending.current = false;
      useAssetsStore.setState({ batch: undefined });
    }
  };

  const hasRemote = files.some(file => file.remoteSubscription);
  return (
    <>
      <AssetNotice />
      <EntityList locked={saving || !!batch} compactActions={hasRemote && files.length > 1} items={paths} onSave={saveOrder}
        actions={<>
          {hasRemote && <Button variant="default" leftSection={<RefreshCw size={17} />}
            disabled={offline || saving || !!batch || failed} loading={batch === kind} onClick={updateAll}>{t('remote.updateAll')}</Button>}
          <Tooltip label={t('common.add')} disabled={!hasRemote || files.length < 2}>
            <Button aria-label={t('common.add')} data-compact disabled={saving || !!batch || !loaded}
              leftSection={<Plus size={17} />} onClick={createFile}>{t('common.add')}</Button>
          </Tooltip>
        </>}
        empty={!loaded ? loading && <Center py={80}><Loader /></Center> :
          <EmptyState icon={<Boxes />} title={t(emptyKeyByType[type])} variant="light" color="brand" />}>
        {path => {
          const file = filesByPath.get(path)!;
          const name = basename(file.path);
          const hasRemoteError = file.remoteSubscription?.lastStatus === 'error' || !!file.remoteSubscription?.lastErrorCode;
          return <EntityCard id={file.path} name={name} note={file.note}
            onPreview={() => void openFile(file, 'preview')} previewLabel={t('assets.previewFile', { name })}
            actions={<EntityCardActions onEdit={() => void openFile(file)} onRemove={() => remove(file)}
              onUpdate={file.remoteSubscription ? () => void update(file) : undefined} loading={refreshingPath === path} />}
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
        <ResourceEditorModal key={editor.file.path}
          type={type}
          editor={editor} step={step}
          files={files}
          saving={saving}
          onPatch={patchEditor}
          onClose={closeEditor}
          onSave={save}
          onUpdate={update}
          onConvert={convert}
          onReopen={(file) => openFile(file, editor.failed ? editor.mode : 'edit', true)}
        />
      )}
    </>
  );
}
