/**
 * Profile fields the reference platform (ASPM) shows on its Settings ›
 * Geral tab that our backend has no columns for (avatar, cover, bio,
 * country, timezone) — ported straight from its `frontend/src/profile.ts`:
 * stored client-side only, keyed by the user's email, in `localStorage`.
 * Not synced across devices, same as the reference. Name/role/email
 * themselves stay backend-backed (`users.full_name`/`email`) — only this
 * extra decorative layer lives here.
 */
export interface ProfileExtras {
  bio: string;
  country: string;
  timezone: string;
  photoDataUrl: string;
  coverDataUrl: string;
}

const BIO_MAX = 400;

function storageKey(email: string): string {
  return `salvathreat-profile:${email}`;
}

export function getBioMax(): number {
  return BIO_MAX;
}

const DEFAULTS: ProfileExtras = {
  bio: '',
  country: 'BR',
  timezone: 'America/Sao_Paulo',
  photoDataUrl: '',
  coverDataUrl: '',
};

export function loadProfileExtras(email: string): ProfileExtras {
  try {
    const raw = localStorage.getItem(storageKey(email));
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<ProfileExtras>;
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Fired after a save so other mounted components showing the same user's
 *  avatar (e.g. the sidebar) can pick up the change immediately — a same-tab
 *  write doesn't trigger the browser's cross-tab `storage` event. */
export const PROFILE_EXTRAS_UPDATED_EVENT = 'salvathreat:profile-extras-updated';

export function saveProfileExtras(email: string, extras: ProfileExtras): void {
  localStorage.setItem(storageKey(email), JSON.stringify(extras));
  window.dispatchEvent(new CustomEvent(PROFILE_EXTRAS_UPDATED_EVENT, { detail: { email } }));
}

export function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}
