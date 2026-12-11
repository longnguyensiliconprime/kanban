import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-md py-20 text-center">
      <p className="text-4xl font-bold text-slate-300">404</p>
      <p className="mt-2 text-slate-600">{t('common.notFound')}</p>
      <Link to="/" className="btn-primary mt-6">{t('common.home')}</Link>
    </div>
  );
}
