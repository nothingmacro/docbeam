import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';

export interface IncomingOfferNotification {
  fromUserId: string;
  fileCount: number;
  totalSizeLabel: string;
  matchCode: string;
  sessionCode: string;
}

const notifiedSessionCodes = new Set<string>();
const tapHandlers = new Set<() => void>();

function hashToNotificationId(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  const positive = Math.abs(hash) % 2147483647;
  return positive === 0 ? 1 : positive;
}

function invokeTapHandlers(): void {
  for (const handler of tapHandlers) {
    handler();
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    try {
      const current = await LocalNotifications.checkPermissions();
      if (current.display === 'granted') {
        return true;
      }
      const requested = await LocalNotifications.requestPermissions();
      return requested.display === 'granted';
    } catch {
      return false;
    }
  }

  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission === 'granted') {
    return true;
  }
  if (Notification.permission === 'denied') {
    return false;
  }
  try {
    const result = await Notification.requestPermission();
    return result === 'granted';
  } catch {
    return false;
  }
}

export async function notifyIncomingOffer({
  fromUserId,
  fileCount,
  totalSizeLabel,
  matchCode,
  sessionCode,
}: IncomingOfferNotification): Promise<void> {
  const key = sessionCode.trim();
  if (!key || notifiedSessionCodes.has(key)) {
    return;
  }
  notifiedSessionCodes.add(key);

  const cleanFrom = fromUserId.trim().replace(/^@+/, '');
  const title = `Incoming files from @${cleanFrom}`;
  const body = `${fileCount} file(s) (${totalSizeLabel}) • Verify: ${matchCode} — Tap to Accept or Reject`;

  if (Capacitor.isNativePlatform()) {
    try {
      const perms = await LocalNotifications.checkPermissions();
      if (perms.display !== 'granted') {
        return;
      }
      await LocalNotifications.schedule({
        notifications: [
          {
            id: hashToNotificationId(key),
            title,
            body,
            extra: { sessionCode: key, fromUserId: cleanFrom },
          },
        ],
      });
    } catch {
      // Ignore notification delivery errors so transfers are never blocked.
    }
    return;
  }

  if (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'granted'
  ) {
    try {
      const notification = new Notification(title, {
        body,
        tag: `docbeam-offer-${key}`,
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
        invokeTapHandlers();
      };
    } catch {
      // Ignore browsers that disallow constructing Notification directly.
    }
  }
}

export function registerNotificationTapHandler(onTap: () => void): () => void {
  tapHandlers.add(onTap);

  let disposed = false;
  let handle: PluginListenerHandle | null = null;

  if (Capacitor.isNativePlatform()) {
    void LocalNotifications.addListener('localNotificationActionPerformed', () => {
      if (!disposed) {
        onTap();
      }
    }).then((listener) => {
      if (disposed) {
        void listener.remove();
      } else {
        handle = listener;
      }
    }).catch(() => {
      // Ignore native listener setup failures on unsupported environments.
    });
  }

  return () => {
    disposed = true;
    tapHandlers.delete(onTap);
    if (handle) {
      void handle.remove();
      handle = null;
    }
  };
}
