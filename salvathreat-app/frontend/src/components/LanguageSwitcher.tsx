import { useTranslation } from 'react-i18next';
import { Languages } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/contexts/AuthContext';
import { SUPPORTED_LANGUAGES } from '@/i18n';

interface Props {
  /** Compact icon-only trigger (for a header/sidebar). Defaults to a full trigger with label, for Settings. */
  compact?: boolean;
}

/**
 * Language picker. Reusable across Settings (full width, labeled) and the
 * sidebar/header (compact). Changing it updates the running app immediately
 * and, when logged in, persists to the user's profile via `setLocale` so it
 * follows them across devices.
 */
export default function LanguageSwitcher({ compact = false }: Props) {
  const { t, i18n } = useTranslation('common');
  const { setLocale } = useAuth();

  const current = SUPPORTED_LANGUAGES.some((l) => l.code === i18n.language)
    ? i18n.language
    : 'en';

  return (
    <Select value={current} onValueChange={(value) => setLocale(value)}>
      <SelectTrigger
        size={compact ? 'sm' : 'default'}
        className={compact ? 'w-9 justify-center px-0' : 'w-full'}
        aria-label={t('language.label')}
      >
        {compact ? (
          <Languages className="h-4 w-4" />
        ) : (
          <SelectValue placeholder={t('language.label')} />
        )}
      </SelectTrigger>
      <SelectContent position="popper">
        {SUPPORTED_LANGUAGES.map((lang) => (
          <SelectItem key={lang.code} value={lang.code}>
            {lang.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
