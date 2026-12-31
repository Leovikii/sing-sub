import {
  Alert, Badge, Box, Button, Center, Code, Container, EmptyState, Group,
  Loader, Modal, MultiSelect, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack,
  Text, TextInput, Title, Tooltip,
} from '@mantine/core';
import { schemaResolver, useForm } from '@mantine/form';
import { Link } from 'react-router';
import { useClipboard, useMediaQuery } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  ArrowRight, Check, FileCog, Link2, Plus, Save,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyFilters, filterKeywords, mergeFilterNodes, readFilterNodes, type FilterNode } from '../../../shared/profile-filters';
import { profileFields } from '../../../shared/schemas/editor.schema';
import type { FilterAction, Profile, StateData } from '../../../shared';
import { ApiClientError, isSessionInterruption } from '../../../src/api/client';
import { api } from '../../../src/api/endpoints';
import { EntityEditorHeader } from '../../components/EntityEditorChrome';
import { editorScrollStyles, useEditorSize } from '../../components/useEditorSize';
import { WorkflowModal } from '../../components/WorkflowModal';
import type { DialogStep } from '../../components/dialog-step';
import { AssetNotice } from '../../components/AssetNotice';
import { useAssetsStore } from '../../stores/assets';
import { useSessionStore } from '../../stores/session';
import { useWorkspaceStore } from '../../stores/workspace';
import classes from '../../components/EntityEditorChrome.module.css';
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
    <Tooltip label={accessibleLabel} withArrow>
      <Badge tabIndex={0}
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

const inputStyles = { input: { minHeight: 'var(--field)' }, option: { minHeight: 'var(--field)' } };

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
      <Button variant="subtle" color="gray" onClick={onClear}>{t('common.clear')}</Button>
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
          <Group gap="xs" miw={0} aria-label={t('profiles.matches')}>
            {matched.slice(0, 10).map((node, index) => (
              <MatchedNodeBadge key={`${node.tag}:${index}`} node={node} />
            ))}
            {matched.length > 10 && <Badge variant="outline">+{matched.length - 10}</Badge>}
            {matched.length === 0 && <Text size="sm" c="dimmed">{t('profiles.noMatches')}</Text>}
          </Group>
        )}
      </Stack>
    </EntityCard>
  );
});

function ProfileEditorModal({
  editor, existingNames, step, saving, onClose, onSave,
}: {
  editor: EditorState;
  existingNames: string[];
  step?: DialogStep;
  saving: boolean;
  onClose: () => void;
  onSave: (profile: Profile, oldName?: string) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const offline = useWorkspaceStore(s => s.offline);
  const mobile = useMediaQuery('(max-width: 48em)');
  const size = useEditorSize<HTMLFormElement>(mobile);
  const { items: assets, failed, loaded } = useAssetsStore();
  const [mode, setMode] = useState<'edit' | 'preview'>(editor.initialMode);
  const sessionReady = useSessionStore(state => state.initializationStatus === 'ready');
  const [loadedTemplate, setLoadedTemplate] = useState<{
    path: string; data: Record<string, unknown> | null; failed?: boolean;
  } | null>(null);
  const [loadedNodes, setLoadedNodes] = useState<{ key: string; data?: unknown[] } | null>(null);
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
      setLoadedNodes({ key: nodesKey });
    });
    return () => controller.abort();
  }, [mode, nodesKey, sessionReady, reloadKey]);

  useEffect(() => {
    if (mode !== 'preview' || !sessionReady) return;
    const controller = new AbortController();
    void api.postPreview(previewProfile, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPreview(result.content);
    }).catch((error: unknown) => {
      if (controller.signal.aborted || isSessionInterruption(error)) return;
      setPreview(i18n.t('profiles.previewFailed'));
    }).finally(() => {
      if (!controller.signal.aborted) setPreviewLoading(false);
    });
    return () => controller.abort();
  }, [mode, previewProfile, sessionReady, i18n]);

  const changeMode = (value: string) => {
    size.lockHeight();
    const nextMode = value as 'edit' | 'preview';
    if (nextMode === 'preview') {
      setPreviewLoading(true);
      setPreview('');
      setPreviewProfile(withActiveFilters(form.values));
    }
    setMode(nextMode);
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

  const disabled = offline || !templateReady || (!editor.isNew && !dirty);
  const handleValidSubmit = async (values: Profile) => {
    if (disabled || saving) return;
    if (existingNames.some(name => name.toLowerCase() === values.name.toLowerCase() && name !== editor.oldName)) {
      setMode('edit');
      form.setFieldError('name', t('profiles.duplicateName'));
      return;
    }
    const validGroups = new Set(selectorGroups);
    const normalized = withActiveFilters(values);
    const profile = { ...normalized, rules: normalized.rules.filter((rule) => validGroups.has(rule.group)), updated_at: new Date().getTime() };
    await onSave(profile, editor.oldName);
  };
  const submit = form.onSubmit(handleValidSubmit, () => setMode('edit'));

  return (
    <WorkflowModal dirty={dirty} busy={saving} mobile={mobile} onClose={onClose} step={step}
      title={`${t('nav.profiles')} ${form.values.name || t(editor.isNew ? 'profiles.newProfile' : 'common.untitled')}`}>
      {(requestClose, exitActions) => (
        <Box
          component="form" onSubmit={exitActions ? event => event.preventDefault() : submit} ref={size.ref} h={size.height} mah={size.maxHeight} mih={0}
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
          <Modal.Body flex="1 1 auto" mih={0} style={{ display: 'flex', flexDirection: 'column' }}>
            <Stack gap="lg" flex="1 1 auto" mih={0}>
              <SegmentedControl style={{ flexShrink: 0 }}
                fullWidth value={mode} onChange={changeMode}
                data={[{ value: 'edit', label: t('common.edit') }, { value: 'preview', label: t('common.preview') }]}
              />

              {mode === 'preview' ? (
                <Box key="preview" className={classes.modePanel} flex="1 1 auto" mih={0} style={{ display: 'flex', flexDirection: 'column' }}>
                {previewLoading ? <Center flex="1 1 auto" mih="min(16rem, 32dvh)"><Loader /></Center> : (
                  <ScrollArea styles={editorScrollStyles} flex="1 1 auto" mih={0}>
                    <Code block mih="min(16rem, 32dvh)">{preview}</Code>
                  </ScrollArea>
                )}
                </Box>
              ) : (
                <ScrollArea styles={editorScrollStyles}
                  key="edit" className={classes.modePanel}
                  flex="1 1 auto" mih={0}
                  type="auto" scrollbars="y" offsetScrollbars="y"
                  viewportProps={{ 'aria-label': t('profiles.editorContent') }}
                >
                  <Stack gap="xl" pe="xs">
                    <AssetNotice />
                    {loaded && !failed && (!templateOptions.length || !nodeOptions.length) && <Group>
                      {(['templates', 'nodes'] as const).map(kind => !assets[kind].length && (
                        <Button key={kind} component={Link} to={'/resources/' + kind} variant="light"
                          rightSection={<ArrowRight size={16} />}>{t('nav.' + kind)}</Button>
                      ))}
                    </Group>}
                    <SimpleGrid cols={{ base: 1, sm: 2 }} style={{ alignItems: 'start' }}>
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
                        styles={{ ...inputStyles, input: { minHeight: 'var(--field)', display: 'flex', alignItems: 'center' }, pillsList: { width: '100%', minWidth: 0 } }}
                        label={t('profiles.nodeSet')} placeholder={t('profiles.chooseNodeSet')} searchable clearable
                        data={nodeOptions}
                        value={form.values.nodesPaths}
                        error={form.errors.nodesPaths}
                        onChange={value => form.setFieldValue('nodesPaths', value)}
                      />
                    </SimpleGrid>
                    {templateFailed && templatePath && (
                      <Group>
                        <Button variant="light" onClick={() => { setLoadedTemplate(null); setReloadKey(v => v + 1); }}>
                          {t('common.retry')}
                        </Button>
                      </Group>
                    )}
                    {duplicates.length > 0 && <Text size="sm" c="orange" role="status" style={{ overflowWrap: 'anywhere' }}>
                      {t('profiles.duplicateTags', { tags: duplicates.join(', ') })}
                    </Text>}
                    {files && !inboundNodes.length && <Text size="sm" c="dimmed">{t('profiles.noInbounds')}</Text>}

                    {loadedNodes?.key === nodesKey && !files && <Alert color="red">
                      {t('profiles.nodesFailed')}
                      <Button ml="xs" variant="light" onClick={() => setReloadKey(v => v + 1)}>{t('common.retry')}</Button>
                    </Alert>}
                    <Stack gap="sm">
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

              {exitActions ?? <Group justify="flex-end" data-testid="profile-editor-actions">
                <Button type="button" variant="subtle" onClick={requestClose}>{t('common.cancel')}</Button>
                <Button type="submit" leftSection={<Save size={17} />} loading={saving} disabled={disabled}>{t('common.save')}</Button>
              </Group>}
            </Stack>
          </Modal.Body>
        </Box>
      )}
    </WorkflowModal>
  );
}

function ProfileCard({ profile, subscriptionUrl, onOpen, onDuplicate, onRemove }: {
  profile: Profile; subscriptionUrl: string; onOpen: (mode: 'edit' | 'preview') => void;
  onDuplicate: () => void; onRemove: () => void;
}) {
  const { t } = useTranslation();
  const { copied, copy, error } = useClipboard({ timeout: 1800 });
  useEffect(() => {
    if (error) notifications.show({ color: 'red', message: t('workspace.copyFailed') });
  }, [error, t]);
  return <EntityCard id={profile.name} name={profile.name} note={profile.note}
    onPreview={() => onOpen('preview')} previewLabel={t('profiles.previewProfile', { name: profile.name })}
    actions={<EntityCardActions onEdit={() => onOpen('edit')} onDuplicate={onDuplicate} onRemove={onRemove} />}
    footerAction={<Button variant="light" color={copied ? 'teal' : 'brand'}
        leftSection={copied ? <Check size={17} /> : <Link2 size={17} />} onClick={() => copy(subscriptionUrl)}>
        {copied ? t('common.copied') : t('profiles.subscription')}
      </Button>} />;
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
    void loadAssets().catch(() => undefined);
  }, [loadAssets]);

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
        notifications.show({ color: 'red', message: t('workspace.saveFailed') });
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
    confirmProps: { color: 'red' }, cancelProps: { 'data-autofocus': true }, centered: true,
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
        notifications.show({ color: 'yellow', message: t('common.conflictMessage') });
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
        notifications.show({ color: 'yellow', message: t('common.conflictMessage') });
      } else {
        notifications.show({ color: 'red', message: t('workspace.saveFailed') });
      }
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  };

  const conflictStep = conflict ? {
    title: t('common.conflictTitle'), body: t('common.conflictMessage'), cancel: () => setConflict(null),
    confirm: t('common.replace'), apply: () => void overwriteConflict(),
    secondary: <Button variant="light" disabled={saving} onClick={() => void reloadConflict()}>{t('common.reload')}</Button>,
  } : undefined;
  return (
    <Container size="lg">
      <AssetNotice />
      <EntityList locked={saving} key={orderReset} title={t('nav.profiles')} items={names}
        onSave={order => persist({ kind: 'order', names: order })}
        actions={<Button disabled={saving} leftSection={<Plus size={17} />} onClick={() => createProfile()}>{t('profiles.newProfile')}</Button>}
        empty={<EmptyState icon={<FileCog />} title={t('profiles.empty')} variant="light" color="brand" />}>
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
          editor={editor} step={conflictStep} existingNames={names} saving={saving}
          onClose={() => setEditor(null)} onSave={saveProfile}
        />
      )}

      <Modal
        opened={!editor && !!conflict} onClose={() => { if (!writePending.current) setConflict(null); }} title={t('common.conflictTitle')} centered
        closeButtonProps={{ 'aria-label': t('common.close'), size: 'var(--icon)' }}
      >
        <Stack>
          <Text size="sm">{t('common.conflictMessage')}</Text>
          <Group justify="flex-end">
            <Button data-autofocus variant="subtle" disabled={saving} onClick={() => setConflict(null)}>{t('common.cancel')}</Button>
            <Button variant="light" disabled={saving} onClick={() => void reloadConflict()}>{t('common.reload')}</Button>
            <Button color="red" loading={saving} onClick={() => void overwriteConflict()}>{t('common.replace')}</Button>
          </Group>
        </Stack>
      </Modal>
    </Container>
  );
}
