import { isRegistryConfigured, lookupUser } from './identity';
import { getPublicWebUrl, sanitizeBaseUrl } from './p2pConfig';

export const PROFILE_STORAGE_KEY = 'docbeam_profile';
export const CONTACTS_STORAGE_KEY = 'docbeam_contacts';
export const DEFAULT_USER_NAME = 'DocBeam User';

const HANDLE_REGEX = /^[a-z0-9_]{3,20}$/;

export interface UserProfile {
  uid: string;
  userId: string;
  displayName: string;
  publicKeyJwk: JsonWebKey | null;
}

export interface SavedContact {
  uid: string;
  userId: string;
  displayName: string;
  publicKeyJwk: JsonWebKey | null;
  addedAt: number;
}

export function tryNormalizeHandle(raw: string): string | null {
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  return HANDLE_REGEX.test(cleaned) ? cleaned : null;
}

export function sanitizeHandleInput(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 20);
}

export function formatHandle(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  return cleaned ? `@${cleaned}` : '';
}

export function sanitizeDisplayName(raw: string, fallback = DEFAULT_USER_NAME): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 32);
  return cleaned || fallback;
}

function isValidJwk(value: unknown): value is JsonWebKey {
  return typeof value === 'object' && value !== null && 'kty' in value;
}

export function getSavedProfile(): UserProfile | null {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    const userId = typeof parsed.userId === 'string' ? tryNormalizeHandle(parsed.userId) : null;
    if (!userId) return null;
    const uid =
      typeof parsed.uid === 'string' && parsed.uid.trim() ? parsed.uid.trim() : `local_${userId}`;
    const displayName =
      typeof parsed.displayName === 'string'
        ? sanitizeDisplayName(parsed.displayName, userId)
        : userId;
    const publicKeyJwk = isValidJwk(parsed.publicKeyJwk) ? parsed.publicKeyJwk : null;
    return { uid, userId, displayName, publicKeyJwk };
  } catch {
    return null;
  }
}

export function saveProfile(profile: UserProfile): UserProfile {
  const userId = tryNormalizeHandle(profile.userId) ?? sanitizeHandleInput(profile.userId);
  const clean: UserProfile = {
    uid: profile.uid.trim() || `local_${userId}`,
    userId,
    displayName: sanitizeDisplayName(profile.displayName, userId || DEFAULT_USER_NAME),
    publicKeyJwk: isValidJwk(profile.publicKeyJwk) ? profile.publicKeyJwk : null,
  };
  try {
    window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage access errors
  }
  return clean;
}

export function updateProfileDisplayName(displayName: string): UserProfile | null {
  const current = getSavedProfile();
  if (!current) return null;
  return saveProfile({ ...current, displayName });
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
      const userId = typeof obj.userId === 'string' ? tryNormalizeHandle(obj.userId) : null;
      if (!userId) continue;
      const uid =
        typeof obj.uid === 'string' && obj.uid.trim() ? obj.uid.trim() : `local_${userId}`;
      const displayName =
        typeof obj.displayName === 'string' && obj.displayName.trim()
          ? obj.displayName.trim().slice(0, 32)
          : userId;
      const publicKeyJwk = isValidJwk(obj.publicKeyJwk) ? obj.publicKeyJwk : null;
      const addedAt = typeof obj.addedAt === 'number' ? obj.addedAt : Date.now();
      if (!out.some((c) => c.userId === userId)) {
        out.push({ uid, userId, displayName, publicKeyJwk, addedAt });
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

export function upsertContact(input: {
  uid: string;
  userId: string;
  displayName: string;
  publicKeyJwk?: JsonWebKey | null;
}): SavedContact[] {
  const userId = tryNormalizeHandle(input.userId);
  if (!userId) return getSavedContacts();
  const displayName =
    input.displayName.trim().replace(/\s+/g, ' ').slice(0, 32) || userId;
  const uid = input.uid.trim() || `local_${userId}`;
  const publicKeyJwk = isValidJwk(input.publicKeyJwk) ? input.publicKeyJwk : null;

  const current = getSavedContacts();
  const idx = current.findIndex((c) => c.userId === userId);
  let next: SavedContact[];
  if (idx >= 0) {
    next = [...current];
    next[idx] = {
      ...next[idx],
      uid: uid || next[idx].uid,
      displayName,
      publicKeyJwk: publicKeyJwk ?? next[idx].publicKeyJwk,
    };
  } else {
    next = [{ uid, userId, displayName, publicKeyJwk, addedAt: Date.now() }, ...current];
  }
  writeContacts(next);
  return next;
}

export function removeSavedContact(userIdRaw: string): SavedContact[] {
  const userId = tryNormalizeHandle(userIdRaw) ?? sanitizeHandleInput(userIdRaw);
  const next = getSavedContacts().filter((c) => c.userId !== userId);
  writeContacts(next);
  return next;
}

export function buildAddContactUrl(profile: UserProfile, baseUrl?: string): string {
  const base = (baseUrl ? sanitizeBaseUrl(baseUrl) : getPublicWebUrl()).replace(/\/+$/, '');
  return `${base}/?add=${encodeURIComponent(profile.userId)}`;
}

export function parseAddContactPayload(raw: string): { userId: string; name: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes('add=')) {
    try {
      const parsed = new URL(
        trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\?/, '')}`
      );
      const addParam = parsed.searchParams.get('add');
      if (addParam) {
        const userId = tryNormalizeHandle(addParam);
        if (userId) {
          const name = (parsed.searchParams.get('name') ?? '').trim().slice(0, 32);
          return { userId, name };
        }
      }
    } catch {
      const addMatch = trimmed.match(/[?&]add=([^&]+)/i);
      const nameMatch = trimmed.match(/[?&]name=([^&]+)/i);
      if (addMatch?.[1]) {
        const userId = tryNormalizeHandle(decodeURIComponent(addMatch[1]));
        if (userId) {
          const name = nameMatch?.[1]
            ? decodeURIComponent(nameMatch[1].replace(/\+/g, ' ')).trim().slice(0, 32)
            : '';
          return { userId, name };
        }
      }
    }
  }

  const handle = tryNormalizeHandle(trimmed);
  if (handle) {
    return { userId: handle, name: '' };
  }

  return null;
}

export function getInitials(name: string): string {
  const cleaned = name.trim().replace(/^@+/, '');
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 1).toUpperCase();
}

export async function syncSavedContactsWithRegistry(): Promise<SavedContact[] | null> {
  if (!isRegistryConfigured()) {
    return null;
  }
  const current = getSavedContacts();
  if (current.length === 0) {
    return current;
  }

  const results = await Promise.allSettled(
    current.map((contact) => lookupUser(contact.userId)),
  );

  let changed = false;
  const next: SavedContact[] = [];

  for (let i = 0; i < current.length; i += 1) {
    const contact = current[i];
    const settled = results[i];

    // Keep contact untouched on transient network/lookup failure
    if (settled.status !== 'fulfilled') {
      next.push(contact);
      continue;
    }

    const remote = settled.value;
    if (!remote || remote.uid !== contact.uid) {
      // Dead or replaced User ID: prune automatically
      changed = true;
      continue;
    }

    const prevKey = JSON.stringify(contact.publicKeyJwk);
    const nextKey = JSON.stringify(remote.publicKeyJwk);
    const nextName = remote.displayName
      ? sanitizeDisplayName(remote.displayName, contact.userId)
      : contact.displayName;

    if (prevKey !== nextKey || nextName !== contact.displayName) {
      changed = true;
      next.push({
        ...contact,
        displayName: nextName,
        publicKeyJwk: remote.publicKeyJwk,
      });
    } else {
      next.push(contact);
    }
  }

  if (changed) {
    writeContacts(next);
  }
  return next;
}
