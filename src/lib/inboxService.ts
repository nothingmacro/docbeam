import { joinRoom, type Room } from '@trystero-p2p/mqtt';
import { getSavedContacts, normalizeDocBeamId } from './contacts';
import {
  APP_ID,
  MQTT_RELAY_URLS,
  resolveIceServers,
} from './p2pConfig';
import { hasLiveRelaySocket } from './p2pTransfer';

export const INBOX_ROOM_PREFIX = 'docbeam-inbox-';

export type InboxStatus = 'connecting' | 'online' | 'offline';

export interface OfferFileMeta {
  name: string;
  size: number;
}

export interface OfferMessage {
  type: 'OFFER';
  fromId: string;
  fromName: string;
  files: OfferFileMeta[];
  fileCount: number;
  totalSize: number;
  sessionCode: string;
  sentAt: number;
}

export interface DismissMessage {
  type: 'DISMISS';
  sessionCode: string;
}

export interface OfferCancelMessage {
  type: 'OFFER_CANCEL';
  sessionCode: string;
}

export type InboxMessage = OfferMessage | DismissMessage | OfferCancelMessage;

function isOfferFileMeta(value: unknown): value is OfferFileMeta {
  if (!value || typeof value !== 'object') return false;
  const f = value as Partial<OfferFileMeta>;
  return typeof f.name === 'string' && typeof f.size === 'number' && Number.isFinite(f.size) && f.size >= 0;
}

function isInboxMessage(value: unknown): value is InboxMessage {
  if (!value || typeof value !== 'object') return false;
  const obj = value as { type?: unknown };
  if (obj.type === 'OFFER') {
    const r = value as Partial<OfferMessage>;
    return (
      typeof r.fromId === 'string' &&
      typeof r.fromName === 'string' &&
      Array.isArray(r.files) &&
      r.files.length > 0 &&
      r.files.every(isOfferFileMeta) &&
      typeof r.fileCount === 'number' &&
      typeof r.totalSize === 'number' &&
      typeof r.sessionCode === 'string' &&
      typeof r.sentAt === 'number'
    );
  }
  if (obj.type === 'DISMISS' || obj.type === 'OFFER_CANCEL') {
    const d = value as Partial<DismissMessage>;
    return typeof d.sessionCode === 'string';
  }
  return false;
}

function isTrustedContactId(senderIdRaw: string): boolean {
  const senderId = normalizeDocBeamId(senderIdRaw);
  if (senderId.length !== 8) return false;
  return getSavedContacts().some((c) => normalizeDocBeamId(c.id) === senderId);
}

function getInboxRoomId(docBeamId: string): string {
  return `${INBOX_ROOM_PREFIX}${normalizeDocBeamId(docBeamId)}`;
}

export interface InboxHandle {
  leave: () => void;
  isAlive: () => boolean;
}

export async function listenToInbox(
  myIdRaw: string,
  callbacks: {
    onStatus: (status: InboxStatus) => void;
    onOffer: (offer: OfferMessage, replyDismiss: () => void) => void;
    onOfferCancel?: (sessionCode: string) => void;
  }
): Promise<InboxHandle> {
  const myId = normalizeDocBeamId(myIdRaw);
  let left = false;
  let room: Room | null = null;
  let relayFailed = false;

  if (myId.length !== 8) {
    callbacks.onStatus('offline');
    return {
      leave: () => {
        left = true;
      },
      isAlive: () => false,
    };
  }

  callbacks.onStatus('connecting');
  const iceServers = await resolveIceServers();
  if (left) {
    return { leave: () => {}, isAlive: () => false };
  }

  room = joinRoom(
    {
      appId: APP_ID,
      password: myId,
      maxUsers: 8,
      identity: 'none',
      rtcConfig: {
        iceTransportPolicy: 'all',
        iceServers,
      },
      relayConfig: {
        urls: MQTT_RELAY_URLS,
        redundancy: MQTT_RELAY_URLS.length,
        warnOnRelayFailure: false,
      },
    },
    getInboxRoomId(myId)
  );

  const inboxAction = room.makeAction<InboxMessage>('inbox');

  inboxAction.onMessage((raw, ctx) => {
    if (left || !isInboxMessage(raw)) return;
    if (raw.type === 'OFFER') {
      // Strictly ignore any incoming OFFER whose fromId is NOT in docbeam_contacts
      if (!isTrustedContactId(raw.fromId)) {
        return;
      }
      const targetPeerId = ctx.peerId;
      const sessionCode = raw.sessionCode;
      const replyDismiss = () => {
        if (left) return;
        void inboxAction
          .send({ type: 'DISMISS', sessionCode }, { target: targetPeerId })
          .catch(() => {
            // Ignore dismiss send error if sender already left
          });
      };
      callbacks.onOffer(raw, replyDismiss);
      return;
    }
    if (raw.type === 'OFFER_CANCEL') {
      callbacks.onOfferCancel?.(raw.sessionCode);
    }
  });

  room.onError((err) => {
    if (left) return;
    if (err.code === 'relay-failed') {
      relayFailed = true;
      callbacks.onStatus('offline');
    }
  });

  void room.ready
    .then(() => {
      if (!left && !relayFailed) {
        callbacks.onStatus('online');
      }
    })
    .catch(() => {
      if (!left) {
        relayFailed = true;
        callbacks.onStatus('offline');
      }
    });

  return {
    leave: () => {
      if (left) return;
      left = true;
      try {
        void room?.leave();
      } catch {
        // Ignore teardown errors
      }
      room = null;
    },
    isAlive: () => !left && !relayFailed && room !== null && hasLiveRelaySocket(),
  };
}

export interface OutgoingOfferHandle {
  cancel: (sendCancelMessage?: boolean) => void;
}

export async function sendOfferToContact(
  targetIdRaw: string,
  payload: Omit<OfferMessage, 'type'>,
  callbacks: {
    onDismissed: () => void;
    onError?: () => void;
  }
): Promise<OutgoingOfferHandle> {
  const targetId = normalizeDocBeamId(targetIdRaw);
  let closed = false;
  let room: Room | null = null;
  let inboxAction: ReturnType<Room['makeAction']> | null = null;
  const knownPeers = new Set<string>();

  if (targetId.length !== 8) {
    callbacks.onError?.();
    return { cancel: () => {} };
  }

  const iceServers = await resolveIceServers();
  if (closed) return { cancel: () => {} };

  room = joinRoom(
    {
      appId: APP_ID,
      password: targetId,
      maxUsers: 8,
      identity: 'none',
      rtcConfig: {
        iceTransportPolicy: 'all',
        iceServers,
      },
      relayConfig: {
        urls: MQTT_RELAY_URLS,
        redundancy: MQTT_RELAY_URLS.length,
        warnOnRelayFailure: false,
      },
    },
    getInboxRoomId(targetId)
  );

  const action = room.makeAction<InboxMessage>('inbox');
  inboxAction = action as unknown as ReturnType<Room['makeAction']>;

  const offerMsg: OfferMessage = { type: 'OFFER', ...payload };

  const sendOfferToPeer = (peerId: string) => {
    if (closed) return;
    knownPeers.add(peerId);
    void action.send(offerMsg, { target: peerId }).catch(() => {
      // Ignore send failure if peer left
    });
  };

  room.onPeerJoin(({ peerId }) => {
    sendOfferToPeer(peerId);
  });

  action.onMessage((raw) => {
    if (closed || !isInboxMessage(raw)) return;
    if (raw.type === 'DISMISS' && raw.sessionCode === payload.sessionCode) {
      closed = true;
      try {
        void room?.leave();
      } catch {
        // Ignore teardown errors
      }
      room = null;
      callbacks.onDismissed();
    }
  });

  room.onError((err) => {
    if (closed) return;
    if (err.code === 'relay-failed') {
      callbacks.onError?.();
    }
  });

  return {
    cancel: (sendCancelMessage = true) => {
      if (closed) return;
      closed = true;
      if (sendCancelMessage && inboxAction && knownPeers.size > 0) {
        const cancelMsg: OfferCancelMessage = {
          type: 'OFFER_CANCEL',
          sessionCode: payload.sessionCode,
        };
        for (const peerId of knownPeers) {
          void action.send(cancelMsg, { target: peerId }).catch(() => {
            // Ignore cancel send errors
          });
        }
      }
      const currentRoom = room;
      room = null;
      window.setTimeout(() => {
        try {
          void currentRoom?.leave();
        } catch {
          // Ignore teardown errors
        }
      }, sendCancelMessage && knownPeers.size > 0 ? 120 : 0);
    },
  };
}
