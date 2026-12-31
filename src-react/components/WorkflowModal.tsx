import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBeforeUnload, useBlocker } from 'react-router';
import { useSessionDraft } from '../app/session';
import { RecoveryContext, type DialogStep } from './dialog-step';

export function WorkflowModal({ title, dirty = false, busy, step, onClose, mobile, size = 'xl', children }: {
  title: string; dirty?: boolean; busy: boolean; step?: DialogStep; onClose: () => void;
  mobile?: boolean; size?: string; children: (requestClose: () => void, exitActions: ReactNode) => ReactNode;
}) {
  const { t } = useTranslation();
  const { step: recovery, setHosted } = useContext(RecoveryContext);
  const [discard, setDiscard] = useState(false);
  const [closing, setClosing] = useState(false);
  const blocker = useBlocker(dirty || busy || !!recovery);
  const body = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [trigger] = useState(() => document.activeElement);
  const origin = useRef<HTMLElement | null>(null);
  useSessionDraft(dirty);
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

  const active = recovery ?? step;
  const confirming = !active && (blocked || discard);
  const resume = () => {
    if (blocked) blocker.reset();
    setDiscard(false);
  };
  const keep = useRef<HTMLButtonElement>(null);
  const exitActions = confirming ? (
    <Group key="discard" justify="flex-end" gap={6}>
      <Text role="status" size="sm" fw={500} mr="auto">{t('common.unsaved')}</Text>
      <Button ref={keep} type="button" px={8} variant="default" onClick={resume}>{t('common.keepEditing')}</Button>
      <Button type="button" px={8} color="red" onClick={() => blocked ? blocker.proceed() : setClosing(true)}>
        {t('common.discard')}
      </Button>
    </Group>
  ) : null;
  const requestClose = () => {
    if (busy || recovery) return;
    if (active) active.cancel?.();
    else if (confirming) resume();
    else if (dirty) setDiscard(true);
    else setClosing(true);
  };
  const stepTitle = active?.title;
  useLayoutEffect(() => {
    if (confirming) keep.current?.focus();
    else if (stepTitle && panel.current) panel.current.querySelector<HTMLElement>('[data-autofocus], a')?.focus();
    else if (!busy && origin.current) {
      if (origin.current.isConnected) origin.current.focus({ preventScroll: true });
      else body.current?.querySelector<HTMLElement>('button:enabled')?.focus({ preventScroll: true });
    }
  }, [stepTitle, busy, confirming]);

  return <Modal.Root returnFocus={false} opened={!closing} onClose={requestClose} onExitTransitionEnd={onClose}
    closeOnClickOutside={false} closeOnEscape={!recovery && !busy}
    size={active ? 'md' : size} fullScreen={!active && mobile} centered={!!active}
    yOffset={mobile ? '4dvh' : '10dvh'} transitionProps={{ transition: 'fade', duration: 120 }}>
    <Modal.Overlay />
    <Modal.Content aria-label={active?.title ?? title}>
      <div ref={body} style={{ display: active ? 'none' : 'contents' }} inert={busy || !!active}
        onChangeCapture={confirming ? resume : undefined}
        onInputCapture={confirming ? resume : undefined}
        onFocusCapture={event => {
          if (keep.current?.parentElement?.contains(event.target)) return;
          origin.current = event.target;
          if (confirming && event.target.isContentEditable) resume();
        }}>
        {children(requestClose, exitActions)}
      </div>
      {active && <div ref={panel}>
        <Modal.Header>
          <Text component="h2" fw={600}>{active.title}</Text>
          {active.cancel && <Modal.CloseButton size="var(--icon)" aria-label={t('common.close')} disabled={busy} />}
        </Modal.Header>
        <Stack p="md" pt={0}>
          {active.body}
          {active.confirm && <Group justify="flex-end">
            <Button variant="default" data-autofocus disabled={busy} onClick={active.cancel}>{t('common.cancel')}</Button>
            {active.secondary}
            <Button color="red" loading={busy} onClick={active.apply}>{active.confirm}</Button>
          </Group>}
        </Stack>
      </div>}
    </Modal.Content>
  </Modal.Root>;
}
