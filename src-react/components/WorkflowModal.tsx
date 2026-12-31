import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { Save } from 'lucide-react';
import { useWorkspaceStore } from '../stores/workspace';
import { useCallback, useId, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBeforeUnload, useBlocker } from 'react-router';
import { useSessionDraft } from '../app/session';
import { RecoveryContext, type DialogStep } from './dialog-step';

interface Actions {
  label?: string;
  disabled?: boolean;
  apply?: () => void;
  disconnect?: () => void;
  extra?: ReactNode;
  testId?: string;
  compact?: boolean;
}

export function WorkflowModal({ title, dirty = false, busy, step, onClose, onCancel, draft, mobile, size = 'xl', children }: {
  title: string; dirty?: boolean; draft?: unknown; busy: boolean; step?: DialogStep; onClose: () => void; onCancel?: () => void;
  mobile?: boolean; size?: string; children: (footer: (actions: Actions) => ReactNode, pending: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const { step: recovery, setHosted } = useContext(RecoveryContext);
  const [discard, setDiscard] = useState(false);
  const [closing, setClosing] = useState(false);
  const blocker = useBlocker(dirty || busy || !!recovery);
  const body = useRef<HTMLDivElement>(null);
  const hint = useId();
  const offline = useWorkspaceStore(s => s.offline);
  const revision = useWorkspaceStore(s => s.revision);
  const panel = useRef<HTMLDivElement>(null);
  const [trigger] = useState(() => document.activeElement);
  const origin = useRef<HTMLElement | null>(null);
  useSessionDraft(dirty || busy || !!step);
  useBeforeUnload(useCallback(event => {
    if (dirty || busy) { event.preventDefault(); event.returnValue = ''; }
  }, [dirty, busy]));
  useLayoutEffect(() => {
    setHosted(true);
    return () => {
      setHosted(false);
      // Conditional mounting skips Mantine's closed-to-open focus snapshot.
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body || document.querySelector('[role="dialog"]')) return;
        if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
        if (document.activeElement === document.body) document.querySelector<HTMLElement>('main button:enabled')?.focus();
      });
    };
  }, [setHosted, trigger]);
  const blocked = blocker.state === 'blocked';
  useLayoutEffect(() => {
    if (blocked && (busy || recovery)) blocker.reset();
  }, [blocked, blocker, busy, recovery]);

  const confirming = !step && (blocked || discard);
  const resume = () => {
    if (blocked) blocker.reset();
    setDiscard(false);
    step?.cancel();
  };
  const keep = useRef<HTMLButtonElement>(null);
  const started = useRef(0);
  const active = step ?? (confirming ? {
    body: t('common.unsaved'), confirm: t('common.discard'),
    apply: () => blocked ? blocker.proceed() : setClosing(true),
  } : undefined);
  const requestClose = () => {
    if (busy || recovery) return;
    if (active) resume();
    else if (onCancel) onCancel();
    else if (dirty) setDiscard(true);
    else setClosing(true);
  };
  const previous = useRef({ revision, draft });
  useLayoutEffect(() => {
    const changed = previous.current.revision !== revision || previous.current.draft !== draft;
    if (active && !busy && (changed || recovery || (step && (blocked || offline)))) resume();
    previous.current = { revision, draft };
  });
  const action = active?.confirm;
  useLayoutEffect(() => {
    if (recovery) panel.current?.querySelector('a')?.focus();
    else if (busy) return;
    else if (action) {
      started.current = performance.now();
      keep.current?.focus({ preventScroll: true });
    } else if (origin.current && (!body.current?.contains(document.activeElement) || document.activeElement instanceof HTMLButtonElement)) {
      if (origin.current.isConnected) origin.current.focus({ preventScroll: true });
      else body.current?.querySelector<HTMLElement>('button:enabled')?.focus({ preventScroll: true });
    }
  }, [action, busy, recovery]);

  const footer = ({ label, disabled, apply, extra, disconnect, testId, compact }: Actions) => {
    const wide = label && !compact;
    const reversed = !!disconnect && !!step;
    const confirm = (event: React.MouseEvent) => {
      if (event.detail > 1 || busy) { keep.current?.focus(); return; }
      if ('pointerType' in event.nativeEvent && event.nativeEvent.pointerType === 'touch' && performance.now() - started.current < 300) return;
      active?.apply();
    };
    return <Group data-testid={testId} justify="flex-end" gap={6} style={{ flexShrink: 0 }}>
      <Group id={hint} role="status" gap={4} wrap="nowrap" flex="1 1 17rem" miw={0}
        h="max(var(--field), 2.75rem)" style={{ overflowY: 'auto' }}>
        {active ? <><Text size="sm">{active.body}</Text>{step?.secondary}</> : extra}
      </Group>
      <Group wrap="nowrap" gap={6}>
        <Button ref={reversed ? undefined : keep} px={4} w={wide ? 120 : 96} type="button"
          aria-describedby={reversed ? hint : undefined} loading={reversed && busy}
          disabled={busy} variant={reversed ? 'filled' : active ? 'default' : 'subtle'}
          color={disconnect && !confirming ? 'red' : undefined}
          onClick={reversed ? confirm : active ? resume : disconnect ?? requestClose}>
          {confirming ? t('common.keepEditing') : step && !reversed ? t('common.back') : disconnect ? t('dav.disconnect') : t('common.cancel')}
        </Button>
        <Button ref={reversed ? keep : undefined} px={4} w={wide ? 144 : 104}
          type={active || apply ? 'button' : 'submit'} color={active && !reversed ? 'red' : undefined}
          variant={reversed ? 'default' : 'filled'} leftSection={!active && !label && <Save size={17} />}
          loading={!reversed && busy} disabled={busy || (!active && disabled)}
          aria-describedby={active && !reversed ? hint : undefined}
          onClick={reversed ? resume : active ? confirm : apply}>
          {reversed ? t('common.back') : action ?? label ?? t('common.save')}
        </Button>
      </Group>
    </Group>;
  };

  return <Modal.Root returnFocus={false} opened={!closing} onClose={requestClose} onExitTransitionEnd={onClose}
    closeOnClickOutside={false} closeOnEscape={!recovery && !busy}
    size={size} centered={false} fullScreen={mobile}
    yOffset={mobile ? '4dvh' : '10dvh'} transitionProps={{ transition: 'fade', duration: 120 }}>
    <Modal.Overlay />
    <Modal.Content aria-label={title}>
      <div ref={body} style={{ display: 'contents', visibility: recovery ? 'hidden' : undefined }} inert={busy || !!recovery}
        onKeyDownCapture={event => {
          if (event.repeat && (event.key === 'Enter' || event.key === ' ' && event.target instanceof HTMLButtonElement)) event.preventDefault();
        }}
        onChangeCapture={active ? resume : undefined}
        onInputCapture={active ? resume : undefined}
        onFocusCapture={event => {
          if (!active || !(event.target instanceof HTMLButtonElement)) origin.current = event.target;
          if (active && event.target.isContentEditable) resume();
        }}>
        {children(footer, !!active || !!recovery)}
      </div>
      {recovery && <Stack ref={panel} pos="absolute" inset={0} p="md" style={{ overflow: 'auto' }}>
        <Text fw={600} truncate>{title}</Text>
        <Text mt="auto">{recovery.title}</Text>
        {recovery.body}
      </Stack>}
    </Modal.Content>
  </Modal.Root>;
}
