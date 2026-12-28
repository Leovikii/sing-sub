import { Button, Group, Image, Paper, SegmentedControl, Select, Stack, Text, useMantineColorScheme } from '@mantine/core';
import type { MantineColorScheme } from '@mantine/core';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function GeneralSettings() {
  const { t, i18n } = useTranslation();
  const { colorScheme, setColorScheme } = useMantineColorScheme();

  return (
    <Stack gap="md">
      <Paper withBorder radius="lg" p="lg" style={{ background: 'var(--entity-card-bg, var(--mantine-color-body))' }}>
        <Stack gap="md">
          <Group justify="space-between" align="center">
            <Text fw={600}>{t('general.language')}</Text>
            <Select
              aria-label={t('general.language')}
              value={i18n.language}
              onChange={(value) => value && void i18n.changeLanguage(value)}
              allowDeselect={false}
              styles={{ input: { minHeight: 44 }, option: { minHeight: 44 } }}
              data={[
                { value: 'zh-CN', label: '简体中文' },
                { value: 'en-US', label: 'English' },
              ]}
              w={{ base: '100%', sm: 280 }}
            />
          </Group>
          <Group justify="space-between" align="center">
            <Text fw={600}>{t('general.appearance')}</Text>
            <SegmentedControl<MantineColorScheme>
              aria-label={t('general.appearance')}
              value={colorScheme}
              onChange={setColorScheme}
              styles={{ label: { minHeight: 36, display: 'flex', alignItems: 'center', justifyContent: 'center' } }}
              w={{ base: '100%', sm: 280 }}
              data={[
                { value: 'auto', label: t('general.themeSystem') },
                { value: 'light', label: t('general.themeLight') },
                { value: 'dark', label: t('general.themeDark') },
              ]}
            />
          </Group>
        </Stack>
      </Paper>

      <Paper withBorder radius="lg" p="lg" style={{ background: 'var(--entity-card-bg, var(--mantine-color-body))' }}>
        <Group justify="space-between" gap="md">
          <Group gap="sm" wrap="nowrap">
            <Image src="/favicon.svg" alt="" w={32} h={32} fit="contain" />
            <div>
              <Group gap="xs">
                <Text fw={700}>{t('common.appName')}</Text>
                <Text size="xs" c="dimmed">v{__APP_VERSION__}</Text>
              </Group>
              <Text size="sm" c="dimmed">{t('general.projectCredit', { author: 'Leovikii' })}</Text>
            </div>
          </Group>
          <Button component="a" href="https://github.com/Leovikii/sing-sub" target="_blank" rel="noopener noreferrer"
            variant="light" h={44} rightSection={<ExternalLink size={15} />}>
            GitHub
          </Button>
        </Group>
      </Paper>
    </Stack>
  );
}
