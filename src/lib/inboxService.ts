import { joinRoom, type Room } from '@trystero-p2p/mqtt';
import { normalizeDocBeamId } from './contacts';
import {
  APP_ID,
  MQTT_RELAY_URLS,
  resolveIceServers,
} from './p2pConfig';
import { hasLiveRelaySocket } from './p2pTransfer';

export const INBOX_ROOM_PREFIX = 'docbeam-inbox-';

export type InboxStatus = 'connecting' | 'online' | 'offline';

export interface RingMessage {
  type: 'RING';
  fromId: string;
  fromName: string;
  fileCount: number;
  totalSize: number;
  sessionCode: string;
}

export interface DeclineMessage {
  type: 'DECLINE';
  sessionCode: string;
}

export interface RingCancelMessage {
  type: 'RING_CANCEL';
  sessionCode: string;
}

export type InboxMessage = RingMessage | DeclineMessage | RingCancelMessage;

function isInboxMessage(value: unknown): value is InboxMessage {
  if (!value || typeof value !== 'object') return false;
  const obj = value as { type?: unknown };
  if (obj.type === 'RING') {
    const r = value as Partial<RingMessage>;
    return (
      typeof r.fromId === 'string' &&
      typeof r.fromName === 'string' &&
      typeof r.fileCount === 'number' &&
      typeof r.totalSize === 'number' &&
      typeof r.sessionCode === 'string'
    );
  }
  if (obj.type === 'DECLINE' || obj.type === 'RING_CANCEL') {
    const d = value as Partial<DeclineMessage>;
    return typeof d.sessionCode === 'string';
  }
  return false;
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
    onRing: (ring: RingMessage, replyDecline: () => void) => void;
    onRingCancel?: (sessionCode: string) => void;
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
    if (raw.type === 'RING') {
      const targetPeerId = ctx.peerId;
      const sessionCode = raw.sessionCode;
      const replyDecline = () => {
        if (left) return;
        void inboxAction
          .send({ type: 'DECLINE', sessionCode }, { target: targetPeerId })
          .catch(() => {
            // Ignore decline send error if sender already hung up
          });
      };
      callbacks.onRing(raw, replyDecline);
      return;
    }
    if (raw.type === 'RING_CANCEL') {
      callbacks.onRingCancel?.(raw.sessionCode);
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

export interface OutgoingRingHandle {
  cancel: (sendCancelMessage?: boolean) => void;
}

export async function ringContact(
  targetIdRaw: string,
  payload: Omit<RingMessage, 'type'>,
  callbacks: {
    onDeclined: () => void;
    onError?: () => void;
  }
): Promise<OutgoingRingHandle> {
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

  const ringMsg: RingMessage = { type: 'RING', ...payload };

  const sendRingToPeer = (peerId: string) => {
    if (closed) return;
    knownPeers.add(peerId);
    void action.send(ringMsg, { target: peerId }).catch(() => {
      // Ignore send failure if peer left
    });
  };

  room.onPeerJoin(({ peerId }) => {
    sendRingToPeer(peerId);
  });

  action.onMessage((raw) => {
    if (closed || !isInboxMessage(raw)) return;
    if (raw.type === 'DECLINE' && raw.sessionCode === payload.sessionCode) {
      closed = true;
      try {
        void room?.leave();
      } catch {
        // Ignore teardown errors
      }
      room = null;
      callbacks.onDeclined();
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
        const cancelMsg: RingCancelMessage = {
          type: 'RING_CANCEL',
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
