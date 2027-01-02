import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowLeft,
  BadgeCheck,
  Camera,
  Link2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserPlus,
  X,
} from 'lucide-react';
import { formatHandle, tryNormalizeHandle, type SavedContact, type UserProfile } from '../lib/contacts';
import { computeMatchCode, isRegistryConfigured, lookupUser } from '../lib/identity';
import type { SaveContactInput } from './ContactsModal';
import {
  createFileWriter,
  type CompletedFile,
  type StreamFileWriter,
} from '../lib/fileWriter';
import type { Strings } from '../lib/i18n';
import {
  detectConnectionRoute,
  formatBytes,
  formatDuration,
  formatRoomCode,
  normalizeRoomCode,
  type ConnectionRoute,
} from '../lib/p2pConfig';
import {
  CHUNKS_PER_BLOCK,
  computeQueueProgress,
  countVerifiedBlocks,
  createAsyncSha256Hasher,
  createWakeLockController,
  decompressChunk,
  findFirstUnverifiedBlock,
  isChunkSliceMeta,
  isControlMessage,
  normalizeIncomingBytes,
  openDocBeamRoom,
  safeSendControl,
  type AckMessage,
  type AsyncSha256Hasher,
  type BlockAckMessage,
  type DocBeamSession,
  type FileStartMessage,
  type ResumeFromMessage,
  type TransferProgress,
  type TransferStatus,
} from '../lib/p2pTransfer';
import { QrScanner } from './QrScanner';
import { QuarantineFileCard } from './QuarantineFileCard';

interface ReceivePanelProps {
  t: Strings;
  profile: UserProfile;
  contacts: SavedContact[];
  autoConnectCode?: string;
  onSaveContact: (contact: SaveContactInput) => void;
  onScannerOpenChange?: (open: boolean) => void;
  scannerCloseRef?: React.MutableRefObject<(() => void) | null>;
  onAddQuarantinedFile: (file: CompletedFile) => void;
  onSaveQuarantinedFile: (file: CompletedFile) => Promise<void>;
  onDeleteQuarantinedFile: (file: CompletedFile) => Promise<void>;
  onBack: () => void;
}

const CONNECT_TIMEOUT_MS = 12_000;

export function ReceivePanel({
  t,
  profile,
  contacts,
  autoConnectCode = '',
  onSaveContact,
  onScannerOpenChange,
  scannerCloseRef,
  onAddQuarantinedFile,
  onSaveQuarantinedFile,
  onDeleteQuarantinedFile,
  onBack,
}: ReceivePanelProps) {
  const [codeInput, setCodeInput] = useState<string>(() =>
    autoConnectCode ? formatRoomCode(autoConnectCode) : ''
  );
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [status, setStatus] = useState<TransferStatus>('idle');
  const [route, setRoute] = useState<ConnectionRoute>(null);
  const [remotePeer, setRemotePeer] = useState<{ userId: string; name: string } | null>(null);
  const [connectTimedOut, setConnectTimedOut] = useState<boolean>(false);
  const [senderPaused, setSenderPaused] = useState<boolean>(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [completedFiles, setCompletedFiles] = useState<CompletedFile[]>([]);
  const [canResume, setCanResume] = useState<boolean>(false);

  const sessionRef = useRef<DocBeamSession | null>(null);
  const connectedPeerIdRef = useRef<string | null>(null);
  const wakeLockRef = useRef(createWakeLockController());
  const autoConnectedRef = useRef<boolean>(false);
  const connectGenRef = useRef<number>(0);
  const connectTimeoutRef = useRef<number>(0);
  const routeTimersRef = useRef<number[]>([]);

  const msgQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSlicePartsRef = useRef<Map<string, { parts: (Uint8Array | undefined)[]; count: number }>>(
    new Map()
  );
  const queueIdRef = useRef<string>('');
  const totalFilesRef = useRef<number>(1);
  const totalQueueBytesRef = useRef<number>(0);
  const priorQueueBytesRef = useRef<number>(0);
  const activeFileRef = useRef<FileStartMessage | null>(null);
  const writerRef = useRef<StreamFileWriter | null>(null);
  const hasherRef = useRef<AsyncSha256Hasher | null>(null);
  const blockBitmapRef = useRef<Uint8Array>(new Uint8Array(0));
  const pendingBlockChunksRef = useRef<Uint8Array[]>([]);
  const pendingBlockStartChunkRef = useRef<number>(0);
  const nextChunkIndexRef = useRef<number>(0);
  const fileBytesReceivedRef = useRef<number>(0);
  const startedAtRef = useRef<number>(0);
  const startQueueBytesRef = useRef<number>(0);
  const rawBytesRef = useRef<number>(0);
  const wireBytesRef = useRef<number>(0);
  const lastEmitMsRef = useRef<number>(0);
  const cancelledRef = useRef<boolean>(false);
  const autoReconnectCodeRef = useRef<string>('');
  const autoReconnectTimerRef = useRef<number>(0);
  const profileRef = useRef<UserProfile>(profile);
  const tRef = useRef(t);
  tRef.current = t;
  profileRef.current = profile;

  useEffect(() => {
    onScannerOpenChange?.(scannerOpen);
  }, [onScannerOpenChange, scannerOpen]);

  useEffect(() => {
    if (!scannerCloseRef) return;
    scannerCloseRef.current = () => setScannerOpen(false);
    return () => {
      scannerCloseRef.current = null;
    };
  }, [scannerCloseRef]);

  const clearTimers = useCallback(() => {
    if (connectTimeoutRef.current) {
      window.clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = 0;
    }
    if (autoReconnectTimerRef.current) {
      window.clearTimeout(autoReconnectTimerRef.current);
      autoReconnectTimerRef.current = 0;
    }
    routeTimersRef.current.forEach((id) => window.clearTimeout(id));
    routeTimersRef.current = [];
  }, []);

  const teardownSession = useCallback(() => {
    connectGenRef.current += 1;
    clearTimers();
    connectedPeerIdRef.current = null;
    setRoute(null);
    setConnectTimedOut(false);
    sessionRef.current?.leave();
    sessionRef.current = null;
  }, [clearTimers]);

  const discardActiveWriter = useCallback(async () => {
    const w = writerRef.current;
    writerRef.current = null;
    if (w) {
      await w.abort();
    }
    hasherRef.current?.dispose();
    hasherRef.current = null;
    activeFileRef.current = null;
    pendingSlicePartsRef.current.clear();
    blockBitmapRef.current = new Uint8Array(0);
    pendingBlockChunksRef.current = [];
    pendingBlockStartChunkRef.current = 0;
    nextChunkIndexRef.current = 0;
    fileBytesReceivedRef.current = 0;
  }, []);

  useEffect(() => {
    return () => {
      teardownSession();
      void wakeLockRef.current.release();
      void discardActiveWriter();
    };
  }, [discardActiveWriter, teardownSession]);

  const flushPendingBlock = useCallback(
    async (
      session: DocBeamSession,
      peerId: string,
      activeFile: FileStartMessage,
      blockIndex: number
    ) => {
      const writer = writerRef.current;
      const hasher = hasherRef.current;
      if (!writer || !hasher) return;

      const chunks = pendingBlockChunksRef.current;
      pendingBlockChunksRef.current = [];
      pendingBlockStartChunkRef.current = (blockIndex + 1) * CHUNKS_PER_BLOCK;

      for (const raw of chunks) {
        hasher.update(raw);
      }

      if (chunks.length > 0) {
        await writer.writeVerifiedBlock(chunks);
      }

      if (blockIndex < blockBitmapRef.current.length) {
        blockBitmapRef.current[blockIndex] = 1;
      }

      const verifiedCount = countVerifiedBlocks(blockBitmapRef.current);
      const blockAck: BlockAckMessage = {
        type: 'BLOCK_ACK',
        queueId: activeFile.queueId,
        fileIndex: activeFile.fileIndex,
        blockIndex,
        verifiedBlocks: verifiedCount,
      };
      void safeSendControl(session, peerId, blockAck);
    },
    []
  );

  const connectToRoom = useCallback(
    (rawCode: string, preserveActiveFile: boolean) => {
      const digits = normalizeRoomCode(rawCode);
      if (digits.length !== 6) {
        setNotice(tRef.current.invalidCode);
        return;
      }

      const formatted = formatRoomCode(digits);
      setCodeInput(formatted);
      setScannerOpen(false);
      setNotice(null);
      setSenderPaused(false);
      setConnectTimedOut(false);
      cancelledRef.current = false;
      autoReconnectCodeRef.current = digits;

      if (!preserveActiveFile) {
        void discardActiveWriter();
        queueIdRef.current = '';
        totalFilesRef.current = 1;
        totalQueueBytesRef.current = 0;
        priorQueueBytesRef.current = 0;
        rawBytesRef.current = 0;
        wireBytesRef.current = 0;
        setProgress(null);
        setCanResume(false);
      }

      teardownSession();
      const myGen = connectGenRef.current;
      setStatus('connecting');

      connectTimeoutRef.current = window.setTimeout(() => {
        if (connectGenRef.current !== myGen || connectedPeerIdRef.current) return;
        setConnectTimedOut(true);
      }, CONNECT_TIMEOUT_MS);

      const scheduleRouteDetection = (session: DocBeamSession, peerId: string) => {
        routeTimersRef.current.forEach((id) => window.clearTimeout(id));
        routeTimersRef.current = [];
        const check = () => {
          if (connectGenRef.current !== myGen || connectedPeerIdRef.current !== peerId) return;
          const pc = session.room.getPeers()[peerId]?.connection;
          void detectConnectionRoute(pc).then((detected) => {
            if (
              connectGenRef.current === myGen &&
              connectedPeerIdRef.current === peerId &&
              detected
            ) {
              setRoute(detected);
            }
          });
        };
        check();
        routeTimersRef.current.push(window.setTimeout(check, 1000));
        routeTimersRef.current.push(window.setTimeout(check, 3000));
      };

      const handleFullChunk = async (
        session: DocBeamSession,
        peerId: string,
        queueId: string,
        fileIndex: number,
        chunkIndex: number,
        wireBytes: Uint8Array
      ) => {
        const activeFile = activeFileRef.current;
        if (!activeFile) return;
        if (queueId !== activeFile.queueId || fileIndex !== activeFile.fileIndex) {
          return;
        }
        if (chunkIndex !== nextChunkIndexRef.current) return;

        const rawBytes =
          activeFile.compressed && wireBytes.byteLength > 0
            ? decompressChunk(wireBytes)
            : wireBytes;

        const chunkCopy = new Uint8Array(rawBytes.byteLength);
        chunkCopy.set(rawBytes);
        pendingBlockChunksRef.current.push(chunkCopy);

        nextChunkIndexRef.current += 1;
        fileBytesReceivedRef.current += chunkCopy.byteLength;
        rawBytesRef.current += chunkCopy.byteLength;
        wireBytesRef.current += wireBytes.byteLength;

        const blockIndex = Math.floor(chunkIndex / CHUNKS_PER_BLOCK);
        const isLastChunkInBlock =
          (chunkIndex + 1) % CHUNKS_PER_BLOCK === 0 ||
          nextChunkIndexRef.current === activeFile.totalChunks;

        if (isLastChunkInBlock) {
          await flushPendingBlock(session, peerId, activeFile, blockIndex);
        }

        const now = Date.now();
        if (now - lastEmitMsRef.current >= 80 || isLastChunkInBlock) {
          lastEmitMsRef.current = now;
          setProgress(
            computeQueueProgress({
              fileIndex: activeFile.fileIndex,
              totalFiles: totalFilesRef.current,
              fileName: activeFile.name,
              fileBytesDone: fileBytesReceivedRef.current,
              fileTotalBytes: activeFile.size,
              priorQueueBytes: priorQueueBytesRef.current,
              queueTotalBytes: totalQueueBytesRef.current || activeFile.size,
              startedAtMs: startedAtRef.current,
              startQueueBytes: startQueueBytesRef.current,
              compressed: activeFile.compressed,
              rawBytesProcessed: rawBytesRef.current,
              wireBytesProcessed: wireBytesRef.current,
              verifiedBlocks: countVerifiedBlocks(blockBitmapRef.current),
              totalBlocks: activeFile.totalBlocks,
            })
          );
        }
      };

      void openDocBeamRoom(digits).then((session) => {
        if (connectGenRef.current !== myGen) {
          session.leave();
          return;
        }
        sessionRef.current = session;

        session.room.onPeerJoin(({ peerId }) => {
          if (connectGenRef.current !== myGen) return;
          if (connectTimeoutRef.current) {
            window.clearTimeout(connectTimeoutRef.current);
            connectTimeoutRef.current = 0;
          }
          connectedPeerIdRef.current = peerId;
          setConnectTimedOut(false);
          setNotice(null);
          setCanResume(false);
          setRoute(null);
          setStatus('connected');
          scheduleRouteDetection(session, peerId);

          // Exchange DocBeam @userid & display name for verification & optional Save to Contacts
          void safeSendControl(session, peerId, {
            type: 'PEER_INFO',
            id: profileRef.current.userId,
            name: profileRef.current.displayName,
          });
        });

        session.chunkAction.onMessage((rawBytes, ctx) => {
          if (connectGenRef.current !== myGen || ctx.peerId !== connectedPeerIdRef.current) {
            return;
          }
          if (!isChunkSliceMeta(ctx.metadata)) return;
          const meta = ctx.metadata;
          const slice = normalizeIncomingBytes(rawBytes);
          const sliceCopy = new Uint8Array(slice.byteLength);
          sliceCopy.set(slice);

          let fullChunk: Uint8Array | null = null;
          if (meta.n === 1) {
            fullChunk = sliceCopy;
          } else {
            const key = `${meta.q}:${meta.f}:${meta.c}`;
            let entry = pendingSlicePartsRef.current.get(key);
            if (!entry) {
              entry = { parts: new Array<Uint8Array | undefined>(meta.n), count: 0 };
              pendingSlicePartsRef.current.set(key, entry);
            }
            if (!entry.parts[meta.p]) {
              entry.parts[meta.p] = sliceCopy;
              entry.count += 1;
            }
            if (entry.count === meta.n) {
              pendingSlicePartsRef.current.delete(key);
              const totalLen = entry.parts.reduce((sum, p) => sum + (p?.byteLength ?? 0), 0);
              const merged = new Uint8Array(totalLen);
              let pos = 0;
              for (const part of entry.parts) {
                if (part) {
                  merged.set(part, pos);
                  pos += part.byteLength;
                }
              }
              fullChunk = merged;
            }
          }

          if (!fullChunk) return;
          const payload = fullChunk;

          msgQueueRef.current = msgQueueRef.current
            .then(async () => {
              if (cancelledRef.current || connectGenRef.current !== myGen) return;
              await handleFullChunk(session, ctx.peerId, meta.q, meta.f, meta.c, payload);
            })
            .catch((err) => {
              if (!cancelledRef.current && connectGenRef.current === myGen) {
                void wakeLockRef.current.release();
                setNotice(err instanceof Error ? err.message : tRef.current.writeError);
                setStatus('error');
              }
            });
        });

        session.ctrlAction.onMessage((raw, ctx) => {
          if (
            connectGenRef.current !== myGen ||
            ctx.peerId !== connectedPeerIdRef.current ||
            !isControlMessage(raw)
          ) {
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
            cancelledRef.current = true;
            autoReconnectCodeRef.current = '';
            setCanResume(false);
            setSenderPaused(false);
            setProgress(null);
            setNotice(raw.reason || tRef.current.cancelledBySender);
            void wakeLockRef.current.release();
            setStatus('cancelled');
            void discardActiveWriter();
            teardownSession();
            return;
          }

          if (raw.type === 'PAUSE') {
            setSenderPaused(true);
            void wakeLockRef.current.release();
            setStatus('paused');
            return;
          }

          if (raw.type === 'RESUME') {
            setSenderPaused(false);
            startedAtRef.current = Date.now();
            startQueueBytesRef.current = priorQueueBytesRef.current + fileBytesReceivedRef.current;
            void wakeLockRef.current.acquire();
            setStatus('transferring');
            return;
          }

          msgQueueRef.current = msgQueueRef.current
            .then(async () => {
              if (cancelledRef.current || connectGenRef.current !== myGen) return;

              if (raw.type === 'QUEUE_META') {
                if (raw.queueId !== queueIdRef.current) {
                  queueIdRef.current = raw.queueId;
                  totalFilesRef.current = raw.totalFiles;
                  totalQueueBytesRef.current = raw.totalBytes;
                  priorQueueBytesRef.current = 0;
                  rawBytesRef.current = 0;
                  wireBytesRef.current = 0;
                  pendingSlicePartsRef.current.clear();
                  setCompletedFiles([]);
                  setNotice(null);
                  setSenderPaused(false);
                  setStatus('transferring');
                }
                return;
              }

              if (raw.type === 'FILE_START') {
                const sameActive =
                  activeFileRef.current &&
                  activeFileRef.current.queueId === raw.queueId &&
                  activeFileRef.current.fileIndex === raw.fileIndex &&
                  writerRef.current !== null &&
                  blockBitmapRef.current.length === raw.totalBlocks;

                let resumeBlockIndex = 0;
                if (sameActive) {
                  resumeBlockIndex = findFirstUnverifiedBlock(blockBitmapRef.current);
                  pendingBlockChunksRef.current = [];
                  pendingSlicePartsRef.current.clear();
                  pendingBlockStartChunkRef.current = resumeBlockIndex * CHUNKS_PER_BLOCK;
                  nextChunkIndexRef.current = resumeBlockIndex * CHUNKS_PER_BLOCK;
                  fileBytesReceivedRef.current = Math.min(
                    nextChunkIndexRef.current * (64 * 1024),
                    raw.size
                  );
                } else {
                  await discardActiveWriter();
                  activeFileRef.current = raw;
                  hasherRef.current = createAsyncSha256Hasher();
                  blockBitmapRef.current = new Uint8Array(raw.totalBlocks);
                  pendingBlockChunksRef.current = [];
                  pendingBlockStartChunkRef.current = 0;
                  nextChunkIndexRef.current = 0;
                  fileBytesReceivedRef.current = 0;
                  writerRef.current = await createFileWriter(
                    raw.name,
                    raw.mime,
                    `${raw.queueId}-${raw.fileIndex}`
                  );
                }

                startedAtRef.current = Date.now();
                startQueueBytesRef.current =
                  priorQueueBytesRef.current + fileBytesReceivedRef.current;
                setSenderPaused(false);
                void wakeLockRef.current.acquire();
                setStatus('transferring');

                setProgress(
                  computeQueueProgress({
                    fileIndex: raw.fileIndex,
                    totalFiles: totalFilesRef.current,
                    fileName: raw.name,
                    fileBytesDone: fileBytesReceivedRef.current,
                    fileTotalBytes: raw.size,
                    priorQueueBytes: priorQueueBytesRef.current,
                    queueTotalBytes: totalQueueBytesRef.current || raw.size,
                    startedAtMs: startedAtRef.current,
                    startQueueBytes: startQueueBytesRef.current,
                    compressed: raw.compressed,
                    rawBytesProcessed: rawBytesRef.current,
                    wireBytesProcessed: wireBytesRef.current,
                    verifiedBlocks: resumeBlockIndex,
                    totalBlocks: raw.totalBlocks,
                  })
                );

                const resumeMsg: ResumeFromMessage = {
                  type: 'RESUME_FROM',
                  queueId: raw.queueId,
                  fileIndex: raw.fileIndex,
                  blockIndex: resumeBlockIndex,
                  chunkIndex: resumeBlockIndex * CHUNKS_PER_BLOCK,
                };
                void safeSendControl(session, ctx.peerId, resumeMsg);
                return;
              }

              if (raw.type === 'FILE_END') {
                const activeFile = activeFileRef.current;
                const writer = writerRef.current;
                const hasher = hasherRef.current;
                if (!activeFile || !writer || !hasher) return;
                if (
                  raw.queueId !== activeFile.queueId ||
                  raw.fileIndex !== activeFile.fileIndex
                ) {
                  return;
                }

                if (pendingBlockChunksRef.current.length > 0) {
                  const lastBlock = Math.floor(
                    pendingBlockStartChunkRef.current / CHUNKS_PER_BLOCK
                  );
                  await flushPendingBlock(session, ctx.peerId, activeFile, lastBlock);
                }

                const computedDigest = await hasher.digest();
                hasher.dispose();
                hasherRef.current = null;

                const completed = await writer.finish({
                  id: `${activeFile.queueId}-${activeFile.fileIndex}`,
                  name: activeFile.name,
                  size: activeFile.size,
                  mime: activeFile.mime,
                  expectedSha256: raw.sha256,
                  computedSha256: computedDigest,
                });

                writerRef.current = null;
                activeFileRef.current = null;
                pendingSlicePartsRef.current.clear();
                blockBitmapRef.current = new Uint8Array(0);
                pendingBlockChunksRef.current = [];
                priorQueueBytesRef.current += completed.size;
                nextChunkIndexRef.current = 0;
                fileBytesReceivedRef.current = 0;

                onAddQuarantinedFile(completed);
                setCompletedFiles((prev) => [...prev, completed]);

                const finalAck: AckMessage = {
                  type: 'ACK',
                  queueId: raw.queueId,
                  fileIndex: raw.fileIndex,
                  lastChunkIndex: Math.max(0, activeFile.totalChunks - 1),
                };
                await safeSendControl(session, ctx.peerId, finalAck);

                if (raw.fileIndex + 1 >= totalFilesRef.current) {
                  // Keep room open so sender can click "Send More Files" without rescanning
                  setProgress(null);
                  setCanResume(false);
                  void wakeLockRef.current.release();
                  setStatus('completed');
                }
              }
            })
            .catch((err) => {
              if (!cancelledRef.current && connectGenRef.current === myGen) {
                void wakeLockRef.current.release();
                setNotice(err instanceof Error ? err.message : tRef.current.writeError);
                setStatus('error');
              }
            });
        });

        session.room.onPeerLeave(({ peerId }) => {
          if (connectGenRef.current !== myGen || peerId !== connectedPeerIdRef.current) return;
          connectedPeerIdRef.current = null;
          setRoute(null);
          void wakeLockRef.current.release();
          if (cancelledRef.current) return;

          if (activeFileRef.current && writerRef.current) {
            setCanResume(true);
            setNotice(tRef.current.droppedVerifiedSaved);
            setStatus('paused');
          } else {
            setStatus((prev) => (prev === 'completed' ? 'completed' : 'idle'));
          }
        });

        session.room.onError((err) => {
          if (connectGenRef.current !== myGen) return;
          if (err.code === 'relay-failed') {
            if (!connectedPeerIdRef.current) {
              setNotice(tRef.current.signalingError);
              setStatus(activeFileRef.current && writerRef.current ? 'paused' : 'error');
              if (activeFileRef.current && writerRef.current) setCanResume(true);
            }
            return;
          }
          if (err.code === 'peer-connect-failed') {
            void wakeLockRef.current.release();
            setNotice(tRef.current.connFailed);
            if (activeFileRef.current && writerRef.current) {
              setCanResume(true);
              setStatus('paused');
            } else {
              setStatus('error');
            }
          }
        });
      });
    },
    [discardActiveWriter, flushPendingBlock, onAddQuarantinedFile, teardownSession]
  );

  // Auto-connect immediately when launched via ?code=XXXXXX deep link or Accepted offer
  useEffect(() => {
    if (autoConnectedRef.current) return;
    const digits = normalizeRoomCode(autoConnectCode);
    if (digits.length === 6) {
      autoConnectedRef.current = true;
      connectToRoom(digits, false);
    }
  }, [autoConnectCode, connectToRoom]);

  // Auto-reconnect on network recovery mid-transfer
  useEffect(() => {
    const attemptRecover = () => {
      if (document.visibilityState === 'hidden') return;
      if (
        cancelledRef.current ||
        !activeFileRef.current ||
        !writerRef.current ||
        !autoReconnectCodeRef.current
      ) {
        return;
      }
      if (connectedPeerIdRef.current) return;

      if (autoReconnectTimerRef.current) {
        window.clearTimeout(autoReconnectTimerRef.current);
      }
      autoReconnectTimerRef.current = window.setTimeout(() => {
        if (!cancelledRef.current && activeFileRef.current && writerRef.current) {
          connectToRoom(autoReconnectCodeRef.current, true);
        }
      }, 600);
    };

    window.addEventListener('online', attemptRecover);
    document.addEventListener('visibilitychange', attemptRecover);
    return () => {
      window.removeEventListener('online', attemptRecover);
      document.removeEventListener('visibilitychange', attemptRecover);
      if (autoReconnectTimerRef.current) {
        window.clearTimeout(autoReconnectTimerRef.current);
      }
    };
  }, [connectToRoom]);

  const handleCancelReceiving = useCallback(() => {
    cancelledRef.current = true;
    autoReconnectCodeRef.current = '';
    setSenderPaused(false);
    void wakeLockRef.current.release();
    const session = sessionRef.current;
    const peerId = connectedPeerIdRef.current;
    if (session && peerId) {
      void safeSendControl(session, peerId, { type: 'CANCEL', reason: t.cancelledByReceiver });
    }
    teardownSession();
    void discardActiveWriter();
    setProgress(null);
    setCanResume(false);
    setNotice(t.transferCancelled);
    setStatus('cancelled');
  }, [discardActiveWriter, t.cancelledByReceiver, t.transferCancelled, teardownSession]);

  const handleDisconnectWaiting = useCallback(() => {
    cancelledRef.current = true;
    autoReconnectCodeRef.current = '';
    void wakeLockRef.current.release();
    teardownSession();
    void discardActiveWriter();
    setProgress(null);
    setCanResume(false);
    setNotice(null);
    setStatus('idle');
  }, [discardActiveWriter, teardownSession]);

  const handleBackClick = useCallback(() => {
    const active = status === 'transferring' || status === 'paused';
    if (active) {
      const ok = window.confirm(t.confirmCancelBack);
      if (!ok) return;
      handleCancelReceiving();
    } else {
      teardownSession();
    }
    onBack();
  }, [handleCancelReceiving, onBack, status, t.confirmCancelBack, teardownSession]);

  const handleReset = useCallback(() => {
    cancelledRef.current = false;
    autoReconnectCodeRef.current = '';
    setSenderPaused(false);
    void wakeLockRef.current.release();
    teardownSession();
    void discardActiveWriter();
    setCompletedFiles([]);
    setRemotePeer(null);
    setProgress(null);
    setCanResume(false);
    setNotice(null);
    setStatus('idle');
  }, [discardActiveWriter, teardownSession]);

  const handleSaveOne = useCallback(
    async (file: CompletedFile) => {
      try {
        await onSaveQuarantinedFile(file);
        setCompletedFiles((prev) =>
          prev.map((item) => (item.id === file.id ? { ...item, saved: true } : item))
        );
      } catch (err) {
        setNotice(err instanceof Error ? err.message : t.couldNotOpen);
      }
    },
    [onSaveQuarantinedFile, t.couldNotOpen]
  );

  const handleDeleteOne = useCallback(
    async (file: CompletedFile) => {
      await onDeleteQuarantinedFile(file);
      setCompletedFiles((prev) => prev.filter((item) => item.id !== file.id));
    },
    [onDeleteQuarantinedFile]
  );

  const handleSaveAllSafe = useCallback(async () => {
    try {
      const safePending = completedFiles.filter((f) => !f.saved && f.safety.level !== 'danger');
      if (safePending.length === 0) return;
      const savedIds = new Set<string>();
      for (let i = 0; i < safePending.length; i++) {
        const file = safePending[i];
        await onSaveQuarantinedFile(file);
        savedIds.add(file.id);
        if (i < safePending.length - 1) {
          await new Promise((r) => window.setTimeout(r, 250));
        }
      }
      setCompletedFiles((prev) =>
        prev.map((item) => (savedIds.has(item.id) ? { ...item, saved: true } : item))
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t.couldNotOpen);
    }
  }, [completedFiles, onSaveQuarantinedFile, t.couldNotOpen]);

  const statusPill: Record<TransferStatus, { label: string; dot: string; style: string }> = {
    idle: { label: t.statusReady, dot: 'bg-[#A8A29E]', style: 'bg-[#EFECE6] text-[#57534E]' },
    waiting: { label: t.statusReady, dot: 'bg-[#A8A29E]', style: 'bg-[#EFECE6] text-[#57534E]' },
    connecting: { label: t.statusConnecting, dot: 'bg-[#D97706] animate-pulse', style: 'bg-[#FEF3C7] text-[#92400E]' },
    connected: { label: t.statusConnected, dot: 'bg-[#15803D]', style: 'bg-[#F0FDF4] text-[#15803D]' },
    transferring: { label: t.statusReceiving, dot: 'bg-[#B45309] animate-pulse', style: 'bg-[#FEF3C7] text-[#92400E]' },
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

  const isActiveView =
    status === 'connecting' ||
    status === 'connected' ||
    status === 'transferring' ||
    status === 'paused';

  const remoteIsSaved = remotePeer ? contacts.some((c) => c.userId === remotePeer.userId) : false;
  const activeSessionCode = normalizeRoomCode(codeInput);
  const verifyMatchCode =
    remotePeer && activeSessionCode.length === 6
      ? computeMatchCode(remotePeer.userId, profile.userId, activeSessionCode)
      : null;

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
        {/* Dedicated Receiver Top Bar */}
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
            <h1 className="text-lg font-bold tracking-tight text-[#1C1917]">{t.receiveTitle}</h1>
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

        <main className="space-y-4">
          {isActiveView ? (
            <div className="space-y-3">
              {/* Connected, waiting for sender to pick files */}
              {!progress && status === 'connected' ? (
                <section className="rounded-2xl border border-[#E5E0D8] bg-white p-6 text-center shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#F0FDF4] text-[#15803D]">
                    <ShieldCheck className="h-6 w-6" />
                  </div>
                  <p className="text-sm font-semibold text-[#1C1917]">
                    {t.connectedWaitingTitle}
                  </p>
                  {remotePeer && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          remoteIsSaved
                            ? 'bg-[#F0FDF4] text-[#15803D]'
                            : 'border border-[#E5E0D8] bg-[#FAF9F6] text-[#57534E]'
                        }`}
                      >
                        {remoteIsSaved && <BadgeCheck className="h-3.5 w-3.5" />}
                        {remoteIsSaved ? `${t.verifiedBadge} ` : ''}
                        {formatHandle(remotePeer.userId)}
                      </span>
                      {verifyMatchCode && (
                        <span className="font-mono-tabular inline-flex items-center rounded-full border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-0.5 text-[11px] font-bold text-[#1C1917]">
                          {t.verifyCodeLabel}: {verifyMatchCode}
                        </span>
                      )}
                    </div>
                  )}
                  <p className="mt-1.5 text-xs text-[#78716C]">{t.connectedWaitingDesc}</p>
                  <button
                    type="button"
                    onClick={handleDisconnectWaiting}
                    className="mt-5 flex min-h-11 w-full items-center justify-center rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 text-sm font-semibold text-[#57534E] active:bg-[#EFEBE3]"
                  >
                    {t.disconnect}
                  </button>
                </section>
              ) : (
                <>
                  <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-[#1C1917]">
                        {progress
                          ? `${progress.fileIndex + 1} / ${progress.totalFiles} • ${progress.fileName}`
                          : status === 'connecting'
                            ? `${t.statusConnecting}…`
                            : t.waitingForFiles}
                      </span>
                      {progress && (
                        <span className="font-mono-tabular shrink-0 text-sm font-bold text-[#B45309]">
                          {Math.round(progress.queuePercent)}%
                        </span>
                      )}
                    </div>

                    {status === 'connecting' && connectTimedOut && (
                      <div className="mt-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs text-[#92400E]">
                        <p className="font-medium">{t.takingLongerHint}</p>
                        <button
                          type="button"
                          onClick={() =>
                            connectToRoom(
                              codeInput,
                              Boolean(activeFileRef.current && writerRef.current)
                            )
                          }
                          className="mt-2.5 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[#B45309] px-3 text-xs font-semibold text-white active:bg-[#92400E]"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t.retryBtn}
                        </button>
                      </div>
                    )}

                    {progress && (
                      <>
                        <div className="mt-3 space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                            <span>{t.currentFile}</span>
                            <span className="font-mono-tabular">
                              {Math.round(progress.filePercent)}%
                            </span>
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
                              {senderPaused || status === 'paused'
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
                              {senderPaused || status === 'paused'
                                ? t.statusPaused
                                : formatDuration(progress.etaSec)}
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

                    {remotePeer && (
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                            remoteIsSaved
                              ? 'bg-[#F0FDF4] text-[#15803D]'
                              : 'border border-[#E5E0D8] bg-[#FAF9F6] text-[#57534E]'
                          }`}
                        >
                          {remoteIsSaved && <BadgeCheck className="h-3 w-3" />}
                          {remoteIsSaved ? `${t.verifiedBadge} ` : ''}
                          {formatHandle(remotePeer.userId)}
                        </span>
                        {verifyMatchCode && (
                          <span className="font-mono-tabular inline-flex items-center rounded-full border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-0.5 text-[10px] font-bold text-[#1C1917]">
                            {t.verifyCodeLabel}: {verifyMatchCode}
                          </span>
                        )}
                      </div>
                    )}

                    {senderPaused && (
                      <p className="mt-3 text-xs text-[#92400E]">{t.pausedBySender}</p>
                    )}
                    {notice && <p className="mt-3 text-xs text-[#78716C]">{notice}</p>}
                  </section>

                  {canResume && (
                    <button
                      type="button"
                      onClick={() => connectToRoom(codeInput, true)}
                      className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white active:bg-[#92400E]"
                    >
                      <RefreshCw className="h-4 w-4" />
                      {t.reconnectResume}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleCancelReceiving}
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
                  >
                    <X className="h-4 w-4" />
                    {t.cancelReceiving}
                  </button>
                </>
              )}
            </div>
          ) : (
            <>
              {completedFiles.length === 0 && (
                <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                  {/* Option 1: Prominent Scan QR Code Button */}
                  {scannerOpen ? (
                    <QrScanner
                      t={t}
                      onDetected={(digits) => {
                        connectToRoom(digits, false);
                      }}
                      onClose={() => setScannerOpen(false)}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setNotice(null);
                        setScannerOpen(true);
                      }}
                      className="flex min-h-14 w-full items-center justify-center gap-2.5 rounded-xl bg-[#B45309] px-4 text-base font-semibold text-white shadow-sm transition active:bg-[#92400E]"
                    >
                      <Camera className="h-5 w-5" />
                      {t.scanQrCode}
                    </button>
                  )}

                  <div className="my-5 flex items-center gap-3 text-xs font-medium text-[#A8A29E]">
                    <span className="h-px flex-1 bg-[#E5E0D8]" />
                    {t.or}
                    <span className="h-px flex-1 bg-[#E5E0D8]" />
                  </div>

                  {/* Option 2: Numeric 6-Digit Code Input */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      connectToRoom(codeInput, false);
                    }}
                    className="space-y-3"
                  >
                    <label
                      htmlFor="receive-code-input"
                      className="block text-center text-xs font-semibold tracking-wider text-[#78716C] uppercase"
                    >
                      {t.enterCodeLabel}
                    </label>
                    <input
                      id="receive-code-input"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="one-time-code"
                      value={codeInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setCodeInput(formatRoomCode(raw));
                        setNotice(null);
                      }}
                      placeholder="___ ___"
                      className="font-mono-tabular min-h-14 w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-4 text-center text-3xl font-bold tracking-[0.16em] text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                    />

                    <button
                      type="submit"
                      className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-[#1C1917] px-4 text-sm font-semibold text-white transition active:bg-[#292524]"
                    >
                      <Link2 className="h-4 w-4" />
                      {t.connect}
                    </button>
                  </form>
                </section>
              )}

              {notice && (
                <div className="rounded-xl border border-[#E5E0D8] bg-white px-3.5 py-2.5 text-center text-xs font-medium text-[#57534E]">
                  {notice}
                </div>
              )}
            </>
          )}

          {completedFiles.length > 0 && !isActiveView && (() => {
            const safeUnsavedCount = completedFiles.filter(
              (f) => !f.saved && f.safety.level !== 'danger'
            ).length;
            return (
              <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold tracking-wider text-[#78716C] uppercase">
                    {t.receivedHeading} ({completedFiles.length})
                  </h2>
                  {safeUnsavedCount > 1 && (
                    <button
                      type="button"
                      onClick={() => void handleSaveAllSafe()}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#B45309] px-3 text-xs font-semibold text-white active:bg-[#92400E]"
                    >
                      <ArrowDownToLine className="h-3.5 w-3.5" />
                      {t.saveAll}
                    </button>
                  )}
                </div>

                <div className="space-y-2.5">
                  {completedFiles.map((file) => (
                    <QuarantineFileCard
                      key={file.id}
                      file={file}
                      t={t}
                      onSave={handleSaveOne}
                      onDelete={handleDeleteOne}
                    />
                  ))}
                </div>

                {remotePeer && verifyMatchCode && (
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                        remoteIsSaved
                          ? 'bg-[#F0FDF4] text-[#15803D]'
                          : 'border border-[#E5E0D8] bg-[#FAF9F6] text-[#57534E]'
                      }`}
                    >
                      {remoteIsSaved && <BadgeCheck className="h-3 w-3" />}
                      {remoteIsSaved ? `${t.verifiedBadge} ` : ''}
                      {formatHandle(remotePeer.userId)}
                    </span>
                    <span className="font-mono-tabular inline-flex items-center rounded-full border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-0.5 text-[10px] font-bold text-[#1C1917]">
                      {t.verifyCodeLabel}: {verifyMatchCode}
                    </span>
                  </div>
                )}

                {remotePeer && !remoteIsSaved && (
                  <button
                    type="button"
                    onClick={() => void handleSaveRemotePeer()}
                    className="mt-3 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 text-xs font-semibold text-[#15803D] transition active:bg-[#DCFCE7]"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Save {formatHandle(remotePeer.userId)} {t.saveToContactsBtn}
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleReset}
                  className="mt-3 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 text-xs font-semibold text-[#57534E] active:bg-[#EFEBE3]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t.receiveMore}
                </button>
              </section>
            );
          })()}
        </main>
      </div>
    </div>
  );
}
