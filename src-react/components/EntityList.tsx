import { ActionIcon, Box, Button, Card, Group, Stack, Text, Title, Tooltip, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useReducedMotion } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, ArrowUpDown, Copy, GripVertical, Pencil, RefreshCw, Save, Trash2 } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { reconcileOrder } from './entity-order';
import { UnsavedLeaveGuard } from './UnsavedLeaveGuard';
import { useWorkspaceStore } from '../stores/workspace';
import { useSessionDraft } from '../app/session';
import classes from './EntityList.module.css';

const OrderContext = createContext<{
  positions: ReadonlyMap<string, number>; sorting: boolean; saving: boolean; move: (id: string, delta: number) => void;
}>({ positions: new Map(), sorting: false, saving: false, move: () => {} });

export function EntityList({ items, title, actions, onSave, children, empty, locked = false, compactActions }: {
  locked?: boolean; compactActions?: boolean;
  items: string[]; title?: string; actions?: ReactNode;
  onSave: (order: string[]) => boolean | Promise<boolean>;
  children: (id: string) => ReactNode; empty?: ReactNode;
}) {
  const { t } = useTranslation();
  const offline = useWorkspaceStore(s => s.offline);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [sorting, setSorting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const savingRef = useRef(false);
  const order = useMemo(() => draft ? reconcileOrder(items, draft) : items, [items, draft]);
  const positions = useMemo(() => new Map(order.map((id, index) => [id, index])), [order]);
  const dirty = order.some((id, index) => id !== items[index]);
  useSessionDraft(dirty);
  const active = sorting || dirty;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const move = useCallback((id: string, delta: number) => {
    if (savingRef.current) return;
    const from = positions.get(id) ?? -1, to = from + delta;
    if (from < 0 || to < 0 || to >= order.length || from === to) return;
    setDraft(arrayMove(order, from, to)); setSorting(true);
    setAnnouncement(t('sorting.moved', { position: to + 1, count: order.length }));
  }, [positions, order, t]);
  const orderContext = useMemo(() => ({ positions, sorting: active, saving, move }), [positions, active, saving, move]);
  const endDrag = ({ active: item, over }: DragEndEvent) => {
    const from = positions.get(String(item.id));
    const to = over ? positions.get(String(over.id)) : undefined;
    if (from !== undefined && to !== undefined) move(String(item.id), to - from);
  };
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (await onSave(order)) { setDraft(null); setSorting(false); setAnnouncement(t('sorting.saved')); }
    } catch {
      notifications.show({ color: 'red', message: t('sorting.saveFailed') });
    } finally { savingRef.current = false; setSaving(false); }
  };
  return (
    <OrderContext.Provider value={orderContext}>
      <Stack gap="md">
        <Group justify={title ? 'space-between' : 'flex-end'} pt={title ? 0 : undefined}
          className={classes.toolbar} role="region" aria-label={t('sorting.toolbar')}>
          {title && <Title order={1}>{title}</Title>}
          <Group gap="xs" className={compactActions ? classes.compact : undefined}>
            {active ? <>
              <Button variant="default" disabled={saving} onClick={() => { setDraft(null); setSorting(false); }}>{t('common.cancel')}</Button>
              <Button leftSection={<Save size={17} />} disabled={offline || !dirty} loading={saving} onClick={() => void save()}>{t('sorting.save')}</Button>
            </> : <>
              {items.length > 1 && <Tooltip label={t('sorting.start')} disabled={!compactActions}>
                <Button variant="default" data-compact aria-label={t('sorting.start')} disabled={locked}
                  leftSection={<ArrowUpDown size={17} />} onClick={() => setSorting(true)}>{t('sorting.start')}</Button>
              </Tooltip>}
              {actions}
            </>}
          </Group>
        </Group>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={endDrag}
          accessibility={{ screenReaderInstructions: { draggable: t('sorting.keyboard') }, announcements: {
            onDragStart: () => t('sorting.picked'),
            onDragOver: ({ over }) => over ? t('sorting.moved', { position: (positions.get(String(over.id)) ?? -1) + 1, count: order.length }) : undefined,
            onDragEnd: () => t('sorting.dropped'), onDragCancel: () => t('sorting.cancelled'),
          } }}>
          <SortableContext items={order} strategy={rectSortingStrategy}>
            {order.length ? <div className={classes.grid} inert={locked && !active}>{order.map(id => <Box key={id} miw={0} style={{ display: 'grid' }}>{children(id)}</Box>)}</div> : empty}
          </SortableContext>
        </DndContext>
        <VisuallyHidden aria-live="polite">{announcement}</VisuallyHidden>
      </Stack>
      {dirty && <UnsavedLeaveGuard dirty={dirty} message={t('sorting.leaveMessage')} />}
    </OrderContext.Provider>
  );
}

export function EntityCardActions({ onEdit, onDuplicate, onUpdate, onRemove, loading }: {
  onEdit: () => void; onDuplicate?: () => void; onUpdate?: () => void; onRemove: () => void; loading?: boolean;
}) {
  const { t } = useTranslation();
  const offline = useWorkspaceStore(s => s.offline);
  const action = (label: string, icon: ReactNode, click: () => void, kind?: 'update' | 'remove') => (
    <Tooltip label={label} transitionProps={{ duration: 0 }} events={{ hover: true, focus: true, touch: false }}>
      <ActionIcon variant="subtle" aria-label={label} onClick={click} color={kind === 'remove' ? 'red' : undefined}
        disabled={!!kind && offline} loading={kind === 'update' && loading}>{icon}</ActionIcon>
    </Tooltip>
  );
  return <>
    {action(t('common.edit'), <Pencil size={18} />, onEdit)}
    {onDuplicate && action(t('profiles.duplicate'), <Copy size={18} />, onDuplicate)}
    {onUpdate && action(t('remote.update'), <RefreshCw size={18} />, onUpdate, 'update')}
    {action(t(onDuplicate ? 'profiles.remove' : 'assets.removeFile'), <Trash2 size={18} />, onRemove, 'remove')}
  </>;
}

export function EntityCard({ id, name, note, actions, footer, footerAction, onPreview, previewLabel, children }: {
  id: string; name: string; note?: string; actions?: ReactNode; footer?: ReactNode;
  footerAction?: ReactNode;
  onPreview?: () => void; previewLabel?: string; children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { positions, sorting, saving, move } = useContext(OrderContext);
  const canSort = positions.size > 1;
  const hasSortingGutter = positions.has(id);
  const index = positions.get(id) ?? -1;
  const reducedMotion = useReducedMotion();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !canSort || saving,
    transition: reducedMotion ? null : { duration: 140, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' },
  });
  return <Card ref={setNodeRef} role="article" aria-label={name} withBorder radius="lg" pos="relative"
    className={[classes.card, hasSortingGutter && classes.alignedCard, sorting && classes.sorting, children && classes.formCard, isDragging && classes.dragging].filter(Boolean).join(' ')}
    style={{ transform: CSS.Transform.toString(transform), transition }}>
    {onPreview && <UnstyledButton className={classes.preview} disabled={sorting} onClick={onPreview} aria-label={previewLabel} />}
    {canSort && <Tooltip label={t('sorting.handle', { name })} events={{ hover: true, focus: true, touch: false }}>
      <ActionIcon ref={setActivatorNodeRef} className={classes.handle} variant="subtle" disabled={saving}
        aria-label={t('sorting.handle', { name })} {...attributes} {...listeners}><GripVertical size={18} /></ActionIcon>
    </Tooltip>}
    <Group className={sorting ? undefined : classes.heading} wrap={sorting ? 'nowrap' : 'wrap'} justify="space-between" gap={4} mih="var(--field)">
      <Tooltip label={name} events={{ hover: true, focus: true, touch: true }}><Text fw={700} size="md" truncate miw={0}>{name}</Text></Tooltip>
      <Group gap={0} wrap="nowrap" className={classes.action}>
        {sorting ? <>{([-1, 1] as const).map(delta => <Tooltip key={delta} label={t(delta < 0 ? 'sorting.up' : 'sorting.down', { name })}>
          <ActionIcon variant="subtle" disabled={saving || index + delta < 0 || index + delta >= positions.size}
            aria-label={t(delta < 0 ? 'sorting.up' : 'sorting.down', { name })} onClick={() => move(id, delta)}>
            {delta < 0 ? <ArrowUp size={18} /> : <ArrowDown size={18} />}
          </ActionIcon>
        </Tooltip>)}</> : actions}
      </Group>
    </Group>
    {children ? <Box mt="sm" className={classes.action} inert={sorting}>{children}</Box> : note && <Text size="sm" c="dimmed" lineClamp={2} mt={4} className={classes.note}>{note}</Text>}
    {(footer || footerAction) && <Box className={classes.footer} inert={sorting} style={{ opacity: sorting ? 0.6 : 1 }}>
      {footer && <Box className={classes.action} miw={0}>{footer}</Box>}
      {footerAction && <Box className={`${classes.action} ${classes.footerAction}`}>{footerAction}</Box>}
    </Box>}
  </Card>;
}
