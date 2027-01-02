import { joinRoom, type Room } from '@trystero-p2p/mqtt';
import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  getSavedContacts,
  tryNormalizeHandle,
  type SavedContact,
  type UserProfile,
} from './contacts';
import {
  getFirestoreDb,
  isRegistryConfigured,
  verifyOffer,
} from './identity';
import {
  APP_ID,
  MQTT_RELAY_URLS,
  resolveIceServers,
} from './p2pConfig';
import { hasLiveRelaySocket } from './p2pTransfer';

export const INBOX_ROOM_PREFIX = 'docbeam-inbox-';
export const MAX_OFFER_AGE_MS = 15 * 60 * 1000;
const MQTT_OFFER_RETRY_MS = 3000;

export type InboxStatus = 'connecting' | 'online' | 'offline';

export interface OfferFileMeta {
  name: string;
  size: number;
}

export interface OfferMessage {
  type: 'OFFER';
  senderUid: string;
  fromUserId: string;
  fromName: string;
  signature: string;
  files: OfferFileMeta[];
  fileCount: number;
  totalSize: number;
  sessionCode: string;
  sentAt: number;
}

export interface OfferAckMessage {
  type: 'OFFER_ACK';
  sessionCode: string;
}

export interface DismissMessage {
  type: 'DISMISS';
  sessionCode: string;
}

export interface OfferCancelMessage {
  type: 'OFFER_CANCEL';
  sessionCode: string;
}

export type InboxMessage =
  | OfferMessage
  | OfferAckMessage
  | DismissMessage
  | OfferCancelMessage;

export function buildOfferCanonicalPayload(params: {
  senderUid: string;
  fromUserId: string;
  sessionCode: string;
  totalSize: number;
  createdAt: number;
  files: OfferFileMeta[];
}): string {
  const fromUserId = tryNormalizeHandle(params.fromUserId) ?? params.fromUserId.trim().toLowerCase();
  return JSON.stringify({
    v: 1,
    senderUid: params.senderUid,
    fromUserId,
    sessionCode: params.sessionCode,
    totalSize: params.totalSize,
    createdAt: params.createdAt,
    files: params.files.map((f) => ({ name: f.name, size: f.size })),
  });
}

function isOfferFileMeta(value: unknown): value is OfferFileMeta {
  if (!value || typeof value !== 'object') return false;
  const f = value as Partial<OfferFileMeta>;
  return (
    typeof f.name === 'string' &&
    typeof f.size === 'number' &&
    Number.isFinite(f.size) &&
    f.size >= 0
  );
}

function isInboxMessage(value: unknown): value is InboxMessage {
  if (!value || typeof value !== 'object') return false;
  const obj = value as { type?: unknown };
  if (obj.type === 'OFFER') {
    const r = value as Partial<OfferMessage>;
    return (
      typeof r.senderUid === 'string' &&
      typeof r.fromUserId === 'string' &&
      typeof r.fromName === 'string' &&
      typeof r.signature === 'string' &&
      Array.isArray(r.files) &&
      r.files.length > 0 &&
      r.files.every(isOfferFileMeta) &&
      typeof r.fileCount === 'number' &&
      typeof r.totalSize === 'number' &&
      typeof r.sessionCode === 'string' &&
      typeof r.sentAt === 'number'
    );
  }
  if (obj.type === 'OFFER_ACK' || obj.type === 'DISMISS' || obj.type === 'OFFER_CANCEL') {
    const d = value as Partial<DismissMessage>;
    return typeof d.sessionCode === 'string';
  }
  return false;
}

function findTrustedContact(fromUserIdRaw: string): SavedContact | null {
  const normalized = tryNormalizeHandle(fromUserIdRaw);
  if (!normalized) return null;
  return getSavedContacts().find((c) => c.userId === normalized) ?? null;
}

async function verifyIncomingOffer(
  offer: OfferMessage,
  requireKeyAndSignature: boolean
): Promise<SavedContact | null> {
  if (Date.now() - offer.sentAt > MAX_OFFER_AGE_MS) {
    return null;
  }
  const contact = findTrustedContact(offer.fromUserId);
  if (!contact) {
    return null;
  }
  if (requireKeyAndSignature || (contact.publicKeyJwk && offer.signature)) {
    if (!contact.publicKeyJwk || !offer.signature) {
      return null;
    }
    const canonical = buildOfferCanonicalPayload({
      senderUid: offer.senderUid,
      fromUserId: offer.fromUserId,
      sessionCode: offer.sessionCode,
      totalSize: offer.totalSize,
      createdAt: offer.sentAt,
      files: offer.files,
    });
    const valid = await verifyOffer(canonical, offer.signature, contact.publicKeyJwk);
    if (!valid) {
      return null;
    }
  }
  return contact;
}

function getInboxRoomId(userId: string): string {
  const normalized = tryNormalizeHandle(userId) ?? userId.trim().toLowerCase();
  return `${INBOX_ROOM_PREFIX}${normalized}`;
}

export interface InboxHandle {
  leave: () => void;
  isAlive: () => boolean;
}

export interface ListenInboxCallbacks {
  onStatus: (status: InboxStatus) => void;
  onOffer: (offer: OfferMessage, contact: SavedContact, replyDismiss: () => void) => void;
  onOfferCancel?: (sessionCode: string) => void;
}

export async function listenToInbox(
  profile: UserProfile,
  callbacks: ListenInboxCallbacks
): Promise<InboxHandle> {
  const myUserId = tryNormalizeHandle(profile.userId);
  let left = false;

  if (!myUserId) {
    callbacks.onStatus('offline');
    return {
      leave: () => {
        left = true;
      },
      isAlive: () => false,
    };
  }

  // Primary channel: Firestore real-time Quiet Inbox listener
  const db = isRegistryConfigured() ? getFirestoreDb() : null;
  if (db && profile.uid) {
    callbacks.onStatus('connecting');
    const offersCol = collection(db, 'inboxes', profile.uid, 'offers');
    const q = query(offersCol, where('status', '==', 'pending'));
    const activePendingCodes = new Set<string>();
    let errored = false;

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        if (left) return;
        errored = false;
        callbacks.onStatus('online');

        const seenInSnapshot = new Set<string>();

        snapshot.docs.forEach((snapDoc) => {
          const data = snapDoc.data();
          const sessionCode =
            typeof data.sessionCode === 'string' && data.sessionCode.trim()
              ? data.sessionCode.trim()
              : snapDoc.id;
          const createdAt = typeof data.createdAt === 'number' ? data.createdAt : 0;
          const filesRaw = Array.isArray(data.files) ? data.files : [];
          if (
            typeof data.senderUid !== 'string' ||
            typeof data.fromUserId !== 'string' ||
            typeof data.fromName !== 'string' ||
            typeof data.signature !== 'string' ||
            typeof data.totalSize !== 'number' ||
            filesRaw.length === 0 ||
            !filesRaw.every(isOfferFileMeta) ||
            createdAt <= 0 ||
            Date.now() - createdAt > MAX_OFFER_AGE_MS
          ) {
            return;
          }

          seenInSnapshot.add(sessionCode);

          const offer: OfferMessage = {
            type: 'OFFER',
            senderUid: data.senderUid,
            fromUserId: data.fromUserId,
            fromName: data.fromName,
            signature: data.signature,
            files: filesRaw,
            fileCount: filesRaw.length,
            totalSize: data.totalSize,
            sessionCode,
            sentAt: createdAt,
          };

          const replyDismiss = () => {
            const offerRef = doc(db, 'inboxes', profile.uid, 'offers', sessionCode);
            void updateDoc(offerRef, { status: 'dismissed' }).catch(() => {
              // Ignore dismiss write failure if already removed/changed
            });
          };

          void verifyIncomingOffer(offer, true).then((contact) => {
            if (left || !contact) return;
            activePendingCodes.add(sessionCode);
            callbacks.onOffer(offer, contact, replyDismiss);
          });
        });

        for (const prevCode of Array.from(activePendingCodes)) {
          if (!seenInSnapshot.has(prevCode)) {
            activePendingCodes.delete(prevCode);
            callbacks.onOfferCancel?.(prevCode);
          }
        }
      },
      () => {
        if (left) return;
        errored = true;
        callbacks.onStatus('offline');
      }
    );

    return {
      leave: () => {
        if (left) return;
        left = true;
        unsubscribe();
      },
      isAlive: () => !left && !errored,
    };
  }

  // Fallback channel: global Trystero MQTT inbox room
  let room: Room | null = null;
  let relayFailed = false;

  callbacks.onStatus('connecting');
  const iceServers = await resolveIceServers();
  if (left) {
    return { leave: () => {}, isAlive: () => false };
  }

  room = joinRoom(
    {
      appId: APP_ID,
      password: myUserId,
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
    getInboxRoomId(myUserId)
  );

  const inboxAction = room.makeAction<InboxMessage>('inbox');

  inboxAction.onMessage((raw, ctx) => {
    if (left || !isInboxMessage(raw)) return;
    if (raw.type === 'OFFER') {
      const targetPeerId = ctx.peerId;
      const sessionCode = raw.sessionCode;
      void verifyIncomingOffer(raw, false).then((contact) => {
        if (left || !contact) return;
        void inboxAction
          .send({ type: 'OFFER_ACK', sessionCode }, { target: targetPeerId })
          .catch(() => {
            // Ignore ACK send error if sender left
          });
        const replyDismiss = () => {
          if (left) return;
          void inboxAction
            .send({ type: 'DISMISS', sessionCode }, { target: targetPeerId })
            .catch(() => {
              // Ignore dismiss send error if sender already left
            });
        };
        callbacks.onOffer(raw, contact, replyDismiss);
      });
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
  contact: SavedContact,
  payload: Omit<OfferMessage, 'type'>,
  callbacks: {
    onDismissed: () => void;
    onError?: () => void;
  }
): Promise<OutgoingOfferHandle> {
  const targetUserId = tryNormalizeHandle(contact.userId);
  let closed = false;

  if (!targetUserId) {
    callbacks.onError?.();
    return { cancel: () => {} };
  }

  // Primary channel: Firestore metadata-only offer doc (zero file bytes)
  const db = isRegistryConfigured() ? getFirestoreDb() : null;
  if (db && contact.uid) {
    const offerRef = doc(db, 'inboxes', contact.uid, 'offers', payload.sessionCode);

    try {
      await setDoc(offerRef, {
        senderUid: payload.senderUid,
        fromUserId: tryNormalizeHandle(payload.fromUserId) ?? payload.fromUserId,
        fromName: payload.fromName,
        signature: payload.signature,
        files: payload.files,
        totalSize: payload.totalSize,
        sessionCode: payload.sessionCode,
        status: 'pending',
        createdAt: payload.sentAt,
      });
    } catch {
      if (!closed) {
        callbacks.onError?.();
      }
      return { cancel: () => {} };
    }

    if (closed) {
      void updateDoc(offerRef, { status: 'cancelled' }).catch(() => {});
      return { cancel: () => {} };
    }

    const unsubscribe = onSnapshot(
      offerRef,
      (snap) => {
        if (closed || !snap.exists()) return;
        const data = snap.data();
        if (data.status === 'dismissed') {
          closed = true;
          unsubscribe();
          callbacks.onDismissed();
        }
      },
      () => {
        if (!closed) {
          callbacks.onError?.();
        }
      }
    );

    return {
      cancel: (sendCancelMessage = true) => {
        if (closed) return;
        closed = true;
        unsubscribe();
        if (sendCancelMessage) {
          void updateDoc(offerRef, { status: 'cancelled' }).catch(() => {
            // Ignore cancel write error if already dismissed/removed
          });
        }
      },
    };
  }

  // Fallback channel: Trystero MQTT inbox room with 3-second offer retry until ACKed
  let room: Room | null = null;
  let retryTimer = 0;
  let acked = false;
  const knownPeers = new Set<string>();

  const iceServers = await resolveIceServers();
  if (closed) return { cancel: () => {} };

  room = joinRoom(
    {
      appId: APP_ID,
      password: targetUserId,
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
    getInboxRoomId(targetUserId)
  );

  const action = room.makeAction<InboxMessage>('inbox');
  const offerMsg: OfferMessage = { type: 'OFFER', ...payload };

  const sendOfferToPeer = (peerId: string) => {
    if (closed || acked) return;
    knownPeers.add(peerId);
    void action.send(offerMsg, { target: peerId }).catch(() => {
      // Ignore send failure if peer left
    });
  };

  const broadcastRetry = () => {
    if (closed || acked) return;
    for (const peerId of knownPeers) {
      void action.send(offerMsg, { target: peerId }).catch(() => {
        // Ignore retry failure
      });
    }
  };

  retryTimer = window.setInterval(broadcastRetry, MQTT_OFFER_RETRY_MS);

  room.onPeerJoin(({ peerId }) => {
    sendOfferToPeer(peerId);
  });

  action.onMessage((raw) => {
    if (closed || !isInboxMessage(raw)) return;
    if (raw.type === 'OFFER_ACK' && raw.sessionCode === payload.sessionCode) {
      acked = true;
      if (retryTimer) {
        window.clearInterval(retryTimer);
        retryTimer = 0;
      }
      return;
    }
    if (raw.type === 'DISMISS' && raw.sessionCode === payload.sessionCode) {
      closed = true;
      if (retryTimer) {
        window.clearInterval(retryTimer);
        retryTimer = 0;
      }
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
      if (retryTimer) {
        window.clearInterval(retryTimer);
        retryTimer = 0;
      }
      if (sendCancelMessage && knownPeers.size > 0) {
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
      window.setTimeout(
        () => {
          try {
            void currentRoom?.leave();
          } catch {
            // Ignore teardown errors
          }
        },
        sendCancelMessage && knownPeers.size > 0 ? 120 : 0
      );
    },
  };
}
