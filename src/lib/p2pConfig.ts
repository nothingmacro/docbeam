import { Capacitor } from '@capacitor/core';
import type { PeerOptions } from 'peerjs';

export const PUBLIC_URL_STORAGE_KEY = 'docbeam_public_url';
export const DEFAULT_PUBLIC_URL = 'https://docbeam.vercel.app';
export const PEER_ID_PREFIX = 'docbeam-v1-';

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

const ROOM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateRoomCode(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return `DB-${suffix}`;
}

export function normalizeRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  // Support pasting a full share link such as https://docbeam.vercel.app/?code=DB-7K9P
  if (trimmed.includes('code=')) {
    try {
      const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\?/, '')}`);
      const codeParam = parsed.searchParams.get('code');
      if (codeParam) return normalizeRoomCode(codeParam);
    } catch {
      const match = trimmed.match(/[?&]code=([^&]+)/i);
      if (match?.[1]) return normalizeRoomCode(decodeURIComponent(match[1]));
    }
  }

  const alnum = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!alnum) return '';
  if (alnum.length === 4) {
    return `DB${alnum}`;
  }
  return alnum;
}

export function formatRoomCode(raw: string): string {
  const norm = normalizeRoomCode(raw);
  if (norm.startsWith('DB') && norm.length === 6) {
    return `DB-${norm.slice(2)}`;
  }
  return norm;
}

export function roomCodeToPeerId(roomCode: string): string {
  return `${PEER_ID_PREFIX}${normalizeRoomCode(roomCode)}`;
}

export function buildShareUrl(roomCode: string, baseUrl?: string): string {
  const base = (baseUrl ? sanitizeBaseUrl(baseUrl) : getPublicWebUrl()).replace(/\/+$/, '');
  const formatted = formatRoomCode(roomCode);
  return `${base}/?code=${encodeURIComponent(formatted)}`;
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
