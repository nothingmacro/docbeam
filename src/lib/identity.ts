import { Capacitor } from '@capacitor/core';
import { Device } from '@capacitor/device';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  getFirestore,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { sha256 } from 'js-sha256';

const KEYPAIR_STORAGE_KEY = 'docbeam_keypair';
const PROFILE_STORAGE_KEY = 'docbeam_profile';
const RECOVERY_KEY_STORAGE_KEY = 'docbeam_recovery_key';
const WEB_DEVICE_CREDS_STORAGE_KEY = 'docbeam_web_device_creds';
const LOCAL_UID_STORAGE_KEY = 'docbeam_local_uid';
const USERNAMES_COLLECTION = 'usernames';
const DEVICES_COLLECTION = 'devices';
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

export interface RecoveryKeyData {
  version?: number;
  handle: string;
  email: string;
  secret: string;
}

interface DeviceCredentials {
  email: string;
  secret: string;
  isDeviceBound: boolean;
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

function generateRandomHex32(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function getDeviceCredentials(): Promise<DeviceCredentials> {
  if (Capacitor.isNativePlatform()) {
    const { identifier } = await Device.getId();
    const cleanId = identifier.trim();
    if (cleanId) {
      const idHash = sha256(`docbeam-v1-id:${cleanId}`).slice(0, 32);
      const secret = sha256(`docbeam-v1-secret:${cleanId}`).slice(0, 32);
      return {
        email: `dev_${idHash}@device.docbeam.app`,
        secret,
        isDeviceBound: true,
      };
    }
  }

  try {
    const raw = localStorage.getItem(WEB_DEVICE_CREDS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DeviceCredentials>;
      if (
        typeof parsed.email === 'string' &&
        parsed.email.trim() &&
        typeof parsed.secret === 'string' &&
        parsed.secret.length >= 16
      ) {
        return {
          email: parsed.email.trim(),
          secret: parsed.secret,
          isDeviceBound: false,
        };
      }
    }
  } catch {
    // Regenerate web credentials if stored JSON is invalid.
  }

  const creds: DeviceCredentials = {
    email: `web_${generateRandomHex32()}@device.docbeam.app`,
    secret: generateRandomHex32(),
    isDeviceBound: false,
  };
  try {
    localStorage.setItem(
      WEB_DEVICE_CREDS_STORAGE_KEY,
      JSON.stringify({ email: creds.email, secret: creds.secret }),
    );
  } catch {
    // Continue in memory if localStorage is unavailable.
  }
  return creds;
}

function saveRecoveryKeyToStorage(data: { handle: string; email: string; secret: string }): void {
  try {
    localStorage.setItem(RECOVERY_KEY_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage access errors.
  }
}

function readRecoveryKeyFromStorage(): { handle: string; email: string; secret: string } | null {
  try {
    const raw = localStorage.getItem(RECOVERY_KEY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoveryKeyData>;
    if (
      typeof parsed.handle === 'string' &&
      parsed.handle.trim() &&
      typeof parsed.email === 'string' &&
      parsed.email.trim() &&
      typeof parsed.secret === 'string' &&
      parsed.secret.trim()
    ) {
      return {
        handle: normalizeHandle(parsed.handle),
        email: parsed.email.trim(),
        secret: parsed.secret.trim(),
      };
    }
  } catch {
    // Ignore malformed recovery data.
  }
  return null;
}

function saveProfileToStorage(profile: RegistryUser): void {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage access errors.
  }
}

async function writeRecoveryKeyFileSilently(data: {
  handle: string;
  email: string;
  secret: string;
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    return;
  }
  try {
    const content = JSON.stringify(
      { version: 1, handle: data.handle, email: data.email, secret: data.secret },
      null,
      2,
    );
    await Filesystem.writeFile({
      path: `DocBeam/${data.handle}.docbeamkey`,
      data: content,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  } catch {
    // Silently ignore Android permission or filesystem errors.
  }
}

function getAuthErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : '';
  }
  return '';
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

async function generateAndStoreKeyPair(): Promise<DeviceKeyPair> {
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

  const pair: DeviceKeyPair = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    publicKeyJwk,
    privateKeyJwk,
  };
  cachedKeyPairPromise = Promise.resolve(pair);
  return pair;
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

  return generateAndStoreKeyPair();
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

async function signInOrCreateDeviceUser(auth: Auth, creds: DeviceCredentials): Promise<string> {
  if (auth.currentUser && auth.currentUser.email === creds.email) {
    return auth.currentUser.uid;
  }
  try {
    const signedIn = await signInWithEmailAndPassword(auth, creds.email, creds.secret);
    return signedIn.user.uid;
  } catch (err) {
    const code = getAuthErrorCode(err);
    if (
      code === 'auth/user-not-found' ||
      code === 'auth/invalid-credential' ||
      code === 'auth/invalid-login-credentials'
    ) {
      const created = await createUserWithEmailAndPassword(auth, creds.email, creds.secret);
      return created.user.uid;
    }
    throw err;
  }
}

export async function tryAutoRestoreProfile(): Promise<RegistryUser | null> {
  if (!Capacitor.isNativePlatform() || !isRegistryConfigured()) {
    return null;
  }
  try {
    if (localStorage.getItem(PROFILE_STORAGE_KEY)) {
      return null;
    }
  } catch {
    return null;
  }

  try {
    const auth = getFirebaseAuth();
    const db = getFirestoreDb();
    if (!auth || !db) {
      return null;
    }

    const creds = await getDeviceCredentials();
    if (!creds.isDeviceBound) {
      return null;
    }

    const credential = await signInWithEmailAndPassword(auth, creds.email, creds.secret);
    const uid = credential.user.uid;

    const deviceSnap = await getDoc(doc(db, DEVICES_COLLECTION, uid));
    if (!deviceSnap.exists()) {
      return null;
    }
    const deviceData = deviceSnap.data();
    const handle = typeof deviceData.handle === 'string' ? normalizeHandle(deviceData.handle) : '';
    if (!handle) {
      return null;
    }

    const usernameRef = doc(db, USERNAMES_COLLECTION, handle);
    const usernameSnap = await getDoc(usernameRef);
    if (!usernameSnap.exists()) {
      return null;
    }
    const usernameData = usernameSnap.data();
    if (usernameData.uid !== uid) {
      return null;
    }

    const displayName =
      typeof deviceData.displayName === 'string' && deviceData.displayName.trim()
        ? deviceData.displayName.trim()
        : typeof usernameData.displayName === 'string' && usernameData.displayName.trim()
          ? usernameData.displayName.trim()
          : handle;

    const { publicKeyJwk } = await generateAndStoreKeyPair();
    await updateDoc(usernameRef, { publicKeyJwk });

    const profile: RegistryUser = {
      uid,
      userId: handle,
      displayName,
      publicKeyJwk,
    };
    saveProfileToStorage(profile);
    saveRecoveryKeyToStorage({ handle, email: creds.email, secret: creds.secret });
    void writeRecoveryKeyFileSilently({ handle, email: creds.email, secret: creds.secret });
    return profile;
  } catch {
    return null;
  }
}

export async function claimUniqueHandle(
  handle: string,
  displayName: string,
): Promise<RegistryUser> {
  const normalized = normalizeHandle(handle);
  const cleanDisplayName = displayName.trim() || normalized;
  const auth = getFirebaseAuth();
  const db = getFirestoreDb();

  if (!db || !auth) {
    const [uid, { publicKeyJwk }] = await Promise.all([
      ensureAnonymousAuth(),
      getOrCreateKeyPair(),
    ]);
    return {
      uid,
      userId: normalized,
      displayName: cleanDisplayName,
      publicKeyJwk,
    };
  }

  const creds = await getDeviceCredentials();
  const [uid, { publicKeyJwk }] = await Promise.all([
    signInOrCreateDeviceUser(auth, creds),
    getOrCreateKeyPair(),
  ]);

  const usernameRef = doc(db, USERNAMES_COLLECTION, normalized);
  const deviceRef = doc(db, DEVICES_COLLECTION, uid);
  await runTransaction(db, async (tx) => {
    const existing = await tx.get(usernameRef);
    if (existing.exists()) {
      throw new Error('This User ID is already taken');
    }
    tx.set(usernameRef, {
      uid,
      publicKeyJwk,
      displayName: cleanDisplayName,
      createdAt: serverTimestamp(),
    });
    tx.set(deviceRef, {
      handle: normalized,
      displayName: cleanDisplayName,
      updatedAt: serverTimestamp(),
    });
  });

  const recovery = { handle: normalized, email: creds.email, secret: creds.secret };
  saveRecoveryKeyToStorage(recovery);
  if (Capacitor.isNativePlatform()) {
    await writeRecoveryKeyFileSilently(recovery);
  }

  return {
    uid,
    userId: normalized,
    displayName: cleanDisplayName,
    publicKeyJwk,
  };
}

export async function downloadRecoveryKeyFile(): Promise<boolean> {
  const recovery = readRecoveryKeyFromStorage();
  if (!recovery) {
    throw new Error('No recovery key found on this device');
  }

  const fileName = `${recovery.handle}.docbeamkey`;
  const content = JSON.stringify(
    {
      version: 1,
      handle: recovery.handle,
      email: recovery.email,
      secret: recovery.secret,
    },
    null,
    2,
  );

  if (Capacitor.isNativePlatform()) {
    let writtenUri: string | null = null;
    try {
      const result = await Filesystem.writeFile({
        path: `DocBeam/${fileName}`,
        data: content,
        directory: Directory.Documents,
        encoding: Encoding.UTF8,
        recursive: true,
      });
      writtenUri = result.uri;
    } catch {
      const fallback = await Filesystem.writeFile({
        path: fileName,
        data: content,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      writtenUri = fallback.uri;
    }

    if (writtenUri) {
      try {
        await Share.share({
          title: fileName,
          files: [writtenUri],
          dialogTitle: fileName,
        });
      } catch {
        // User dismissed share sheet; file is already saved.
      }
    }
    return true;
  }

  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export async function restoreFromKeyFile(jsonText: string): Promise<RegistryUser> {
  let parsed: Partial<RecoveryKeyData>;
  try {
    parsed = JSON.parse(jsonText) as Partial<RecoveryKeyData>;
  } catch {
    throw new Error('Invalid .docbeamkey file');
  }

  if (
    (parsed.version !== undefined && parsed.version !== 1) ||
    typeof parsed.handle !== 'string' ||
    typeof parsed.email !== 'string' ||
    typeof parsed.secret !== 'string' ||
    !parsed.email.trim() ||
    !parsed.secret.trim()
  ) {
    throw new Error('Invalid .docbeamkey file');
  }

  const handle = normalizeHandle(parsed.handle);
  const email = parsed.email.trim();
  const secret = parsed.secret.trim();

  const auth = getFirebaseAuth();
  const db = getFirestoreDb();
  if (!auth || !db) {
    throw new Error('Registry is not configured');
  }

  const credential = await signInWithEmailAndPassword(auth, email, secret);
  const uid = credential.user.uid;

  const usernameRef = doc(db, USERNAMES_COLLECTION, handle);
  const usernameSnap = await getDoc(usernameRef);
  if (!usernameSnap.exists()) {
    throw new Error('This User ID no longer exists');
  }
  const usernameData = usernameSnap.data();
  if (usernameData.uid !== uid) {
    throw new Error('Recovery key does not match this User ID');
  }

  const displayName =
    typeof usernameData.displayName === 'string' && usernameData.displayName.trim()
      ? usernameData.displayName.trim()
      : handle;

  const { publicKeyJwk } = await generateAndStoreKeyPair();
  await updateDoc(usernameRef, { publicKeyJwk });

  try {
    await setDoc(
      doc(db, DEVICES_COLLECTION, uid),
      {
        handle,
        displayName,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  } catch {
    // Non-fatal: username public key is already refreshed.
  }

  const profile: RegistryUser = {
    uid,
    userId: handle,
    displayName,
    publicKeyJwk,
  };
  saveProfileToStorage(profile);
  const recovery = { handle, email, secret };
  saveRecoveryKeyToStorage(recovery);
  if (Capacitor.isNativePlatform()) {
    void writeRecoveryKeyFileSilently(recovery);
  }
  return profile;
}

export async function deleteMyUserId(handle: string): Promise<void> {
  const normalized = handle.trim().replace(/^@+/, '').toLowerCase();
  const auth = getFirebaseAuth();
  const db = getFirestoreDb();

  if (auth && db) {
    let uid = auth.currentUser?.uid ?? null;
    if (!uid) {
      const recovery = readRecoveryKeyFromStorage();
      if (recovery) {
        try {
          const res = await signInWithEmailAndPassword(auth, recovery.email, recovery.secret);
          uid = res.user.uid;
        } catch {
          // Ignore sign-in fallback error.
        }
      }
    }
    if (!uid) {
      try {
        const creds = await getDeviceCredentials();
        const res = await signInWithEmailAndPassword(auth, creds.email, creds.secret);
        uid = res.user.uid;
      } catch {
        // Ignore sign-in fallback error.
      }
    }

    if (uid) {
      if (HANDLE_REGEX.test(normalized)) {
        const usernameRef = doc(db, USERNAMES_COLLECTION, normalized);
        const snap = await getDoc(usernameRef);
        if (snap.exists() && snap.data().uid === uid) {
          await deleteDoc(usernameRef);
        }
      }
      try {
        await deleteDoc(doc(db, DEVICES_COLLECTION, uid));
      } catch {
        // Ignore if device doc does not exist.
      }
    }
  }

  try {
    localStorage.removeItem(PROFILE_STORAGE_KEY);
    localStorage.removeItem(KEYPAIR_STORAGE_KEY);
    localStorage.removeItem(RECOVERY_KEY_STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }
  cachedKeyPairPromise = null;

  if (auth) {
    try {
      await signOut(auth);
    } catch {
      // Ignore sign-out errors.
    }
  }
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
