import { Container, Tabs, Title } from '@mantine/core';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate } from 'react-router';
import classes from '../../components/SectionTabs.module.css';

const sections = ['general', 'connections'] as const;

export function SettingsLayout() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const directory = pathname.toLowerCase().split('/')[2];
  const section = sections.find(item => item === directory) ?? sections[0];

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [section]);

  return (
    <Container size="lg">
      <Title order={1}>{t('nav.settings')}</Title>
      <Tabs className={classes.tabs} mt="md" value={section} activateTabWithKeyboard={false} keepMounted={false}
        onChange={value => { if (value && value !== section) navigate(`/settings/${value}`); }}>
        <Tabs.List className={classes.list} aria-label={t('nav.settings')}>
          {sections.map(item => <Tabs.Tab className={classes.tab} key={item} value={item}>{t(`nav.${item}`)}</Tabs.Tab>)}
        </Tabs.List>
        {sections.map(item => (
          <Tabs.Panel className={classes.panel} key={item} value={item} tabIndex={0} pt="md">
            {item === section && <Outlet />}
          </Tabs.Panel>
        ))}
      </Tabs>
    </Container>
  );
}
