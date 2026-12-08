import { Text, Tooltip } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { formatResourceTime } from './resource-time';
import { useResourceClock } from './use-resource-clock';

export function ResourceTime({ value, full = false, compact = false }: {
  value?: string;
  full?: boolean;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  if (!value || !Number.isFinite(Date.parse(value))) {
    return <Text size="xs" c="dimmed">{compact ? t('assets.timeNotRecorded') : t('assets.lastModified', { time: t('assets.timeUnknown') })}</Text>;
  }
  return <RecordedResourceTime value={value} full={full} compact={compact} locale={i18n.resolvedLanguage ?? i18n.language} />;
}

function RecordedResourceTime({ value, full, compact, locale }: { value: string; full: boolean; compact: boolean; locale: string }) {
  const { t } = useTranslation();
  const now = useResourceClock(!full);
  const time = formatResourceTime(value, locale, now);
  if (!time) return <Text size="xs" c="dimmed">{compact ? t('assets.timeNotRecorded') : t('assets.lastModified', { time: t('assets.timeUnknown') })}</Text>;
  const absolute = t('assets.lastModified', { time: time.absolute });
  return (
    <Tooltip label={absolute} events={{ hover: true, focus: true, touch: true }} multiline maw="90vw">
      <Text
        component="time" dateTime={value} tabIndex={0} aria-label={absolute}
        size="xs" c="dimmed" pos="relative" style={{ zIndex: 2 }}
      >{full ? absolute : compact ? time.label : t('assets.lastModified', { time: time.label })}</Text>
    </Tooltip>
  );
}
