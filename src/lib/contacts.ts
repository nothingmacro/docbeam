import { getPublicWebUrl, sanitizeBaseUrl } from './p2pConfig';

export const PROFILE_STORAGE_KEY = 'docbeam_profile';
export const CONTACTS_STORAGE_KEY = 'docbeam_contacts';
export const DEFAULT_USER_NAME = 'DocBeam User';

export interface UserProfile {
  id: string;
  name: string;
}

export interface SavedContact {
  id: string;
  name: string;
  addedAt: number;
}

export function generateDocBeamId(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const num = 10_000_000 + (bytes[0] % 90_000_000);
  return num.toString();
}

export function normalizeDocBeamId(input: string): string {
  return input.replace(/\D/g, '').slice(0, 8);
}

export function formatDocBeamId(raw: string): string {
  const digits = normalizeDocBeamId(raw);
  if (digits.length <= 4) return digits;
  return `${digits.slice(0, 4)} ${digits.slice(4)}`;
}

export function sanitizeDisplayName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 32);
  return cleaned || DEFAULT_USER_NAME;
}

export function getSavedProfile(): UserProfile | null {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    const id = typeof parsed.id === 'string' ? normalizeDocBeamId(parsed.id) : '';
    if (id.length !== 8) return null;
    const name = typeof parsed.name === 'string' ? sanitizeDisplayName(parsed.name) : DEFAULT_USER_NAME;
    return { id, name };
  } catch {
    return null;
  }
}

export function saveProfile(profile: UserProfile): UserProfile {
  const clean: UserProfile = {
    id: normalizeDocBeamId(profile.id).length === 8 ? normalizeDocBeamId(profile.id) : generateDocBeamId(),
    name: sanitizeDisplayName(profile.name),
  };
  try {
    window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage access errors
  }
  return clean;
}

export function getOrCreateProfile(): UserProfile {
  const existing = getSavedProfile();
  if (existing) return existing;
  return saveProfile({ id: generateDocBeamId(), name: DEFAULT_USER_NAME });
}

export function updateProfileName(name: string): UserProfile {
  const current = getOrCreateProfile();
  return saveProfile({ ...current, name });
}

export function getSavedContacts(): SavedContact[] {
  try {
    const raw = window.localStorage.getItem(CONTACTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: SavedContact[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Partial<SavedContact>;
      const id = typeof obj.id === 'string' ? normalizeDocBeamId(obj.id) : '';
      if (id.length !== 8) continue;
      const name = typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 32)
        : formatDocBeamId(id);
      const addedAt = typeof obj.addedAt === 'number' ? obj.addedAt : Date.now();
      if (!out.some((c) => c.id === id)) {
        out.push({ id, name, addedAt });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function writeContacts(contacts: SavedContact[]): void {
  try {
    window.localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify(contacts));
  } catch {
    // Ignore storage access errors
  }
}

export function upsertContact(idRaw: string, nameRaw: string): SavedContact[] {
  const id = normalizeDocBeamId(idRaw);
  if (id.length !== 8) return getSavedContacts();
  const name = nameRaw.trim().replace(/\s+/g, ' ').slice(0, 32) || formatDocBeamId(id);
  const current = getSavedContacts();
  const idx = current.findIndex((c) => c.id === id);
  let next: SavedContact[];
  if (idx >= 0) {
    next = [...current];
    next[idx] = { ...next[idx], name };
  } else {
    next = [{ id, name, addedAt: Date.now() }, ...current];
  }
  writeContacts(next);
  return next;
}

export function removeSavedContact(idRaw: string): SavedContact[] {
  const id = normalizeDocBeamId(idRaw);
  const next = getSavedContacts().filter((c) => c.id !== id);
  writeContacts(next);
  return next;
}

export function buildAddContactUrl(profile: UserProfile, baseUrl?: string): string {
  const base = (baseUrl ? sanitizeBaseUrl(baseUrl) : getPublicWebUrl()).replace(/\/+$/, '');
  return `${base}/?add=${encodeURIComponent(profile.id)}&name=${encodeURIComponent(profile.name)}`;
}

export function parseAddContactPayload(raw: string): { id: string; name: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes('add=')) {
    try {
      const parsed = new URL(
        trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\?/, '')}`
      );
      const addParam = parsed.searchParams.get('add');
      if (addParam) {
        const id = normalizeDocBeamId(addParam);
        if (id.length === 8) {
          const name = (parsed.searchParams.get('name') ?? '').trim().slice(0, 32);
          return { id, name };
        }
      }
    } catch {
      const addMatch = trimmed.match(/[?&]add=([^&]+)/i);
      const nameMatch = trimmed.match(/[?&]name=([^&]+)/i);
      if (addMatch?.[1]) {
        const id = normalizeDocBeamId(decodeURIComponent(addMatch[1]));
        if (id.length === 8) {
          const name = nameMatch?.[1]
            ? decodeURIComponent(nameMatch[1].replace(/\+/g, ' ')).trim().slice(0, 32)
            : '';
          return { id, name };
        }
      }
    }
  }

  const digits = normalizeDocBeamId(trimmed);
  if (digits.length === 8) {
    return { id: digits, name: '' };
  }

  return null;
}

export function getInitials(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 1).toUpperCase();
}
