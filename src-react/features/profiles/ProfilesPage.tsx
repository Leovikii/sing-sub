import {
  Badge, Box, Button, Center, Code, Container, CopyButton, EmptyState, Group,
  Loader, Menu, Modal, MultiSelect, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack,
  Text, TextInput, Title, Tooltip,
} from '@mantine/core';
import { schemaResolver, useForm } from '@mantine/form';
import { useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  Check, Copy, FileCog, Link2, Plus, Save, Trash2,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyFilters, filterKeywords, mergeFilterNodes, readFilterNodes, type FilterNode } from '../../../shared/profile-filters';
import { profileFields } from '../../../shared/schemas/editor.schema';
import type { FilterAction, Profile, StateData } from '../../../shared';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { useSessionDraft } from '../../app/session';
import { api } from '../../../src/api/endpoints';
import { EntityEditorHeader } from '../../components/EntityEditorChrome';
import { UnsavedLeaveGuard } from '../../components/UnsavedLeaveGuard';
import { confirmRevisionReload } from '../../components/revision-conflict';
import { useAssetsStore } from '../../stores/assets';
import { useSessionStore } from '../../stores/session';
import { useWorkspaceStore } from '../../stores/workspace';
import classes from './ProfilesPage.module.css';
import { EntityCard, EntityCardActions, EntityList } from '../../components/EntityList';
import { applyProfileChange, type ProfileChange } from './profile-changes';
import { assetName as basename } from '../../components/entity-name';

type ProtocolTier =
  | 'preferred'
  | 'recommended'
  | 'acceptable'
  | 'standard'
  | 'discouraged'
  | 'structural'
  | 'unknown';

const protocolTiers: Record<string, ProtocolTier> = {
  vless: 'preferred',
  anytls: 'recommended',
  naive: 'recommended',
  naiveproxy: 'recommended',
  hysteria: 'acceptable',
  hysteria2: 'acceptable',
  tuic: 'acceptable',
  wireguard: 'acceptable',
  wg: 'acceptable',
  http: 'standard',
  socks: 'standard',
  socks5: 'standard',
  mixed: 'standard',
  trojan: 'discouraged',
  shadowsocks: 'discouraged',
  ss: 'discouraged',
  vmess: 'discouraged',
  direct: 'structural',
  block: 'structural',
  dns: 'structural',
  selector: 'structural',
  urltest: 'structural',
};

const tierPresentation: Record<ProtocolTier, { color: string; labelKey: string }> = {
  preferred: { color: 'teal', labelKey: 'profiles.tierPreferred' },
  recommended: { color: 'cyan', labelKey: 'profiles.tierRecommended' },
  acceptable: { color: 'blue', labelKey: 'profiles.tierAcceptable' },
  standard: { color: 'gray', labelKey: 'profiles.tierStandard' },
  discouraged: { color: 'yellow', labelKey: 'profiles.tierDiscouraged' },
  structural: { color: 'violet', labelKey: 'profiles.tierStructural' },
  unknown: { color: 'gray', labelKey: 'profiles.tierUnknown' },
};

interface EditorState {
  profile: Profile;
  oldName?: string;
  isNew: boolean;
  initialMode: 'edit' | 'preview';
}

interface ConflictState {
  change: ProfileChange;
  closeEditor: boolean;
}

function cloneProfile(profile: Profile): Profile {
  return structuredClone(profile);
}

function MatchedNodeBadge({ node }: { node: FilterNode }) {
  const { t, i18n } = useTranslation();
  const type = typeof node.type === 'string' ? node.type.trim() || 'unknown' : 'unknown';
  const typeLabel = type.toUpperCase();
  const tier = protocolTiers[type.toLowerCase()] ?? 'unknown';
  const presentation = tierPresentation[tier];
  const tierLabel = t(presentation.labelKey);
  const tag = node.tag;
  const accessibleLabel = [typeLabel, tierLabel, tag].join(i18n.language === 'zh-CN' ? '，' : ', ');

  return (
    <Tooltip label={`${typeLabel} · ${tierLabel} · ${tag}`} withArrow>
      <Badge
        aria-label={accessibleLabel}
        color={presentation.color}
        variant="light"
        size="md"
        radius="sm"
        maw="100%"
        tt="none"
        leftSection={typeLabel}
        style={{ flexShrink: 1 }}
      >
        {tag}
      </Badge>
    </Tooltip>
  );
}

// Empty keywords are valid editing drafts, but do not create runtime rules.
function withActiveFilters(profile: Profile): Profile {
  const rules = profile.rules.map((rule) => ({ ...rule, filters: rule.filters.filter(filter => filterKeywords(filter.keyword).length) }))
    .filter((rule) => rule.filters.length > 0);
  const inboundRules = profile.inboundRules.map((rule) => ({ ...rule, filters: rule.filters.filter(filter => filterKeywords(filter.keyword).length) }))
    .filter((rule) => rule.filters.length > 0);
  return { ...profile, rules, inboundRules };
}

const inputStyles = { input: { minHeight: 44 }, option: { minHeight: 44 } };

const FilterRow = memo(function FilterRow({
  label, filter, matched, onChange, onClear,
}: {
  label: string;
  filter?: FilterAction;
  matched: FilterNode[];
  onChange: (value: FilterAction) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const value = filter ?? { action: 'include', keyword: '' };

  return (
    <EntityCard id={label} name={label} actions={filter && (
      <Button variant="subtle" color="gray" h={44} onClick={onClear}>{t('common.clear')}</Button>
    )}>
      <Stack gap="sm">
        <Group align="flex-start" grow>
          <Select
            styles={inputStyles}
            label={t('profiles.filterMode')}
            aria-label={`${label} ${t('profiles.filterMode')}`}
            value={value.action}
            allowDeselect={false}
            data={[
              { value: 'include', label: t('profiles.filterInclude') },
              { value: 'exclude', label: t('profiles.filterExclude') },
            ]}
            onChange={(action) => onChange({ ...value, action: (action ?? 'include') as FilterAction['action'] })}
          />
          <TextInput
            styles={inputStyles}
            label={t('profiles.keywordLabel')}
            placeholder={t('profiles.keyword')}
            value={value.keyword}
            onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
            onChange={(event) => onChange({ ...value, keyword: event.currentTarget.value })}
          />
        </Group>
        {filterKeywords(value.keyword).length > 0 && (
          <div className={classes.nodeList} aria-label={t('profiles.matches')}>
            {matched.slice(0, 10).map((node, index) => (
              <MatchedNodeBadge key={`${node.tag}:${index}`} node={node} />
            ))}
            {matched.length > 10 && <Badge variant="outline">+{matched.length - 10}</Badge>}
            {matched.length === 0 && <Text size="sm" c="dimmed">{t('profiles.noMatches')}</Text>}
          </div>
        )}
      </Stack>
    </EntityCard>
  );
});

function ProfileEditorModal({
  editor, existingNames, saving, onClose, onSave,
}: {
  editor: EditorState;
  existingNames: string[];
  saving: boolean;
  onClose: () => void;
  onSave: (profile: Profile, oldName?: string) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const mobile = useMediaQuery('(max-width: 48em)');
  const assets = useAssetsStore((state) => state.items);
  const [mode, setMode] = useState<'edit' | 'preview'>(editor.initialMode);
  const sessionReady = useSessionStore(state => state.initializationStatus === 'ready');
  const [loadedTemplate, setLoadedTemplate] = useState<{
    path: string; data: Record<string, unknown> | null; failed?: boolean;
  } | null>(null);
  const [loadedNodes, setLoadedNodes] = useState<{ key: string; data: unknown[] } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [preview, setPreview] = useState('');
  const [previewLoading, setPreviewLoading] = useState(editor.initialMode === 'preview');
  const [previewProfile, setPreviewProfile] = useState(() => cloneProfile(editor.profile));
  const form = useForm<Profile>({
    initialValues: cloneProfile(editor.profile),
    validate: values => {
      const errors = schemaResolver(profileFields, { sync: true })(values);
      if (errors.name) errors.name = t('profiles.invalidName');
      return errors;
    },
  });
  const dirty = form.isDirty();
  useSessionDraft(dirty);

  const templatePath = form.values.templateUrl;
  const nodesKey = JSON.stringify(form.values.nodesPaths);
  const templateEntry = templatePath && loadedTemplate?.path === templatePath ? loadedTemplate : null;
  const template = templateEntry?.data ?? null;
  const templateFailed = Boolean(templateEntry?.failed);
  const templateReady = !templatePath || template !== null;
  const files = loadedNodes?.key === nodesKey ? loadedNodes.data : undefined;
  const templateOptions = useMemo(
    () => assets.templates.map((item) => ({ value: item.path, label: basename(item.path) })),
    [assets.templates],
  );
  const nodeOptions = useMemo(
    () => assets.nodes.map((item) => ({ value: item.path, label: basename(item.path) })),
    [assets.nodes],
  );
  const selectorGroups = useMemo(() => [...new Set(readFilterNodes(template, 'outbounds')
    .filter(item => item.type === 'selector' || item.type === 'urltest').map(item => item.tag))], [template]);
  const inbound = useMemo(() => mergeFilterNodes(files ?? [], 'inbounds'), [files]);
  const outbound = useMemo(() => mergeFilterNodes(files ?? [], 'outbounds'), [files]);
  const inboundNodes = inbound.nodes;
  const outboundNodes = outbound.nodes;
  const duplicates = [...new Set([...inbound.duplicates, ...outbound.duplicates])];
  const templateLoading = Boolean(templatePath && !templateEntry);

  useEffect(() => {
    if (!sessionReady || mode !== 'edit' || !templatePath) return;
    if (loadedTemplate?.path === templatePath && !loadedTemplate.failed) return;
    const controller = new AbortController();
    void api.editorResources({ template: templatePath, nodes: [] }, controller.signal).then(result => {
      if (!controller.signal.aborted) setLoadedTemplate({ path: templatePath, data: result.template });
    }).catch(error => {
      if (controller.signal.aborted || isSessionInterruption(error)) return;
      setLoadedTemplate({ path: templatePath, data: null, failed: true });
      notifications.show({ color: 'red', message: i18n.t('profiles.templateFailed') });
    });
    return () => controller.abort();
  }, [mode, templatePath, sessionReady, i18n, reloadKey, loadedTemplate?.path, loadedTemplate?.failed]);

  useEffect(() => {
    if (!sessionReady || mode !== 'edit') return;
    const nodes = JSON.parse(nodesKey) as string[];
    if (!nodes.length) return;
    const controller = new AbortController();
    void api.editorResources({ template: '', nodes }, controller.signal).then(result => {
      if (!controller.signal.aborted) setLoadedNodes({ key: nodesKey, data: result.nodes });
    }).catch(error => {
      if (controller.signal.aborted || isSessionInterruption(error)) return;
      setLoadedNodes({ key: nodesKey, data: [] });
      notifications.show({ color: 'red', message: i18n.t('profiles.nodesFailed') });
    });
    return () => controller.abort();
  }, [mode, nodesKey, sessionReady, i18n]);

  useEffect(() => {
    if (mode !== 'preview' || !sessionReady) return;
    const controller = new AbortController();
    void api.postPreview(previewProfile, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPreview(result.content);
    }).catch((error: unknown) => {
      if (controller.signal.aborted || isSessionInterruption(error)) return;
      setPreview(`// ${i18n.t('profiles.previewFailed')}\n// ${error instanceof Error ? error.message : i18n.t('common.unknownError')}`);
    }).finally(() => {
      if (!controller.signal.aborted) setPreviewLoading(false);
    });
    return () => controller.abort();
  }, [mode, previewProfile, sessionReady, i18n]);

  const changeMode = (value: string) => {
    const nextMode = value as 'edit' | 'preview';
    if (nextMode === 'preview') {
      setPreviewLoading(true);
      setPreview('');
      setPreviewProfile(withActiveFilters(form.values));
    }
    setMode(nextMode);
  };

  const requestClose = () => {
    if (saving) return;
    if (!form.isDirty()) return onClose();
    modals.openConfirmModal({
      title: t('common.unsavedTitle'),
      children: <Text size="sm">{t('common.unsavedMessage')}</Text>,
      labels: { confirm: t('common.discard'), cancel: t('common.cancel') },
      confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 }, centered: true, onConfirm: onClose,
    });
  };

  const setInboundFilter = (filter?: FilterAction) => {
    const [first, ...remaining] = form.values.inboundRules;
    const next = [...(filter ? [filter] : []), ...(first?.filters.slice(1) ?? [])];
    form.setFieldValue('inboundRules', next.length ? [{ tag: first?.tag ?? 'global-inbounds', filters: next }, ...remaining] : remaining);
  };
  const setOutboundFilter = (group: string, filter?: FilterAction) => {
    const rules = form.values.rules;
    const index = rules.findIndex(rule => rule.group === group);
    const next = [...(filter ? [filter] : []), ...(rules[index]?.filters.slice(1) ?? [])];
    if (index === -1) {
      if (next.length) form.setFieldValue('rules', [...rules, { group, filters: next }]);
    } else {
      form.setFieldValue('rules', rules.flatMap((rule, position) => position !== index ? [rule] : next.length ? [{ group, filters: next }] : []));
    }
  };

  const handleValidSubmit = async (values: Profile) => {
    if (!templateReady) return;
    if (existingNames.some(name => name.toLowerCase() === values.name.toLowerCase() && name !== editor.oldName)) {
      form.setFieldError('name', t('profiles.duplicateName'));
      return;
    }
    const validGroups = new Set(selectorGroups);
    const normalized = withActiveFilters(values);
    const profile = { ...normalized, rules: normalized.rules.filter((rule) => validGroups.has(rule.group)), updated_at: new Date().getTime() };
    await onSave(profile, editor.oldName);
  };
  const submit = form.onSubmit(handleValidSubmit);

  return (
    <>
    <UnsavedLeaveGuard dirty={dirty} message={t('common.unsavedMessage')} />
    <Modal.Root
      opened onClose={requestClose}
      size="xl" fullScreen={mobile} closeOnClickOutside={false}
      transitionProps={{ transition: mobile ? 'fade' : 'pop', duration: 120 }}
    >
      <Modal.Overlay />
      <Modal.Content aria-label={`${t('nav.profiles')} ${form.values.name || t(editor.isNew ? 'profiles.newProfile' : 'common.untitled')}`}>
        <Box
          component="form" onSubmit={submit} h={mobile ? '100%' : undefined} mih={0}
          style={{ display: 'flex', flexDirection: 'column' }}
        >
          <EntityEditorHeader
            mode={mode} kind={t('nav.profiles')}
            name={form.values.name || t(editor.isNew ? 'profiles.newProfile' : 'common.untitled')}
            note={form.values.note} nameLabel={t('common.name')} noteLabel={t('common.note')}
            closeLabel={t('common.close')}
            nameInputProps={{ withAsterisk: true, ...form.getInputProps('name') }}
            noteInputProps={form.getInputProps('note')}
          />
          <Modal.Body flex={mobile ? 1 : undefined} mih={0}>
            <Stack gap="lg" h={mobile ? '100%' : undefined} mih={0}>
              <SegmentedControl
                fullWidth value={mode} onChange={changeMode}
                data={[{ value: 'edit', label: t('common.edit') }, { value: 'preview', label: t('common.preview') }]}
              />

              {mode === 'preview' ? (
                <Box key="preview" className={classes.modePanel} flex={mobile ? 1 : undefined} mih={0} style={{ display: 'flex', flexDirection: 'column' }}>
                {previewLoading ? <Center h={mobile ? undefined : '50dvh'} flex={mobile ? 1 : undefined}><Loader /></Center> : (
                  <ScrollArea h={mobile ? undefined : '50dvh'} flex={mobile ? 1 : undefined} mih={0}>
                    <Code block>{preview}</Code>
                  </ScrollArea>
                )}
                </Box>
              ) : (
                <ScrollArea
                  key="edit" className={classes.modePanel}
                  h={mobile ? undefined : '50dvh'} flex={mobile ? 1 : undefined} mih={0}
                  type="auto" scrollbars="y" offsetScrollbars="y"
                  viewportProps={{ 'aria-label': t('profiles.editorContent') }}
                >
                  <Stack gap="xl" pe="xs">
                    <SimpleGrid cols={{ base: 1, sm: 2 }}>
                      <Select
                        styles={inputStyles}
                        label={t('profiles.template')} placeholder={t('profiles.chooseTemplate')} searchable clearable
                        data={templateOptions}
                        value={form.values.templateUrl || null}
                        error={form.errors.templateUrl ?? (templateFailed ? t('profiles.templateFailed') : undefined)}
                        onChange={(value) => {
                          setLoadedTemplate(null);
                          form.setFieldValue('templateUrl', value ?? '');
                        }}
                      />
                      <MultiSelect
                        styles={inputStyles}
                        label={t('profiles.nodeSet')} placeholder={t('profiles.chooseNodeSet')} searchable clearable
                        data={nodeOptions}
                        value={form.values.nodesPaths}
                        error={form.errors.nodesPaths}
                        onChange={value => form.setFieldValue('nodesPaths', value)}
                      />
                    </SimpleGrid>
                    {templateFailed && templatePath && (
                      <Group>
                        <Button h={44} variant="light" onClick={() => { setLoadedTemplate(null); setReloadKey(v => v + 1); }}>
                          {t('common.retry')}
                        </Button>
                      </Group>
                    )}
                    {duplicates.length > 0 && <Text size="sm" c="orange" role="status" style={{ overflowWrap: 'anywhere' }}>
                      {t('profiles.duplicateTags', { tags: duplicates.join(', ') })}
                    </Text>}
                    {files && !inboundNodes.length && <Text size="sm" c="dimmed">{t('profiles.noInbounds')}</Text>}

                    <Stack gap="sm">
                      <Title order={3}>{t('profiles.inbounds')}</Title>
                      <FilterRow
                        label={t('profiles.inbounds')}
                        filter={form.values.inboundRules[0]?.filters[0]}
                        matched={applyFilters(inboundNodes, form.values.inboundRules[0]?.filters ?? [])}
                        onChange={setInboundFilter}
                        onClear={() => setInboundFilter()}
                      />
                    </Stack>

                    <Stack gap="sm">
                      <Title order={3}>{t('profiles.outbounds')}</Title>
                      {templateLoading ? <Loader size="sm" aria-label={t('common.loading')} /> :
                        !selectorGroups.length && (!form.values.templateUrl || template) && <Text c="dimmed">{t(!form.values.templateUrl ? 'profiles.chooseTemplateFirst' : 'profiles.noSelector')}</Text>}
                      {selectorGroups.map(tag => {
                        const filters = form.values.rules.find(rule => rule.group === tag)?.filters ?? [];
                        return <FilterRow key={tag} label={tag} filter={filters[0]}
                          matched={applyFilters(outboundNodes, filters)}
                          onChange={value => setOutboundFilter(tag, value)} onClear={() => setOutboundFilter(tag)} />;
                      })}
                    </Stack>
                  </Stack>
                </ScrollArea>
              )}

              <Group justify="flex-end" data-testid="profile-editor-actions">
                <Button h={44} type="button" variant="subtle" onClick={requestClose}>
                  {t(mode === 'preview' ? 'common.done' : 'common.cancel')}
                </Button>
                {mode === 'edit' && (
                  <Button h={44} type="submit" leftSection={<Save size={17} />} loading={saving} disabled={!templateReady}>{t('common.save')}</Button>
                )}
              </Group>
            </Stack>
          </Modal.Body>
        </Box>
      </Modal.Content>
    </Modal.Root>
    </>
  );
}

function ProfileCard({ profile, subscriptionUrl, onOpen, onDuplicate, onRemove }: {
  profile: Profile; subscriptionUrl: string; onOpen: (mode: 'edit' | 'preview') => void;
  onDuplicate: () => void; onRemove: () => void;
}) {
  const { t } = useTranslation();
  return <EntityCard id={profile.name} name={profile.name} note={profile.note}
    onPreview={() => onOpen('preview')} previewLabel={t('profiles.previewProfile', { name: profile.name })}
    actions={<EntityCardActions onEdit={() => onOpen('edit')}>
      <Menu.Item mih={44} leftSection={<Copy size={16} />} onClick={onDuplicate}>{t('profiles.duplicate')}</Menu.Item>
      <Menu.Item mih={44} color="red" leftSection={<Trash2 size={16} />} onClick={onRemove}>{t('profiles.remove')}</Menu.Item>
    </EntityCardActions>}
    footerAction={<CopyButton value={subscriptionUrl} timeout={1800}>
      {({ copied, copy }) => <Button variant="light" color={copied ? 'teal' : 'brand'} h={44}
        leftSection={copied ? <Check size={17} /> : <Link2 size={17} />} onClick={copy}>
        {copied ? t('common.copied') : t('profiles.subscription')}
      </Button>}
    </CopyButton>} />;
}

export function ProfilesPage() {
  const { t } = useTranslation();
  const workspaceState = useWorkspaceStore((state) => state.state);
  const revision = useWorkspaceStore((state) => state.revision);
  const acceptWorkspace = useWorkspaceStore((state) => state.accept);
  const settings = useSessionStore((state) => state.settings);
  const loadAssets = useAssetsStore((state) => state.load);
  const profiles = workspaceState?.profiles;
  const profilesByName = useMemo(() => new Map(profiles?.map(profile => [profile.name, profile])), [profiles]);
  const names = useMemo(() => [...profilesByName.keys()], [profilesByName]);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [orderReset, setOrderReset] = useState(0);
  const writePending = useRef(false);
  const editorBase = useRef<{ state: StateData | null; revision: string | null } | null>(null);

  useEffect(() => {
    void loadAssets().catch(error => {
      if (!isSessionInterruption(error)) notifications.show({ color: 'red', message: t('assets.loadFailed') });
    });
  }, [loadAssets, t]);

  const acceptSave = (expected: string, nextState: StateData, nextRevision: string, closeEditor = false) => {
    const accepted = acceptWorkspace(expected, nextRevision, nextState);
    if (closeEditor) setEditor(null);
    if (accepted) {
      notifications.show({ color: 'green', message: t('workspace.saved') });
    } else {
      void reloadConflict();
    }
  };

  const persist = async (change: ProfileChange, closeEditor = false) => {
    if (writePending.current) return false;
    const base = closeEditor && editorBase.current?.state !== workspaceState ? editorBase.current : null;
    const expected = base ? base.revision : revision;
    const current = base ? base.state : workspaceState;
    if (!expected || !current) {
      notifications.show({ color: 'red', message: t('workspace.revisionMissing') });
      return false;
    }
    const nextState = applyProfileChange(current, change);
    if (!nextState) {
      notifications.show({ color: 'red', message: t('profiles.changeConflict') });
      return false;
    }
    writePending.current = true;
    setSaving(true);
    try {
      const result = await api.saveState(nextState, expected,
        change.kind === 'save' ? change.profile.name : undefined,
        change.kind === 'save' ? change.oldName : undefined);
      acceptSave(expected, result.state ?? nextState, result.revision, closeEditor);
      return true;
    } catch (error) {
      if (isSessionInterruption(error)) return false;
      if (error instanceof ApiClientError && error.status === 409) {
        setConflict({ change, closeEditor });
      } else {
        notifications.show({ color: 'red', message: error instanceof Error ? error.message : t('workspace.saveFailed') });
      }
      return false;
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  };

  const openEditor = (next: EditorState) => {
    if (writePending.current) return;
    editorBase.current = { state: workspaceState, revision };
    setEditor(next);
  };

  const createProfile = (source?: Profile) => {
    const now = Date.now();
    const profile: Profile = source ? {
      ...cloneProfile(source), name: `${source.name || 'untitled'}_copy`, created_at: now, updated_at: now,
    } : {
      name: '', note: '', templateUrl: '', nodesPaths: [], rules: [], inboundRules: [],
      created_at: now, updated_at: now, order: names.length,
    };
    openEditor({ profile, isNew: true, initialMode: 'edit' });
  };

  const saveProfile = (profile: Profile, oldName?: string) => persist({ kind: 'save', profile, oldName }, true);

  const removeProfile = (profile: Profile) => modals.openConfirmModal({
    title: t('profiles.remove'),
    children: <Text size="sm">{t('profiles.removeConfirm', { name: profile.name })}</Text>,
    labels: { confirm: t('common.delete'), cancel: t('common.cancel') },
    confirmProps: { color: 'red', h: 44 }, cancelProps: { h: 44 }, centered: true,
    onConfirm: () => void persist({ kind: 'remove', name: profile.name }),
  });

  const reloadConflict = async () => {
    if (!revision || writePending.current) return;
    writePending.current = true;
    setSaving(true);
    try {
      const latest = await api.getState();
      acceptWorkspace(revision, latest.revision, latest.state);
      setOrderReset(current => current + 1);
      setConflict(null);
      setEditor(null);
      notifications.show({ color: 'yellow', message: t('workspace.reloadNotice') });
    } catch (error) {
      if (isSessionInterruption(error)) return;
      if (error instanceof ApiClientError && error.status === 409) {
        confirmRevisionReload(t, () => void reloadConflict());
      } else {
        notifications.show({ color: 'red', message: t('workspace.saveFailed') });
      }
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  };

  const overwriteConflict = async () => {
    if (!conflict || !revision || writePending.current) return;
    writePending.current = true;
    setSaving(true);
    try {
      const latest = await api.getState();
      const { change } = conflict;
      const nextState = applyProfileChange(latest.state, change);
      if (!nextState) {
        notifications.show({ color: 'red', message: t('profiles.changeConflict') });
        return;
      }
      const result = await api.saveState(nextState, latest.revision,
        change.kind === 'save' ? change.profile.name : undefined,
        change.kind === 'save' ? change.oldName : undefined);
      acceptSave(revision, result.state ?? nextState, result.revision, conflict.closeEditor);
      setOrderReset(current => current + 1);
      setConflict(null);
    } catch (error) {
      if (isSessionInterruption(error)) return;
      if (error instanceof ApiClientError && error.status === 409) {
        confirmRevisionReload(t, () => void reloadConflict());
      } else {
        notifications.show({ color: 'red', message: t('workspace.saveFailed') });
      }
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  };

  return (
    <Container size="lg">
      <EntityList key={orderReset} title={t('nav.profiles')} items={names}
        onSave={order => persist({ kind: 'order', names: order })}
        actions={<Button h={44} leftSection={<Plus size={17} />} onClick={() => createProfile()}>{t('profiles.newProfile')}</Button>}
        empty={<EmptyState icon={<FileCog />} title={t('profiles.empty')} variant="light" color="brand">
          <EmptyState.Actions><Button h={44} onClick={() => createProfile()}>{t('profiles.newProfile')}</Button></EmptyState.Actions>
        </EmptyState>}>
        {name => {
          const profile = profilesByName.get(name)!;
          return <ProfileCard profile={profile}
            subscriptionUrl={`${window.location.origin}/sub/${settings?.subToken ?? ''}/${encodeURIComponent(profile.name)}.json`}
            onOpen={initialMode => openEditor({ profile: cloneProfile(profile), oldName: profile.name, isNew: false, initialMode })}
            onDuplicate={() => createProfile(profile)} onRemove={() => removeProfile(profile)} />;
        }}
      </EntityList>

      {editor && (
        <ProfileEditorModal
          key={`${editor.oldName ?? 'new'}-${editor.profile.created_at}`}
          editor={editor} existingNames={names} saving={saving}
          onClose={() => setEditor(null)} onSave={saveProfile}
        />
      )}

      <Modal
        opened={Boolean(conflict)} onClose={() => { if (!writePending.current) setConflict(null); }} title={t('common.conflictTitle')} centered
        closeButtonProps={{ 'aria-label': t('common.close'), size: 44 }}
      >
        <Stack>
          <Text size="sm">{t('common.conflictMessage')}</Text>
          <Group justify="flex-end">
            <Button h={44} variant="subtle" disabled={saving} onClick={() => setConflict(null)}>{t('common.cancel')}</Button>
            <Button h={44} variant="light" disabled={saving} onClick={() => void reloadConflict()}>{t('common.reload')}</Button>
            <Button h={44} color="red" loading={saving} onClick={() => void overwriteConflict()}>{t('common.replace')}</Button>
          </Group>
        </Stack>
      </Modal>
    </Container>
  );
}
