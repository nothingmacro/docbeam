import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  Copy,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FilePlus2,
  FileText,
  FileVideo,
  Pause,
  Play,
  RefreshCw,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  UserPlus,
  X,
} from 'lucide-react';
import { formatHandle, tryNormalizeHandle, type SavedContact, type UserProfile } from '../lib/contacts';
import { shareTextOrUrl } from '../lib/fileWriter';
import { buildOfferCanonicalPayload, sendOfferToContact, type OutgoingOfferHandle } from '../lib/inboxService';
import type { Strings } from '../lib/i18n';
import { computeMatchCode, isRegistryConfigured, lookupUser, signOffer } from '../lib/identity';
import type { SaveContactInput } from './ContactsModal';
import {
  buildShareUrl,
  detectConnectionRoute,
  formatBytes,
  formatDuration,
  formatRoomCode,
  generateRoomCode,
  getAutoPauseSlow,
  isNativeApp,
  setAutoPauseSlow,
  type ConnectionRoute,
} from '../lib/p2pConfig';
import {
  CHUNK_SIZE,
  SLOW_SPEED_DURATION_MS,
  SLOW_SPEED_THRESHOLD_BPS,
  compressChunk,
  computeQueueProgress,
  createAsyncSha256Hasher,
  createWakeLockController,
  getTotalBlocks,
  hasLiveRelaySocket,
  isControlMessage,
  openDocBeamRoom,
  probeLosslessCompression,
  safeSendControl,
  sendChunkSlices,
  type DocBeamSession,
  type FileEndMessage,
  type FileStartMessage,
  type QueueMetaMessage,
  type TransferProgress,
  type TransferStatus,
} from '../lib/p2pTransfer';

interface QueuedFile {
  id: string;
  file: File;
}

interface SendPanelProps {
  t: Strings;
  publicUrl: string;
  profile: UserProfile;
  contacts: SavedContact[];
  targetContact?: SavedContact | null;
  onSaveContact: (contact: SaveContactInput) => void;
  onBack: () => void;
}

function renderFileIcon(file: File) {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  if (
    type === 'application/pdf' ||
    type.startsWith('text/') ||
    /\.(pdf|docx?|txt|rtf|odt|md|csv|xlsx?|pptx?)$/.test(name)
  ) {
    return <FileText className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|heic|bmp)$/.test(name)) {
    return <FileImage className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (type.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi)$/.test(name)) {
    return <FileVideo className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (type.startsWith('audio/') || /\.(mp3|wav|m4a|flac|ogg|aac)$/.test(name)) {
    return <FileAudio className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (/\.(zip|tar|gz|7z|rar)$/.test(name)) {
    return <FileArchive className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  return <FileIcon className="h-4 w-4 shrink-0 text-[#78716C]" />;
}

export function SendPanel({
  t,
  publicUrl,
  profile,
  contacts,
  targetContact = null,
  onSaveContact,
  onBack,
}: SendPanelProps) {
  const native = isNativeApp();
  const isDirectContact = Boolean(targetContact);

  const [roomCode, setRoomCode] = useState<string>(() => generateRoomCode());
  const [roomEpoch, setRoomEpoch] = useState<number>(0);
  const [roomActive, setRoomActive] = useState<boolean>(() => !isDirectContact);
  const [isRequestSent, setIsRequestSent] = useState<boolean>(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'link' | null>(null);

  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [status, setStatus] = useState<TransferStatus>(() =>
    isDirectContact ? 'idle' : 'waiting'
  );
  const [route, setRoute] = useState<ConnectionRoute>(null);
  const [remotePeer, setRemotePeer] = useState<{ userId: string; name: string } | null>(null);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [autoPauseEnabled, setAutoPauseEnabled] = useState<boolean>(() => getAutoPauseSlow());
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [doneSummary, setDoneSummary] = useState<{
    files: number;
    bytes: number;
    savedBytes: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const sessionRef = useRef<DocBeamSession | null>(null);
  const offerHandleRef = useRef<OutgoingOfferHandle | null>(null);
  const connectedPeerIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wakeLockRef = useRef(createWakeLockController());

  const queueRef = useRef<QueuedFile[]>([]);
  const queueIdRef = useRef<string>('');
  const currentFileIndexRef = useRef<number>(0);
  const priorBytesRef = useRef<number>(0);
  const totalBytesRef = useRef<number>(0);
  const startedAtRef = useRef<number>(0);
  const startQueueBytesRef = useRef<number>(0);
  const latestQueueBytesRef = useRef<number>(0);
  const rawBytesSentRef = useRef<number>(0);
  const wireBytesSentRef = useRef<number>(0);
  const verifiedBlocksRef = useRef<number>(0);
  const compressedMapRef = useRef<Map<number, boolean>>(new Map());
  const abortedRef = useRef<boolean>(false);
  const pausedRef = useRef<boolean>(false);
  const transferringRef = useRef<boolean>(false);
  const batchCompletedRef = useRef<boolean>(false);
  const sendingFileLoopRef = useRef<boolean>(false);
  const relayErroredRef = useRef<boolean>(false);
  const speedSamplesRef = useRef<Array<{ t: number; bytes: number }>>([]);
  const slowSinceRef = useRef<number | null>(null);
  const autoPauseEnabledRef = useRef<boolean>(autoPauseEnabled);
  const profileRef = useRef<UserProfile>(profile);
  const targetContactRef = useRef<SavedContact | null>(targetContact);
  const tRef = useRef(t);
  tRef.current = t;
  autoPauseEnabledRef.current = autoPauseEnabled;
  profileRef.current = profile;
  targetContactRef.current = targetContact;

  const formattedCode = formatRoomCode(roomCode);
  const shareUrl = buildShareUrl(roomCode, native ? publicUrl : undefined);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  // Stop outgoing offer request helper
  const stopOffer = useCallback((sendCancel: boolean) => {
    if (offerHandleRef.current) {
      offerHandleRef.current.cancel(sendCancel);
      offerHandleRef.current = null;
    }
    setIsRequestSent(false);
  }, []);

  useEffect(() => {
    return () => {
      stopOffer(true);
    };
  }, [stopOffer]);

  // Generate QR code immediately whenever in Stranger mode
  useEffect(() => {
    if (isDirectContact) return;
    let cancelled = false;
    QRCode.toDataURL(shareUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#1C1917', light: '#FFFFFF' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [isDirectContact, shareUrl]);

  const waitWhilePaused = useCallback(async () => {
    while (pausedRef.current && !abortedRef.current) {
      await new Promise((r) => window.setTimeout(r, 120));
    }
  }, []);

  const triggerPause = useCallback((pauseNotice?: string) => {
    if (pausedRef.current) return;
    pausedRef.current = true;
    slowSinceRef.current = null;
    setIsPaused(true);
    if (pauseNotice) setNotice(pauseNotice);
    void safeSendControl(sessionRef.current, connectedPeerIdRef.current, { type: 'PAUSE' });
    void wakeLockRef.current.release();
    setStatus('paused');
  }, []);

  const sendFileStartForIndex = useCallback(
    async (session: DocBeamSession, peerId: string, fileIndex: number) => {
      const items = queueRef.current;
      if (abortedRef.current || connectedPeerIdRef.current !== peerId || fileIndex >= items.length) {
        return;
      }

      const file = items[fileIndex].file;
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const totalBlocks = getTotalBlocks(totalChunks);

      let compressed = compressedMapRef.current.get(fileIndex);
      if (compressed === undefined) {
        compressed = await probeLosslessCompression(file);
        compressedMapRef.current.set(fileIndex, compressed);
      }

      if (abortedRef.current || connectedPeerIdRef.current !== peerId) return;

      currentFileIndexRef.current = fileIndex;
      verifiedBlocksRef.current = 0;

      const startMsg: FileStartMessage = {
        type: 'FILE_START',
        queueId: queueIdRef.current,
        fileIndex,
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
        totalChunks,
        totalBlocks,
        compressed,
      };
      await safeSendControl(session, peerId, startMsg);
    },
    []
  );

  const beginQueueHandshake = useCallback(
    async (session: DocBeamSession, peerId: string) => {
      const items = queueRef.current;
      if (connectedPeerIdRef.current !== peerId || items.length === 0) return;

      abortedRef.current = false;
      pausedRef.current = false;
      transferringRef.current = true;
      batchCompletedRef.current = false;
      setIsPaused(false);
      setNotice(null);
      setDoneSummary(null);

      const newQueueId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      queueIdRef.current = newQueueId;
      currentFileIndexRef.current = 0;
      priorBytesRef.current = 0;
      totalBytesRef.current = items.reduce((sum, q) => sum + q.file.size, 0);
      const now = Date.now();
      startedAtRef.current = now;
      startQueueBytesRef.current = 0;
      latestQueueBytesRef.current = 0;
      speedSamplesRef.current = [{ t: now, bytes: 0 }];
      slowSinceRef.current = null;
      rawBytesSentRef.current = 0;
      wireBytesSentRef.current = 0;
      verifiedBlocksRef.current = 0;
      compressedMapRef.current.clear();

      setStatus('transferring');
      void wakeLockRef.current.acquire();

      const queueMeta: QueueMetaMessage = {
        type: 'QUEUE_META',
        queueId: newQueueId,
        totalFiles: items.length,
        totalBytes: totalBytesRef.current,
      };
      await safeSendControl(session, peerId, queueMeta);

      await sendFileStartForIndex(session, peerId, 0);
    },
    [sendFileStartForIndex]
  );

  const streamSingleFileFromChunk = useCallback(
    async (session: DocBeamSession, peerId: string, fileIndex: number, startChunk: number) => {
      const items = queueRef.current;
      if (abortedRef.current || connectedPeerIdRef.current !== peerId || fileIndex >= items.length) {
        return;
      }
      if (sendingFileLoopRef.current) return;

      const file = items[fileIndex].file;
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const totalBlocks = getTotalBlocks(totalChunks);
      const safeStart = Math.max(0, Math.min(startChunk, totalChunks));
      const compressed = compressedMapRef.current.get(fileIndex) ?? false;

      sendingFileLoopRef.current = true;
      const hasher = createAsyncSha256Hasher();
      try {
        if (safeStart > 0) {
          for (let i = 0; i < safeStart; i++) {
            if (abortedRef.current || connectedPeerIdRef.current !== peerId) return;
            const offset = i * CHUNK_SIZE;
            const end = Math.min(offset + CHUNK_SIZE, file.size);
            const rawSlice = new Uint8Array(await file.slice(offset, end).arrayBuffer());
            hasher.update(rawSlice);
          }
          const resumedBytes =
            priorBytesRef.current + Math.min(safeStart * CHUNK_SIZE, file.size);
          const now = Date.now();
          startQueueBytesRef.current = resumedBytes;
          latestQueueBytesRef.current = resumedBytes;
          startedAtRef.current = now;
          speedSamplesRef.current = [{ t: now, bytes: resumedBytes }];
          slowSinceRef.current = null;
        }

        let lastEmitMs = 0;
        let fileBytesSent = Math.min(safeStart * CHUNK_SIZE, file.size);

        if (file.size === 0 && safeStart === 0) {
          const ok = await sendChunkSlices(
            session,
            peerId,
            queueIdRef.current,
            fileIndex,
            0,
            new Uint8Array(0),
            () => abortedRef.current || connectedPeerIdRef.current !== peerId
          );
          if (!ok) return;
        } else {
          for (let chunkIndex = safeStart; chunkIndex < totalChunks; chunkIndex++) {
            await waitWhilePaused();
            if (abortedRef.current || connectedPeerIdRef.current !== peerId) return;

            const offset = chunkIndex * CHUNK_SIZE;
            const end = Math.min(offset + CHUNK_SIZE, file.size);
            const rawBytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());

            if (abortedRef.current || connectedPeerIdRef.current !== peerId) return;

            hasher.update(rawBytes);

            const wireBytes = compressed ? compressChunk(rawBytes) : rawBytes;
            rawBytesSentRef.current += rawBytes.byteLength;
            wireBytesSentRef.current += wireBytes.byteLength;

            const ok = await sendChunkSlices(
              session,
              peerId,
              queueIdRef.current,
              fileIndex,
              chunkIndex,
              wireBytes,
              () => abortedRef.current || connectedPeerIdRef.current !== peerId
            );
            if (!ok) return;

            fileBytesSent = end;
            const queueBytesDone = Math.min(
              priorBytesRef.current + fileBytesSent,
              totalBytesRef.current
            );
            latestQueueBytesRef.current = queueBytesDone;

            const now = Date.now();
            if (now - lastEmitMs >= 80 || chunkIndex === totalChunks - 1) {
              lastEmitMs = now;
              speedSamplesRef.current.push({ t: now, bytes: queueBytesDone });
              const cutoff = now - 3500;
              while (
                speedSamplesRef.current.length > 2 &&
                speedSamplesRef.current[0].t < cutoff
              ) {
                speedSamplesRef.current.shift();
              }

              setProgress(
                computeQueueProgress({
                  fileIndex,
                  totalFiles: items.length,
                  fileName: file.name,
                  fileBytesDone: fileBytesSent,
                  fileTotalBytes: file.size,
                  priorQueueBytes: priorBytesRef.current,
                  queueTotalBytes: totalBytesRef.current,
                  startedAtMs: startedAtRef.current,
                  startQueueBytes: startQueueBytesRef.current,
                  compressed,
                  rawBytesProcessed: rawBytesSentRef.current,
                  wireBytesProcessed: wireBytesSentRef.current,
                  verifiedBlocks: verifiedBlocksRef.current,
                  totalBlocks,
                })
              );
            }
          }
        }

        if (abortedRef.current || connectedPeerIdRef.current !== peerId) return;

        const hex = await hasher.digest();
        if (abortedRef.current || connectedPeerIdRef.current !== peerId) return;

        const fileEnd: FileEndMessage = {
          type: 'FILE_END',
          queueId: queueIdRef.current,
          fileIndex,
          sha256: hex,
        };
        await safeSendControl(session, peerId, fileEnd);
      } catch (err) {
        if (!abortedRef.current && connectedPeerIdRef.current === peerId) {
          setNotice(err instanceof Error ? err.message : tRef.current.connFailed);
          setStatus('error');
        }
      } finally {
        hasher.dispose();
        sendingFileLoopRef.current = false;
      }
    },
    [waitWhilePaused]
  );

  // Initialize multi-relay MQTT WebRTC sender room when roomActive is true
  useEffect(() => {
    if (!roomActive) return;

    let disposed = false;
    let routeTimers: number[] = [];
    relayErroredRef.current = false;
    setNotice(null);
    setRoute(null);
    setStatus('waiting');

    const scheduleRouteDetection = (session: DocBeamSession, peerId: string) => {
      routeTimers.forEach((id) => window.clearTimeout(id));
      routeTimers = [];
      const check = () => {
        if (disposed || connectedPeerIdRef.current !== peerId) return;
        const pc = session.room.getPeers()[peerId]?.connection;
        void detectConnectionRoute(pc).then((detected) => {
          if (!disposed && connectedPeerIdRef.current === peerId && detected) {
            setRoute(detected);
          }
        });
      };
      check();
      routeTimers.push(window.setTimeout(check, 1000));
      routeTimers.push(window.setTimeout(check, 3000));
    };

    void openDocBeamRoom(roomCode).then((session) => {
      if (disposed) {
        session.leave();
        return;
      }
      sessionRef.current = session;

      session.room.onPeerJoin(({ peerId }) => {
        if (disposed) return;

        if (connectedPeerIdRef.current && connectedPeerIdRef.current !== peerId) {
          abortedRef.current = true;
        }

        // Receiver tapped Receive — stop outgoing offer request immediately
        stopOffer(false);

        connectedPeerIdRef.current = peerId;
        abortedRef.current = false;
        setNotice(null);
        setRoute(null);
        setStatus('connected');
        scheduleRouteDetection(session, peerId);

        // Exchange DocBeam @userid & display name for verification & optional Save to Contacts
        void safeSendControl(session, peerId, {
          type: 'PEER_INFO',
          id: profileRef.current.userId,
          name: profileRef.current.displayName,
        });

        if (
          queueRef.current.length > 0 &&
          !transferringRef.current &&
          !batchCompletedRef.current
        ) {
          void beginQueueHandshake(session, peerId);
        } else if (queueRef.current.length > 0 && transferringRef.current) {
          pausedRef.current = false;
          setIsPaused(false);
          setStatus('transferring');
          void wakeLockRef.current.acquire();
          void sendFileStartForIndex(session, peerId, currentFileIndexRef.current);
        }
      });

      session.ctrlAction.onMessage((raw, ctx) => {
        if (disposed || ctx.peerId !== connectedPeerIdRef.current || !isControlMessage(raw)) {
          return;
        }

        if (raw.type === 'PEER_INFO') {
          const peerHandle = tryNormalizeHandle(raw.id);
          if (peerHandle && peerHandle !== profileRef.current.userId) {
            setRemotePeer({ userId: peerHandle, name: raw.name || peerHandle });
          }
          return;
        }

        if (raw.type === 'CANCEL') {
          abortedRef.current = true;
          pausedRef.current = false;
          transferringRef.current = false;
          batchCompletedRef.current = false;
          connectedPeerIdRef.current = null;
          setRoute(null);
          setIsPaused(false);
          setProgress(null);
          setNotice(raw.reason || tRef.current.cancelledByReceiver);
          void wakeLockRef.current.release();
          setStatus('cancelled');
          return;
        }

        if (raw.type === 'BLOCK_ACK') {
          if (raw.queueId !== queueIdRef.current || raw.fileIndex !== currentFileIndexRef.current) {
            return;
          }
          verifiedBlocksRef.current = raw.verifiedBlocks;
          setProgress((prev) =>
            prev ? { ...prev, verifiedBlocks: raw.verifiedBlocks } : prev
          );
          return;
        }

        if (raw.type === 'RESUME_FROM') {
          if (raw.queueId !== queueIdRef.current) return;
          verifiedBlocksRef.current = raw.blockIndex;
          void streamSingleFileFromChunk(session, ctx.peerId, raw.fileIndex, raw.chunkIndex);
          return;
        }

        if (raw.type === 'ACK') {
          if (raw.queueId !== queueIdRef.current) return;
          const items = queueRef.current;
          const fileItem = items[raw.fileIndex];
          if (!fileItem) return;
          const totalChunks = Math.max(1, Math.ceil(fileItem.file.size / CHUNK_SIZE));
          if (
            raw.lastChunkIndex >= totalChunks - 1 &&
            raw.fileIndex === currentFileIndexRef.current
          ) {
            priorBytesRef.current += fileItem.file.size;
            const nextIndex = raw.fileIndex + 1;
            if (nextIndex < items.length) {
              void sendFileStartForIndex(session, ctx.peerId, nextIndex);
            } else {
              // Keep-alive session: keep room and peer open for "Send More Files"
              transferringRef.current = false;
              batchCompletedRef.current = true;
              pausedRef.current = false;
              slowSinceRef.current = null;
              setIsPaused(false);
              setProgress(null);
              void wakeLockRef.current.release();
              setDoneSummary({
                files: items.length,
                bytes: totalBytesRef.current,
                savedBytes: Math.max(0, rawBytesSentRef.current - wireBytesSentRef.current),
              });
              setStatus('completed');
            }
          }
        }
      });

      session.room.onPeerLeave(({ peerId }) => {
        if (disposed || peerId !== connectedPeerIdRef.current) return;
        connectedPeerIdRef.current = null;
        setRoute(null);
        void wakeLockRef.current.release();
        if (transferringRef.current && !abortedRef.current) {
          abortedRef.current = true;
          setStatus('paused');
          setNotice(tRef.current.connInterruptedWait);
        } else if (!abortedRef.current) {
          setStatus('waiting');
        }
      });

      session.room.onError((err) => {
        if (disposed) return;
        if (err.code === 'relay-failed') {
          relayErroredRef.current = true;
          if (!connectedPeerIdRef.current && !transferringRef.current) {
            setNotice(tRef.current.signalingError);
            setStatus('error');
          }
          return;
        }
        if (err.code === 'peer-connect-failed' && !transferringRef.current) {
          setNotice(tRef.current.connFailed);
          setStatus('error');
        }
      });
    });

    return () => {
      disposed = true;
      routeTimers.forEach((id) => window.clearTimeout(id));
      if (transferringRef.current && sessionRef.current && connectedPeerIdRef.current) {
        void safeSendControl(sessionRef.current, connectedPeerIdRef.current, {
          type: 'CANCEL',
          reason: tRef.current.cancelledBySender,
        });
      }
      abortedRef.current = true;
      pausedRef.current = false;
      transferringRef.current = false;
      connectedPeerIdRef.current = null;
      void wakeLockRef.current.release();
      sessionRef.current?.leave();
      sessionRef.current = null;
    };
  }, [
    beginQueueHandshake,
    roomActive,
    roomCode,
    roomEpoch,
    sendFileStartForIndex,
    stopOffer,
    streamSingleFileFromChunk,
  ]);

  // Wake / network recovery: verify idle sender room is still alive and rejoin cleanly if dropped
  useEffect(() => {
    if (!roomActive) return;
    const verifySenderRoom = () => {
      if (document.visibilityState === 'hidden') return;
      if (connectedPeerIdRef.current || transferringRef.current) return;
      if (!sessionRef.current || relayErroredRef.current || !hasLiveRelaySocket()) {
        relayErroredRef.current = false;
        setRoomEpoch((prev) => prev + 1);
      }
    };

    window.addEventListener('online', verifySenderRoom);
    document.addEventListener('visibilitychange', verifySenderRoom);
    return () => {
      window.removeEventListener('online', verifySenderRoom);
      document.removeEventListener('visibilitychange', verifySenderRoom);
    };
  }, [roomActive]);

  // Auto-pause if rolling speed stays under 250 KB/s for 10 continuous seconds
  useEffect(() => {
    if (status !== 'transferring' || isPaused) {
      slowSinceRef.current = null;
      return;
    }

    const intervalId = window.setInterval(() => {
      if (pausedRef.current || abortedRef.current || !autoPauseEnabledRef.current) {
        slowSinceRef.current = null;
        return;
      }

      const now = Date.now();
      if (now - startedAtRef.current < 3000) {
        slowSinceRef.current = null;
        return;
      }

      const samples = speedSamplesRef.current;
      const latestBytes = latestQueueBytesRef.current;
      samples.push({ t: now, bytes: latestBytes });
      const cutoff = now - 3500;
      while (samples.length > 2 && samples[0].t < cutoff) {
        samples.shift();
      }

      const oldest = samples[0];
      const dtSec = oldest ? (now - oldest.t) / 1000 : 0;
      if (dtSec < 1) return;

      const rollingBps = Math.max(0, latestBytes - oldest.bytes) / dtSec;
      if (rollingBps < SLOW_SPEED_THRESHOLD_BPS) {
        if (slowSinceRef.current === null) {
          slowSinceRef.current = now;
        } else if (now - slowSinceRef.current >= SLOW_SPEED_DURATION_MS) {
          triggerPause(tRef.current.autoPausedSlowNotice);
        }
      } else {
        slowSinceRef.current = null;
      }
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [isPaused, status, triggerPause]);

  const handleAddFiles = useCallback((fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const additions: QueuedFile[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      additions.push({
        id: `${f.name}-${f.size}-${f.lastModified}-${Math.random().toString(36).slice(2, 6)}`,
        file: f,
      });
    }
    setQueue((prev) => [...prev, ...additions]);
    setDoneSummary(null);
    setNotice(null);
    batchCompletedRef.current = false;
  }, []);

  const handleRemoveFile = useCallback((id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleRegenerateCode = useCallback(() => {
    if (transferringRef.current) return;
    batchCompletedRef.current = false;
    setNotice(null);
    setDoneSummary(null);
    setRoute(null);
    setRoomCode(generateRoomCode());
  }, []);

  const handleToggleAutoPause = useCallback(() => {
    setAutoPauseEnabled((prev) => {
      const next = !prev;
      setAutoPauseSlow(next);
      if (!next) slowSinceRef.current = null;
      return next;
    });
  }, []);

  const handleTogglePause = useCallback(() => {
    if (!pausedRef.current) {
      triggerPause();
    } else {
      pausedRef.current = false;
      slowSinceRef.current = null;
      setNotice(null);
      setIsPaused(false);
      const now = Date.now();
      startedAtRef.current = now;
      speedSamplesRef.current = [{ t: now, bytes: latestQueueBytesRef.current }];
      setProgress((prev) => {
        if (prev) startQueueBytesRef.current = prev.queueBytesDone;
        return prev;
      });
      void safeSendControl(sessionRef.current, connectedPeerIdRef.current, { type: 'RESUME' });
      void wakeLockRef.current.acquire();
      setStatus('transferring');
    }
  }, [triggerPause]);

  const handleCancelSending = useCallback(() => {
    stopOffer(true);
    abortedRef.current = true;
    pausedRef.current = false;
    transferringRef.current = false;
    batchCompletedRef.current = false;
    slowSinceRef.current = null;
    setIsPaused(false);
    void wakeLockRef.current.release();
    const session = sessionRef.current;
    const peerId = connectedPeerIdRef.current;
    if (session && peerId) {
      void safeSendControl(session, peerId, { type: 'CANCEL', reason: t.cancelledBySender });
    }
    connectedPeerIdRef.current = null;
    if (isDirectContact) {
      setRoomActive(false);
    }
    setRoute(null);
    setProgress(null);
    setDoneSummary(null);
    setNotice(t.transferCancelled);
    setStatus('cancelled');
  }, [isDirectContact, stopOffer, t.cancelledBySender, t.transferCancelled]);

  const handleStartContactOffer = useCallback(() => {
    const contact = targetContactRef.current;
    const items = queueRef.current;
    if (!contact || items.length === 0) return;

    const freshCode = generateRoomCode();
    const files = items.map((item) => ({
      name: item.file.name,
      size: item.file.size,
    }));
    const totalSize = files.reduce((sum, item) => sum + item.size, 0);

    batchCompletedRef.current = false;
    setDoneSummary(null);
    setNotice(null);
    setRoomCode(freshCode);
    setRoomActive(true);
    setIsRequestSent(true);
    setStatus('waiting');

    stopOffer(false);
    setIsRequestSent(true);

    const createdAt = Date.now();
    const canonicalPayload = buildOfferCanonicalPayload({
      senderUid: profileRef.current.uid,
      fromUserId: profileRef.current.userId,
      sessionCode: freshCode,
      totalSize,
      createdAt,
      files,
    });

    void signOffer(canonicalPayload)
      .then((signature) =>
        sendOfferToContact(
          contact,
          {
            senderUid: profileRef.current.uid,
            fromUserId: profileRef.current.userId,
            fromName: profileRef.current.displayName,
            signature,
            files,
            fileCount: files.length,
            totalSize,
            sessionCode: freshCode,
            sentAt: createdAt,
          },
          {
            onDismissed: () => {
              offerHandleRef.current = null;
              setIsRequestSent(false);
              setRoomActive(false);
              setStatus('idle');
              setNotice(`${contact.displayName} ${tRef.current.dismissedSuffix}`);
            },
            onError: () => {
              setNotice(tRef.current.signalingError);
            },
          }
        )
      )
      .then((handle) => {
        offerHandleRef.current = handle;
      })
      .catch(() => {
        setIsRequestSent(false);
        setRoomActive(false);
        setStatus('error');
        setNotice(tRef.current.signalingError);
      });
  }, [stopOffer]);

  const handleCancelOffer = useCallback(() => {
    stopOffer(true);
    setRoomActive(false);
    setStatus('idle');
    setNotice(null);
  }, [stopOffer]);

  const handleBackClick = useCallback(() => {
    const active =
      isRequestSent || status === 'transferring' || status === 'paused' || status === 'connecting';
    if (active) {
      if (isRequestSent && !transferringRef.current) {
        handleCancelOffer();
      } else {
        const ok = window.confirm(t.confirmCancelBack);
        if (!ok) return;
        handleCancelSending();
      }
    }
    onBack();
  }, [handleCancelOffer, handleCancelSending, isRequestSent, onBack, status, t.confirmCancelBack]);

  const handleCopyText = useCallback(async (text: string, target: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    setCopiedTarget(target);
    window.setTimeout(() => setCopiedTarget(null), 1800);
  }, []);

  const handleShareLink = useCallback(async () => {
    const shared = await shareTextOrUrl(
      'DocBeam',
      `${t.sixDigitCode}: ${formattedCode}`,
      shareUrl
    );
    if (!shared) {
      await handleCopyText(shareUrl, 'link');
    }
  }, [formattedCode, handleCopyText, shareUrl, t.sixDigitCode]);

  const handleStartManualSend = useCallback(() => {
    const session = sessionRef.current;
    const peerId = connectedPeerIdRef.current;
    if (session && peerId && queueRef.current.length > 0) {
      void beginQueueHandshake(session, peerId);
    } else if (isDirectContact && queueRef.current.length > 0) {
      handleStartContactOffer();
    }
  }, [beginQueueHandshake, handleStartContactOffer, isDirectContact]);

  const handleSendMoreFiles = useCallback(() => {
    batchCompletedRef.current = false;
    setQueue([]);
    setDoneSummary(null);
    setNotice(null);
    setStatus(connectedPeerIdRef.current ? 'connected' : isDirectContact ? 'idle' : 'waiting');
    fileInputRef.current?.click();
  }, [isDirectContact]);

  const statusPill: Record<TransferStatus, { label: string; dot: string; style: string }> = {
    idle: { label: t.statusReady, dot: 'bg-[#A8A29E]', style: 'bg-[#EFECE6] text-[#57534E]' },
    waiting: { label: t.statusWaitingReceiver, dot: 'bg-[#D97706]', style: 'bg-[#FEF3C7]/70 text-[#92400E]' },
    connecting: { label: t.statusConnecting, dot: 'bg-[#D97706] animate-pulse', style: 'bg-[#FEF3C7] text-[#92400E]' },
    connected: { label: t.statusConnected, dot: 'bg-[#15803D]', style: 'bg-[#F0FDF4] text-[#15803D]' },
    transferring: { label: t.statusSending, dot: 'bg-[#B45309] animate-pulse', style: 'bg-[#FEF3C7] text-[#92400E]' },
    paused: { label: t.statusPaused, dot: 'bg-[#D97706]', style: 'bg-[#FEF3C7]/80 text-[#92400E]' },
    completed: { label: t.statusComplete, dot: 'bg-[#15803D]', style: 'bg-[#F0FDF4] text-[#15803D]' },
    cancelled: { label: t.statusCancelled, dot: 'bg-[#78716C]', style: 'bg-[#EFECE6] text-[#57534E]' },
    error: { label: t.statusOffline, dot: 'bg-[#DC2626]', style: 'bg-[#FEF2F2] text-[#DC2626]' },
  };
  const pill = statusPill[status];

  const routeLabel =
    route === 'wifi'
      ? t.routeWifi
      : route === 'direct'
        ? t.routeDirect
        : route === 'relay'
          ? t.routeRelay
          : null;

  const totalQueueBytes = queue.reduce((sum, item) => sum + item.file.size, 0);
  const isActivelyTransferring =
    status === 'transferring' || status === 'connecting' || status === 'paused';
  const receiverConnected =
    Boolean(connectedPeerIdRef.current) &&
    (status === 'connected' || status === 'completed');
  const remoteIsSaved = remotePeer ? contacts.some((c) => c.userId === remotePeer.userId) : false;
  const activePeerUserId = targetContact?.userId ?? remotePeer?.userId ?? null;
  const verifyMatchCode = activePeerUserId
    ? computeMatchCode(profile.userId, activePeerUserId, roomCode)
    : null;
  const showVerifiedBadge = Boolean(targetContact || remoteIsSaved);

  const handleSaveRemotePeer = useCallback(async () => {
    if (!remotePeer) return;
    if (isRegistryConfigured()) {
      try {
        const lookedUp = await lookupUser(remotePeer.userId);
        if (lookedUp) {
          onSaveContact({
            uid: lookedUp.uid,
            userId: lookedUp.userId,
            displayName: remotePeer.name || lookedUp.displayName,
            publicKeyJwk: lookedUp.publicKeyJwk,
          });
          return;
        }
      } catch {
        // Fallback below if lookup fails temporarily
      }
    }
    onSaveContact({
      uid: `local_${remotePeer.userId}`,
      userId: remotePeer.userId,
      displayName: remotePeer.name || remotePeer.userId,
      publicKeyJwk: null,
    });
  }, [onSaveContact, remotePeer]);

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto w-full max-w-md px-4">
        {/* Dedicated Sender Top Bar */}
        <header className="mb-4 flex items-center justify-between gap-2 pt-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleBackClick}
              aria-label={t.back}
              className="flex min-h-11 items-center gap-1 rounded-xl pr-2 pl-1 text-sm font-semibold text-[#57534E] transition active:bg-[#E5E0D8]/70 active:text-[#1C1917]"
            >
              <ArrowLeft className="h-5 w-5" />
              <span className="hidden sm:inline">{t.back}</span>
            </button>
            <h1 className="truncate text-lg font-bold tracking-tight text-[#1C1917]">
              {targetContact ? `${t.sendToPrefix} ${targetContact.displayName}` : t.sendTitle}
            </h1>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {routeLabel && connectedPeerIdRef.current && (
              <span className="rounded-full border border-[#E5E0D8] bg-white px-2 py-0.5 text-[10px] font-medium text-[#78716C]">
                {routeLabel}
              </span>
            )}
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${pill.style}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${pill.dot}`} />
              {pill.label}
            </span>
          </div>
        </header>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            handleAddFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <main className="space-y-4">
          {/* Quiet Inbox Request Sent View */}
          {isRequestSent && targetContact && !isActivelyTransferring ? (
            <section className="rounded-2xl border border-[#E5E0D8] bg-white p-6 text-center shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="mx-auto mb-3.5 flex h-16 w-16 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
                <Send className="h-7 w-7" />
              </div>
              <h2 className="text-base font-bold leading-snug text-[#1C1917]">
                {t.sentRequestPrefix} {targetContact.displayName} — {t.sentRequestSuffix}
              </h2>
              <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#F0FDF4] px-2.5 py-1 text-[11px] font-semibold text-[#15803D]">
                  <BadgeCheck className="h-3.5 w-3.5" />
                  {t.verifiedBadge} {formatHandle(targetContact.userId)}
                </span>
                {verifyMatchCode && (
                  <span className="font-mono-tabular inline-flex items-center gap-1 rounded-full border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-bold text-[#1C1917]">
                    {t.verifyCodeLabel}: {verifyMatchCode}
                  </span>
                )}
              </div>
              <p className="font-mono-tabular mt-2 text-xs text-[#78716C]">
                {queue.length} {queue.length === 1 ? t.fileSingular : t.filePlural} •{' '}
                {formatBytes(totalQueueBytes)}
              </p>

              <div className="mt-5 space-y-2.5">
                <button
                  type="button"
                  onClick={() => void handleShareLink()}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white transition active:bg-[#92400E]"
                >
                  {copiedTarget === 'link' ? (
                    <>
                      <Check className="h-4 w-4" />
                      {t.linkCopied}
                    </>
                  ) : (
                    <>
                      <Share2 className="h-4 w-4" />
                      {t.sendWakeLink}
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCancelOffer}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
                >
                  <X className="h-4 w-4" />
                  {t.cancelBtn}
                </button>
              </div>
            </section>
          ) : isActivelyTransferring ? (
            <div className="space-y-3">
              <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-[#1C1917]">
                    {progress
                      ? `${progress.fileIndex + 1} / ${progress.totalFiles} • ${progress.fileName}`
                      : status === 'connecting'
                        ? t.connectingReceiver
                        : t.waitingResume}
                  </span>
                  {progress && (
                    <span className="font-mono-tabular shrink-0 text-sm font-bold text-[#B45309]">
                      {Math.round(progress.queuePercent)}%
                    </span>
                  )}
                </div>

                {progress && (
                  <>
                    <div className="mt-3 space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                        <span>{t.currentFile}</span>
                        <span className="font-mono-tabular">{Math.round(progress.filePercent)}%</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-[#ECE7DE]">
                        <div
                          className="h-full rounded-full bg-[#B45309] transition-all duration-150"
                          style={{ width: `${progress.filePercent}%` }}
                        />
                      </div>
                    </div>

                    {progress.totalFiles > 1 && (
                      <div className="mt-2.5 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                          <span>{t.overallQueue}</span>
                          <span className="font-mono-tabular">
                            {formatBytes(progress.queueBytesDone)} /{' '}
                            {formatBytes(progress.queueTotalBytes)}
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-[#ECE7DE]">
                          <div
                            className="h-full rounded-full bg-[#1C1917]/75 transition-all duration-150"
                            style={{ width: `${progress.queuePercent}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="mt-3.5 grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                        <div className="text-[10px] font-medium text-[#78716C] uppercase">
                          {t.speedLabel}
                        </div>
                        <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                          {isPaused
                            ? t.statusPaused
                            : progress.speedBps > 0
                              ? `${(progress.speedBps / (1024 * 1024)).toFixed(2)} MB/s`
                              : '—'}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                        <div className="text-[10px] font-medium text-[#78716C] uppercase">
                          {t.blocksLabel}
                        </div>
                        <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                          {progress.verifiedBlocks}/{progress.totalBlocks}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                        <div className="text-[10px] font-medium text-[#78716C] uppercase">
                          {t.etaLabel}
                        </div>
                        <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                          {status === 'paused' ? t.statusPaused : formatDuration(progress.etaSec)}
                        </div>
                      </div>
                    </div>

                    {progress.compressed && progress.wireSavedPercent > 0 && (
                      <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#F0FDF4] px-2.5 py-1 text-[11px] font-semibold text-[#15803D]">
                        <Sparkles className="h-3.5 w-3.5" />
                        {t.autoLosslessBadge} · −{progress.wireSavedPercent}%
                      </div>
                    )}
                  </>
                )}

                <label className="mt-3 flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#ECE7DE] bg-[#FAF9F6] px-3 py-2">
                  <span className="text-[11px] font-medium text-[#57534E]">
                    {t.autoPauseSlow}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoPauseEnabled}
                    onClick={handleToggleAutoPause}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                      autoPauseEnabled ? 'bg-[#B45309]' : 'bg-[#D6D0C5]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                        autoPauseEnabled ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </label>

                {activePeerUserId && verifyMatchCode && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                        showVerifiedBadge
                          ? 'bg-[#F0FDF4] text-[#15803D]'
                          : 'border border-[#E5E0D8] bg-[#FAF9F6] text-[#57534E]'
                      }`}
                    >
                      {showVerifiedBadge && <BadgeCheck className="h-3 w-3" />}
                      {showVerifiedBadge ? `${t.verifiedBadge} ` : ''}
                      {formatHandle(activePeerUserId)}
                    </span>
                    <span className="font-mono-tabular inline-flex items-center rounded-full border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-0.5 text-[10px] font-bold text-[#1C1917]">
                      {t.verifyCodeLabel}: {verifyMatchCode}
                    </span>
                  </div>
                )}

                {notice && <p className="mt-3 text-xs text-[#78716C]">{notice}</p>}
              </section>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={status === 'connecting' || !connectedPeerIdRef.current}
                  onClick={handleTogglePause}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-white px-4 text-sm font-semibold text-[#1C1917] transition active:bg-[#F3EFE8] disabled:opacity-45"
                >
                  {isPaused ? (
                    <>
                      <Play className="h-4 w-4 text-[#B45309]" />
                      {t.resume}
                    </>
                  ) : (
                    <>
                      <Pause className="h-4 w-4 text-[#B45309]" />
                      {t.pause}
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCancelSending}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
                >
                  <X className="h-4 w-4" />
                  {t.cancelSending}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Receiver Connected Banner when no files selected yet */}
              {receiverConnected && queue.length === 0 && !doneSummary && (
                <div className="space-y-2 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-3 text-xs font-semibold text-[#15803D]">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    {t.receiverConnectedBanner}
                  </div>
                  {activePeerUserId && verifyMatchCode && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#15803D]">
                        {showVerifiedBadge && <BadgeCheck className="h-3 w-3" />}
                        {showVerifiedBadge ? `${t.verifiedBadge} ` : ''}
                        {formatHandle(activePeerUserId)}
                      </span>
                      <span className="font-mono-tabular inline-flex items-center rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[#1C1917]">
                        {t.verifyCodeLabel}: {verifyMatchCode}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {doneSummary && (
                <div className="space-y-2.5 rounded-2xl border border-[#BBF7D0] bg-[#F0FDF4] p-4 text-[#15803D]">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                      {t.sentSummary} {doneSummary.files}{' '}
                      {doneSummary.files === 1 ? t.fileSingular : t.filePlural} •{' '}
                      {formatBytes(doneSummary.bytes)}
                    </span>
                    {doneSummary.savedBytes > 1024 && (
                      <span className="font-mono-tabular text-[11px]">
                        −{formatBytes(doneSummary.savedBytes)} {t.packedLabel}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleSendMoreFiles}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#15803D] px-4 text-sm font-semibold text-white transition active:bg-[#166534]"
                  >
                    <FilePlus2 className="h-4 w-4" />
                    {t.sendMoreFiles}
                  </button>

                  {remotePeer && !remoteIsSaved && (
                    <button
                      type="button"
                      onClick={() => void handleSaveRemotePeer()}
                      className="flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#BBF7D0] bg-white px-3 text-xs font-semibold text-[#15803D] transition active:bg-[#F0FDF4]"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      Save {formatHandle(remotePeer.userId)} {t.saveToContactsBtn}
                    </button>
                  )}
                  {remotePeer && remoteIsSaved && !isDirectContact && (
                    <p className="text-center text-[11px] font-medium text-[#15803D]/90">
                      {t.savedToContactsBadge}
                    </p>
                  )}
                </div>
              )}

              {/* Step 1: Document / File Selection Card (strictly above QR code) */}
              <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <h2 className="mb-3 text-sm font-bold text-[#1C1917]">{t.stepChooseDocs}</h2>

                {queue.length === 0 ? (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      handleAddFiles(e.dataTransfer.files);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    className={`flex w-full cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition ${
                      isDragging
                        ? 'border-[#B45309] bg-[#FEF3C7]/35'
                        : 'border-[#D6D0C5] bg-[#FAF9F6] active:bg-[#F3EFE8]'
                    }`}
                  >
                    <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
                      <FilePlus2 className="h-5 w-5" />
                    </div>
                    <p className="text-sm font-semibold text-[#1C1917]">{t.pickFilesTitle}</p>
                    <p className="mt-1 text-xs text-[#78716C]">{t.pickFilesHint}</p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        fileInputRef.current?.click();
                      }}
                      className="mt-3.5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#B45309] px-5 text-sm font-semibold text-white shadow-sm transition active:bg-[#92400E]"
                    >
                      <FilePlus2 className="h-4 w-4" />
                      {t.selectDocumentsBtn}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="max-h-52 divide-y divide-[#F0ECE4] overflow-y-auto rounded-xl border border-[#E5E0D8]">
                      {queue.map((item) => (
                        <div
                          key={item.id}
                          className="flex min-h-11 items-center gap-2.5 bg-[#FAF9F6] px-3 py-2"
                        >
                          {renderFileIcon(item.file)}
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-[#1C1917]">
                            {item.file.name}
                          </span>
                          <span className="font-mono-tabular shrink-0 text-[11px] text-[#78716C]">
                            {formatBytes(item.file.size)}
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove ${item.file.name}`}
                            onClick={() => handleRemoveFile(item.id)}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#78716C] active:bg-[#E5E0D8] active:text-[#1C1917]"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="font-mono-tabular text-xs font-medium text-[#78716C]">
                        {queue.length} {queue.length === 1 ? t.fileSingular : t.filePlural} •{' '}
                        {formatBytes(totalQueueBytes)}
                      </div>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex min-h-10 items-center rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-3 text-xs font-semibold text-[#1C1917] active:bg-[#EFEBE3]"
                      >
                        {t.addFiles}
                      </button>
                    </div>

                    <p className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                      <ShieldCheck className="h-3.5 w-3.5 text-[#15803D]" />
                      {t.intactNote}
                    </p>

                    {(receiverConnected || isDirectContact) && (
                      <button
                        type="button"
                        onClick={handleStartManualSend}
                        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white active:bg-[#92400E]"
                      >
                        <Send className="h-4 w-4" />
                        {doneSummary ? t.sendAgainBtn : t.sendFilesBtn}
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* Step 2: Instant Pairing Card — shown in Stranger mode only */}
              {!isDirectContact && (
                <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 text-center shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                  <h2 className="mb-3.5 text-left text-sm font-bold text-[#1C1917]">
                    {t.stepSharePairing}
                  </h2>

                  <div className="mx-auto mb-3.5 flex h-44 w-44 items-center justify-center overflow-hidden rounded-xl border border-[#E5E0D8] bg-white p-2">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt={`QR ${formattedCode}`}
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-[#78716C]">QR…</span>
                    )}
                  </div>

                  <div className="text-[11px] font-medium tracking-wider text-[#78716C] uppercase">
                    {t.sixDigitCode}
                  </div>

                  <div className="mt-1 flex items-center justify-center gap-2">
                    <div className="font-mono-tabular text-3xl font-bold tracking-[0.12em] text-[#1C1917]">
                      {formattedCode}
                    </div>
                    <button
                      type="button"
                      aria-label={t.newCodeAria}
                      onClick={handleRegenerateCode}
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-[#78716C] transition active:bg-[#EFEBE3] active:text-[#1C1917]"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyText(roomCode, 'code')}
                      className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-3 text-xs font-semibold text-[#1C1917] transition active:bg-[#EFEBE3]"
                    >
                      {copiedTarget === 'code' ? (
                        <>
                          <Check className="h-4 w-4 text-[#15803D]" />
                          {t.copied}
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4 text-[#78716C]" />
                          {t.copyCode}
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleShareLink()}
                      className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-[#B45309] px-3 text-xs font-semibold text-white transition active:bg-[#92400E]"
                    >
                      {copiedTarget === 'link' ? (
                        <>
                          <Check className="h-4 w-4" />
                          {t.linkCopied}
                        </>
                      ) : (
                        <>
                          <Share2 className="h-4 w-4" />
                          {t.shareLink}
                        </>
                      )}
                    </button>
                  </div>
                </section>
              )}

              {notice && (
                <div className="rounded-xl border border-[#E5E0D8] bg-white px-3.5 py-2.5 text-center text-xs font-medium text-[#57534E]">
                  {notice}
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
