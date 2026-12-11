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

export const fmtBytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString(dateLocale(), { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`;
};

export default i18n;
