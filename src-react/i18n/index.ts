import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import enUS from '../../src/i18n/messages/en-US';
import zhCN from '../../src/i18n/messages/zh-CN';
import { resolveInitialLocale } from './preferences';

const localeKey = 'sing-sub.locale';
function storedLocale() {
  try { return localStorage.getItem(localeKey); }
  catch { return null; }
}

void i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: zhCN },
    'en-US': { translation: enUS },
  },
  lng: resolveInitialLocale(storedLocale(), navigator.language),
  fallbackLng: 'zh-CN',
  // Shared catalogs use single-brace placeholders. Configure
  // i18next to preserve that syntax while the two frontends coexist.
  interpolation: { escapeValue: false, prefix: '{', suffix: '}' },
});

document.documentElement.lang = i18n.language;
i18n.on('languageChanged', (locale) => {
  document.documentElement.lang = locale;
  try { localStorage.setItem(localeKey, locale); }
  catch { /* The current page keeps the selected locale when storage is unavailable. */ }
});

export default i18n;
