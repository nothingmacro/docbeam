import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously, type Auth } from 'firebase/auth';
import {
  doc,
  getDoc,
  getFirestore,
  runTransaction,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';
import { sha256 } from 'js-sha256';

const KEYPAIR_STORAGE_KEY = 'docbeam_keypair';
const LOCAL_UID_STORAGE_KEY = 'docbeam_local_uid';
const USERNAMES_COLLECTION = 'usernames';
const HANDLE_REGEX = /^[a-z0-9_]{3,20}$/;

export interface StoredKeyPairJwk {
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}

export interface DeviceKeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}

export interface RegistryUser {
  uid: string;
  userId: string;
  displayName: string;
  publicKeyJwk: JsonWebKey;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;
let pendingAuthPromise: Promise<string> | null = null;
let cachedKeyPairPromise: Promise<DeviceKeyPair> | null = null;

function readFirebaseConfig() {
  const apiKey = (import.meta.env.VITE_FIREBASE_API_KEY ?? '').trim();
  const authDomain = (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '').trim();
  const projectId = (import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '').trim();
  const appId = (import.meta.env.VITE_FIREBASE_APP_ID ?? '').trim();
  return { apiKey, authDomain, projectId, appId };
}

export function isRegistryConfigured(): boolean {
  const { apiKey, authDomain, projectId, appId } = readFirebaseConfig();
  return Boolean(apiKey && authDomain && projectId && appId);
}

function getFirebaseApp(): FirebaseApp | null {
  if (!isRegistryConfigured()) {
    return null;
  }
  if (!cachedApp) {
    const existing = getApps();
    cachedApp = existing.length > 0 ? existing[0] : initializeApp(readFirebaseConfig());
  }
  return cachedApp;
}

function getFirebaseAuth(): Auth | null {
  const app = getFirebaseApp();
  if (!app) {
    return null;
  }
  if (!cachedAuth) {
    cachedAuth = getAuth(app);
  }
  return cachedAuth;
}

export function getFirestoreDb(): Firestore | null {
  const app = getFirebaseApp();
  if (!app) {
    return null;
  }
  if (!cachedDb) {
    cachedDb = getFirestore(app);
  }
  return cachedDb;
}

function getOrCreateLocalUid(): string {
  try {
    const existing = localStorage.getItem(LOCAL_UID_STORAGE_KEY);
    if (existing && existing.trim()) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `local_${crypto.randomUUID()}`
        : `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(LOCAL_UID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export async function ensureAnonymousAuth(): Promise<string> {
  const auth = getFirebaseAuth();
  if (!auth) {
    return getOrCreateLocalUid();
  }
  if (auth.currentUser) {
    return auth.currentUser.uid;
  }
  if (!pendingAuthPromise) {
    pendingAuthPromise = signInAnonymously(auth)
      .then((credential) => credential.user.uid)
      .finally(() => {
        pendingAuthPromise = null;
      });
  }
  return pendingAuthPromise;
}

function isValidJwk(value: unknown): value is JsonWebKey {
  return typeof value === 'object' && value !== null && 'kty' in value;
}

async function importEcdsaKeyPair(stored: StoredKeyPairJwk): Promise<DeviceKeyPair> {
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.importKey(
      'jwk',
      stored.publicKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify'],
    ),
    crypto.subtle.importKey(
      'jwk',
      stored.privateKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign'],
    ),
  ]);
  return {
    publicKey,
    privateKey,
    publicKeyJwk: stored.publicKeyJwk,
    privateKeyJwk: stored.privateKeyJwk,
  };
}

async function loadOrGenerateKeyPair(): Promise<DeviceKeyPair> {
  try {
    const raw = localStorage.getItem(KEYPAIR_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredKeyPairJwk>;
      if (isValidJwk(parsed.publicKeyJwk) && isValidJwk(parsed.privateKeyJwk)) {
        return await importEcdsaKeyPair({
          publicKeyJwk: parsed.publicKeyJwk,
          privateKeyJwk: parsed.privateKeyJwk,
        });
      }
    }
  } catch {
    // Regenerate a fresh keypair if stored data is missing or invalid.
  }

  const generated = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );

  const [publicKeyJwk, privateKeyJwk] = await Promise.all([
    crypto.subtle.exportKey('jwk', generated.publicKey),
    crypto.subtle.exportKey('jwk', generated.privateKey),
  ]);

  try {
    const serialized: StoredKeyPairJwk = { publicKeyJwk, privateKeyJwk };
    localStorage.setItem(KEYPAIR_STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    // Continue with the in-memory keypair if localStorage is unavailable.
  }

  return {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    publicKeyJwk,
    privateKeyJwk,
  };
}

export async function getOrCreateKeyPair(): Promise<DeviceKeyPair> {
  if (!cachedKeyPairPromise) {
    cachedKeyPairPromise = loadOrGenerateKeyPair().catch((err) => {
      cachedKeyPairPromise = null;
      throw err;
    });
  }
  return cachedKeyPairPromise;
}

export function normalizeHandle(raw: string): string {
  const normalized = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!HANDLE_REGEX.test(normalized)) {
    throw new Error('User ID must be 3-20 characters (lowercase letters, numbers, and underscores only)');
  }
  return normalized;
}

export async function checkHandleAvailability(handle: string): Promise<boolean> {
  const normalized = normalizeHandle(handle);
  const db = getFirestoreDb();
  if (!db) {
    return true;
  }
  const snap = await getDoc(doc(db, USERNAMES_COLLECTION, normalized));
  return !snap.exists();
}

export async function claimUniqueHandle(
  handle: string,
  displayName: string,
): Promise<RegistryUser> {
  const normalized = normalizeHandle(handle);
  const cleanDisplayName = displayName.trim() || normalized;
  const [uid, { publicKeyJwk }] = await Promise.all([
    ensureAnonymousAuth(),
    getOrCreateKeyPair(),
  ]);

  const db = getFirestoreDb();
  if (!db) {
    return {
      uid,
      userId: normalized,
      displayName: cleanDisplayName,
      publicKeyJwk,
    };
  }

  const ref = doc(db, USERNAMES_COLLECTION, normalized);
  await runTransaction(db, async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists()) {
      throw new Error('This User ID is already taken');
    }
    tx.set(ref, {
      uid,
      publicKeyJwk,
      displayName: cleanDisplayName,
      createdAt: serverTimestamp(),
    });
  });

  return {
    uid,
    userId: normalized,
    displayName: cleanDisplayName,
    publicKeyJwk,
  };
}

export async function lookupUser(handle: string): Promise<RegistryUser | null> {
  const normalized = normalizeHandle(handle);
  const db = getFirestoreDb();
  if (!db) {
    return null;
  }
  const snap = await getDoc(doc(db, USERNAMES_COLLECTION, normalized));
  if (!snap.exists()) {
    return null;
  }
  const data = snap.data();
  if (typeof data.uid !== 'string' || !isValidJwk(data.publicKeyJwk)) {
    return null;
  }
  return {
    uid: data.uid,
    userId: normalized,
    displayName: typeof data.displayName === 'string' && data.displayName.trim()
      ? data.displayName
      : normalized,
    publicKeyJwk: data.publicKeyJwk,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function signOffer(payload: string): Promise<string> {
  const { privateKey } = await getOrCreateKeyPair();
  const encoded = new TextEncoder().encode(payload);
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    privateKey,
    encoded,
  );
  return bytesToBase64(new Uint8Array(signature));
}

export async function verifyOffer(
  payload: string,
  signatureBase64: string,
  publicKeyJwk: JsonWebKey,
): Promise<boolean> {
  try {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      publicKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const encoded = new TextEncoder().encode(payload);
    const signatureBytes = base64ToBytes(signatureBase64);
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: { name: 'SHA-256' } },
      publicKey,
      signatureBytes,
      encoded,
    );
  } catch {
    return false;
  }
}

export function computeMatchCode(
  senderId: string,
  receiverId: string,
  sessionCode: string,
): string {
  const cleanSender = senderId.trim().replace(/^@+/, '').toLowerCase();
  const cleanReceiver = receiverId.trim().replace(/^@+/, '').toLowerCase();
  const cleanSession = sessionCode.trim();
  const digest = sha256(`${cleanSender}:${cleanReceiver}:${cleanSession}`);
  const numeric = parseInt(digest.slice(0, 8), 16) % 10000;
  const digits = numeric.toString().padStart(4, '0');
  return `${digits.slice(0, 2)} ${digits.slice(2, 4)}`;
}
