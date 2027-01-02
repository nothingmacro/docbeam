import { Capacitor } from '@capacitor/core';
import type { PeerOptions } from 'peerjs';

export const PUBLIC_URL_STORAGE_KEY = 'docbeam_public_url';
export const DEFAULT_PUBLIC_URL = 'https://docbeam-rho.vercel.app';
export const PEER_ID_PREFIX = 'docbeam-v2-';

export const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export function getPeerOptions(): PeerOptions {
  return {
    debug: 1,
    config: {
      iceServers: ICE_SERVERS,
    },
  };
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

export function roomCodeToPeerId(roomCode: string): string {
  return `${PEER_ID_PREFIX}${normalizeRoomCode(roomCode)}`;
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
