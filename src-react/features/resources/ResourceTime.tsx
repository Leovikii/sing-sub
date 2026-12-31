import { Text, Tooltip } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { formatResourceTime } from './resource-time';
import { useResourceClock } from './use-resource-clock';

export function ResourceTime({ value, full = false, compact = false, label = 'assets.lastModified' }: {
  label?: 'assets.lastModified' | 'dav.time';
  value?: string;
  full?: boolean;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const now = useResourceClock(Boolean(value) && !full);
  const time = formatResourceTime(value, i18n.resolvedLanguage ?? i18n.language, now);
  if (!time) return <Text size="xs" c="dimmed">{compact ? t('assets.timeNotRecorded') : t(label, { time: t('assets.timeUnknown') })}</Text>;
  const absolute = t(label, { time: time.absolute });
  return (
    <Tooltip label={absolute} events={{ hover: true, focus: true, touch: true }} multiline maw="90vw">
      <Text
        component="time" dateTime={value} tabIndex={0} aria-description={absolute}
        size={compact || full ? 'xs' : 'sm'} c="dimmed" pos="relative" style={{ zIndex: 2, width: 'fit-content', minHeight: 'var(--field)', minWidth: 'var(--icon)', display: 'inline-flex', alignItems: 'center', fontVariantNumeric: 'tabular-nums' }}
      >{full ? absolute : compact ? time.label : t(label, { time: time.label })}</Text>
    </Tooltip>
  );
}
