import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en';
import vi from './vi';

const saved = localStorage.getItem('lang');
const initial = saved === 'en' || saved === 'vi' ? saved : navigator.language.startsWith('vi') ? 'vi' : 'en';

i18n.use(initReactI18next).init({
  resources: { vi: { translation: vi }, en: { translation: en } },
  lng: initial,
  fallbackLng: 'vi',
  interpolation: { escapeValue: false }, // React tự escape
  returnObjects: true,
});

i18n.on('languageChanged', (lng) => {
  localStorage.setItem('lang', lng);
  document.documentElement.lang = lng;
});
document.documentElement.lang = initial;

export const dateLocale = () => (i18n.language === 'vi' ? 'vi-VN' : 'en-US');
export const fmtDate = (d: string | Date, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) =>
  new Date(d).toLocaleString(dateLocale(), opts);
export const fmtDateTime = (d: string | Date) => fmtDate(d, { dateStyle: 'short', timeStyle: 'short' });

export default i18n;
