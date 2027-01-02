import { Capacitor } from '@capacitor/core';
import { defaultRelayUrls } from '@trystero-p2p/mqtt';

export const PUBLIC_URL_STORAGE_KEY = 'docbeam_public_url';
export const TURN_URL_STORAGE_KEY = 'docbeam_turn_url';
export const AUTO_PAUSE_SLOW_STORAGE_KEY = 'docbeam_auto_pause_slow';
export const DEFAULT_PUBLIC_URL = 'https://docbeam-rho.vercel.app';
export const APP_ID = 'docbeam-p2p-v3';
export const ROOM_ID_PREFIX = 'docbeam-';

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export const MQTT_RELAY_URLS: string[] = [...defaultRelayUrls];

export type ConnectionRoute = 'wifi' | 'direct' | 'relay' | null;

export function getEnvTurnUrl(): string {
  const raw = import.meta.env.VITE_TURN_URL;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function getTurnUrl(): string {
  try {
    const saved = window.localStorage.getItem(TURN_URL_STORAGE_KEY);
    if (saved !== null) {
      return saved.trim();
    }
  } catch {
    // Ignore storage access errors
  }
  return getEnvTurnUrl();
}

export function setTurnUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim();
  try {
    window.localStorage.setItem(TURN_URL_STORAGE_KEY, cleaned);
  } catch {
    // Ignore storage access errors
  }
  return cleaned;
}

export function getAutoPauseSlow(): boolean {
  try {
    return window.localStorage.getItem(AUTO_PAUSE_SLOW_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAutoPauseSlow(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_PAUSE_SLOW_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage access errors
  }
}

function isValidIceServer(value: unknown): value is RTCIceServer {
  if (!value || typeof value !== 'object') return false;
  const urls = (value as { urls?: unknown }).urls;
  if (typeof urls === 'string') return urls.trim().length > 0;
  if (Array.isArray(urls)) {
    return urls.some((u) => typeof u === 'string' && u.trim().length > 0);
  }
  return false;
}

/**
 * Builds WebRTC iceServers using multi-provider STUN defaults and, when
 * configured, fetches an optional TURN relay endpoint with a 3s timeout.
 * Silently falls back to STUN-only on timeout, network error, or bad JSON.
 */
export async function resolveIceServers(overrideTurnUrl?: string): Promise<RTCIceServer[]> {
  const servers: RTCIceServer[] = [...DEFAULT_ICE_SERVERS];
  const endpoint = (overrideTurnUrl ?? getTurnUrl()).trim();
  if (!endpoint) return servers;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpoint);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return servers;
    }
  } catch {
    return servers;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) return servers;

    const payload: unknown = await res.json();
    const list = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as { iceServers?: unknown }).iceServers)
        ? (payload as { iceServers: unknown[] }).iceServers
        : [];

    for (const entry of list) {
      if (isValidIceServer(entry)) {
        servers.push(entry);
      }
    }
  } catch {
    // Silent fallback to STUN-only on timeout/error
  } finally {
    window.clearTimeout(timeoutId);
  }

  return servers;
}

export function getRoomId(roomCode: string): string {
  return `${ROOM_ID_PREFIX}${normalizeRoomCode(roomCode)}`;
}

export async function detectConnectionRoute(
  pc: RTCPeerConnection | null | undefined
): Promise<ConnectionRoute> {
  if (!pc || typeof pc.getStats !== 'function') return null;
  try {
    const stats = await pc.getStats();
    let selectedPairId: string | null = null;
    let fallbackPair: Record<string, unknown> | null = null;
    const pairs = new Map<string, Record<string, unknown>>();
    const candidates = new Map<string, Record<string, unknown>>();

    stats.forEach((report: Record<string, unknown>) => {
      const type = report.type;
      const id = typeof report.id === 'string' ? report.id : '';
      if (type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
        selectedPairId = report.selectedCandidatePairId;
      } else if (type === 'candidate-pair') {
        if (id) pairs.set(id, report);
        if (report.selected === true || (report.nominated === true && report.state === 'succeeded')) {
          fallbackPair = report;
        }
      } else if ((type === 'local-candidate' || type === 'remote-candidate') && id) {
        candidates.set(id, report);
      }
    });

    const activePair =
      (selectedPairId ? pairs.get(selectedPairId) : undefined) ?? fallbackPair;
    if (!activePair) return null;

    const localId =
      typeof activePair.localCandidateId === 'string' ? activePair.localCandidateId : '';
    const remoteId =
      typeof activePair.remoteCandidateId === 'string' ? activePair.remoteCandidateId : '';
    const localType =
      typeof candidates.get(localId)?.candidateType === 'string'
        ? (candidates.get(localId)!.candidateType as string)
        : '';
    const remoteType =
      typeof candidates.get(remoteId)?.candidateType === 'string'
        ? (candidates.get(remoteId)!.candidateType as string)
        : '';

    if (localType === 'relay' || remoteType === 'relay') return 'relay';
    if (
      localType === 'srflx' ||
      localType === 'prflx' ||
      remoteType === 'srflx' ||
      remoteType === 'prflx'
    ) {
      return 'direct';
    }
    if (localType === 'host' || remoteType === 'host') return 'wifi';
    return null;
  } catch {
    return null;
  }
}

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

function isLocalhostOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      url.hostname === '[::1]'
    );
  } catch {
    return true;
  }
}

export function sanitizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_PUBLIC_URL;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProtocol);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return DEFAULT_PUBLIC_URL;
  }
}

export function getPublicWebUrl(): string {
  if (isNativeApp()) {
    try {
      const saved = window.localStorage.getItem(PUBLIC_URL_STORAGE_KEY);
      if (saved && saved.trim().length > 0) {
        return sanitizeBaseUrl(saved);
      }
    } catch {
      // Ignore storage access errors
    }
    return DEFAULT_PUBLIC_URL;
  }

  const origin = window.location.origin;
  if (!isLocalhostOrigin(origin)) {
    return origin.replace(/\/+$/, '');
  }

  return origin.replace(/\/+$/, '');
}

export function setPublicWebUrl(rawUrl: string): string {
  const cleaned = sanitizeBaseUrl(rawUrl);
  try {
    window.localStorage.setItem(PUBLIC_URL_STORAGE_KEY, cleaned);
  } catch {
    // Ignore storage access errors
  }
  return cleaned;
}

/**
 * Generates a unique 6-digit numeric room code, e.g. "482917".
 */
export function generateRoomCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const num = bytes[0] % 1_000_000;
  return num.toString().padStart(6, '0');
}

/**
 * Extracts up to 6 numeric digits from a plain code ("482 917", "482-917")
 * or a shared URL containing "?code=482917".
 */
export function normalizeRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  if (trimmed.includes('code=')) {
    try {
      const parsed = new URL(
        trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\?/, '')}`
      );
      const codeParam = parsed.searchParams.get('code');
      if (codeParam) return normalizeRoomCode(codeParam);
    } catch {
      const match = trimmed.match(/[?&]code=([^&]+)/i);
      if (match?.[1]) return normalizeRoomCode(decodeURIComponent(match[1]));
    }
  }

  return trimmed.replace(/\D/g, '').slice(0, 6);
}

/**
 * Displays a 6-digit code as two readable groups of 3 digits: "482 917".
 */
export function formatRoomCode(raw: string): string {
  const digits = normalizeRoomCode(raw);
  if (digits.length <= 3) return digits;
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

export function buildShareUrl(roomCode: string, baseUrl?: string): string {
  const base = (baseUrl ? sanitizeBaseUrl(baseUrl) : getPublicWebUrl()).replace(/\/+$/, '');
  const digits = normalizeRoomCode(roomCode);
  return `${base}/?code=${encodeURIComponent(digits)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  if (mins > 0) return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  return `${secs}s`;
}
