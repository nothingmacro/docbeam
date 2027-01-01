import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  FileText,
  Link2,
  RefreshCw,
  RotateCcw,
  Share2,
} from 'lucide-react';
import { saveReceivedFile } from '../lib/fileSaver';
import {
  formatBytes,
  formatDuration,
  formatRoomCode,
  getPeerOptions,
  isNativeApp,
  normalizeRoomCode,
  roomCodeToPeerId,
} from '../lib/p2pConfig';
import {
  ACK_INTERVAL_CHUNKS,
  computeMetrics,
  findContiguousReceivedCount,
  isProtocolMessage,
  normalizeIncomingBuffer,
  type AckMessage,
  type FileMetadataMessage,
  type ResumeFromMessage,
  type TransferMetrics,
  type TransferStatus,
} from '../lib/p2pTransfer';

interface ReceivePanelProps {
  initialCode?: string;
  onStatusChange: (status: TransferStatus) => void;
}

interface SavedFileInfo {
  blob: Blob;
  name: string;
  size: number;
  mime: string;
}

export function ReceivePanel({ initialCode = '', onStatusChange }: ReceivePanelProps) {
  const native = isNativeApp();

  const [codeInput, setCodeInput] = useState<string>(() =>
    initialCode ? formatRoomCode(initialCode) : ''
  );
  const [status, setStatus] = useState<TransferStatus>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [incomingMeta, setIncomingMeta] = useState<FileMetadataMessage | null>(null);
  const [metrics, setMetrics] = useState<TransferMetrics | null>(null);
  const [savedFile, setSavedFile] = useState<SavedFileInfo | null>(null);
  const [resumableCount, setResumableCount] = useState<number>(0);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const metaRef = useRef<FileMetadataMessage | null>(null);
  const chunksRef = useRef<(ArrayBuffer | null)[]>([]);
  const receivedCountRef = useRef<number>(0);
  const receivedBytesRef = useRef<number>(0);
  const startedAtRef = useRef<number>(0);
  const startBytesRef = useRef<number>(0);
  const lastProgressEmitRef = useRef<number>(0);
  const completingRef = useRef<boolean>(false);

  const updateStatus = useCallback(
    (next: TransferStatus) => {
      setStatus(next);
      onStatusChange(next);
    },
    [onStatusChange]
  );

  useEffect(() => {
    if (initialCode) {
      setCodeInput(formatRoomCode(initialCode));
    }
  }, [initialCode]);

  const teardownPeer = useCallback(() => {
    try {
      connRef.current?.close();
    } catch {
      // Ignore
    }
    connRef.current = null;
    try {
      peerRef.current?.destroy();
    } catch {
      // Ignore
    }
    peerRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      teardownPeer();
    };
  }, [teardownPeer]);

  const triggerSave = useCallback(
    async (info: SavedFileInfo) => {
      setSaveNotice(null);
      try {
        const outcome = await saveReceivedFile(info.blob, info.name);
        if (outcome === 'shared') {
          setSaveNotice('Ready in system share sheet.');
          updateStatus('saved');
        } else if (outcome === 'downloaded') {
          setSaveNotice('Download started in browser.');
          updateStatus('saved');
        } else {
          setSaveNotice('Share dismissed — tap Save / Share Again anytime.');
          updateStatus('completed');
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Could not save file. Tap Save Again to retry.'
        );
      }
    },
    [updateStatus]
  );

  const connectToRoom = useCallback(
    (rawCode: string, preserveBuffer: boolean) => {
      const normalized = normalizeRoomCode(rawCode);
      if (normalized.length < 4) {
        setErrorMsg('Enter a valid room code (e.g. DB-7K9P).');
        return;
      }

      const formatted = formatRoomCode(normalized);
      setCodeInput(formatted);
      setErrorMsg(null);
      setSaveNotice(null);

      if (!preserveBuffer) {
        metaRef.current = null;
        chunksRef.current = [];
        receivedCountRef.current = 0;
        receivedBytesRef.current = 0;
        completingRef.current = false;
        setIncomingMeta(null);
        setMetrics(null);
        setSavedFile(null);
        setResumableCount(0);
      }

      teardownPeer();
      updateStatus('connecting');

      const peer = new Peer(getPeerOptions());
      peerRef.current = peer;

      const targetPeerId = roomCodeToPeerId(normalized);

      peer.on('open', () => {
        if (peerRef.current !== peer) return;

        const conn = peer.connect(targetPeerId, {
          serialization: 'binary',
          reliable: true,
        });
        connRef.current = conn;

        conn.on('open', () => {
          if (connRef.current !== conn) return;
          setErrorMsg(null);
          updateStatus('connected');

          // If we already hold partial chunks for a known file, request resume immediately
          if (metaRef.current && chunksRef.current.length > 0 && !completingRef.current) {
            const nextIndex = findContiguousReceivedCount(chunksRef.current);
            if (nextIndex > 0 && nextIndex < metaRef.current.totalChunks) {
              const resumeMsg: ResumeFromMessage = {
                type: 'RESUME_FROM',
                fileId: metaRef.current.fileId,
                chunkIndex: nextIndex,
              };
              conn.send(resumeMsg);
            }
          }
        });

        conn.on('data', async (raw: unknown) => {
          if (connRef.current !== conn || !isProtocolMessage(raw)) return;

          if (raw.type === 'METADATA') {
            const existingMeta = metaRef.current;
            const sameFile =
              existingMeta &&
              existingMeta.fileId === raw.fileId &&
              existingMeta.totalChunks === raw.totalChunks &&
              chunksRef.current.length === raw.totalChunks;

            let resumeChunk = 0;
            if (sameFile && !completingRef.current) {
              resumeChunk = findContiguousReceivedCount(chunksRef.current);
            } else {
              metaRef.current = raw;
              chunksRef.current = new Array<ArrayBuffer | null>(raw.totalChunks).fill(null);
              receivedCountRef.current = 0;
              receivedBytesRef.current = 0;
              completingRef.current = false;
              setIncomingMeta(raw);
              setSavedFile(null);
            }

            startedAtRef.current = Date.now();
            let alreadyBytes = 0;
            for (let i = 0; i < resumeChunk; i++) {
              alreadyBytes += chunksRef.current[i]?.byteLength ?? 0;
            }
            receivedBytesRef.current = alreadyBytes;
            startBytesRef.current = alreadyBytes;
            setResumableCount(resumeChunk);
            updateStatus('transferring');

            setMetrics(
              computeMetrics(
                receivedCountRef.current,
                raw.totalChunks,
                receivedBytesRef.current,
                raw.size,
                startedAtRef.current,
                startBytesRef.current,
                resumeChunk - 1
              )
            );

            const resumeMsg: ResumeFromMessage = {
              type: 'RESUME_FROM',
              fileId: raw.fileId,
              chunkIndex: resumeChunk,
            };
            conn.send(resumeMsg);
            return;
          }

          if (raw.type === 'CHUNK') {
            const meta = metaRef.current;
            if (!meta || raw.fileId !== meta.fileId) return;
            if (raw.index < 0 || raw.index >= meta.totalChunks) return;

            const buf = await normalizeIncomingBuffer(raw.buffer);
            if (chunksRef.current[raw.index] === null) {
              chunksRef.current[raw.index] = buf;
              receivedCountRef.current += 1;
              receivedBytesRef.current += buf.byteLength;
            }

            const contiguous = findContiguousReceivedCount(chunksRef.current);
            const now = Date.now();

            if (
              contiguous > 0 &&
              (contiguous % ACK_INTERVAL_CHUNKS === 0 || receivedCountRef.current === meta.totalChunks)
            ) {
              const ack: AckMessage = {
                type: 'ACK',
                fileId: meta.fileId,
                lastReceivedIndex: contiguous - 1,
              };
              if (conn.open) {
                conn.send(ack);
              }
            }

            if (
              now - lastProgressEmitRef.current >= 80 ||
              receivedCountRef.current === meta.totalChunks
            ) {
              lastProgressEmitRef.current = now;
              setMetrics(
                computeMetrics(
                  receivedCountRef.current,
                  meta.totalChunks,
                  receivedBytesRef.current,
                  meta.size,
                  startedAtRef.current,
                  startBytesRef.current,
                  contiguous - 1
                )
              );
            }

            if (receivedCountRef.current === meta.totalChunks && !completingRef.current) {
              completingRef.current = true;
              const blobParts: BlobPart[] = [];
              for (let i = 0; i < meta.totalChunks; i++) {
                const part = chunksRef.current[i];
                if (part) blobParts.push(part);
              }
              const assembled = new Blob(blobParts, {
                type: meta.mime || 'application/octet-stream',
              });
              const info: SavedFileInfo = {
                blob: assembled,
                name: meta.name,
                size: assembled.size,
                mime: meta.mime || 'application/octet-stream',
              };
              setSavedFile(info);
              setResumableCount(0);
              updateStatus('completed');
              void triggerSave(info);
            }
          }
        });

        conn.on('close', () => {
          if (connRef.current !== conn) return;
          connRef.current = null;
          if (completingRef.current) return;

          const meta = metaRef.current;
          const contiguous = findContiguousReceivedCount(chunksRef.current);
          if (meta && contiguous > 0 && contiguous < meta.totalChunks) {
            setResumableCount(contiguous);
            setErrorMsg(
              `Connection dropped. ${contiguous} of ${meta.totalChunks} chunks kept in memory.`
            );
            updateStatus('paused');
          } else {
            updateStatus('idle');
          }
        });

        conn.on('error', () => {
          if (connRef.current !== conn) return;
          const meta = metaRef.current;
          const contiguous = findContiguousReceivedCount(chunksRef.current);
          if (meta && contiguous > 0 && contiguous < meta.totalChunks) {
            setResumableCount(contiguous);
            setErrorMsg('Connection interrupted. Tap Reconnect & Resume to continue.');
            updateStatus('paused');
          } else {
            setErrorMsg('Could not establish a direct peer connection.');
            updateStatus('error');
          }
        });
      });

      peer.on('error', (err: { type?: string; message?: string }) => {
        if (peerRef.current !== peer) return;
        const meta = metaRef.current;
        const contiguous = findContiguousReceivedCount(chunksRef.current);
        if (err.type === 'peer-unavailable') {
          setErrorMsg('Room not found. Confirm the sender screen is open and retry.');
        } else {
          setErrorMsg(err.message || 'Signaling error. Please retry.');
        }

        if (meta && contiguous > 0 && contiguous < meta.totalChunks) {
          setResumableCount(contiguous);
          updateStatus('paused');
        } else {
          updateStatus('error');
        }
      });
    },
    [teardownPeer, triggerSave, updateStatus]
  );

  const handleDisconnect = useCallback(() => {
    teardownPeer();
    const meta = metaRef.current;
    const contiguous = findContiguousReceivedCount(chunksRef.current);
    if (meta && contiguous > 0 && contiguous < meta.totalChunks && !completingRef.current) {
      setResumableCount(contiguous);
      updateStatus('paused');
    } else {
      updateStatus('idle');
    }
  }, [teardownPeer, updateStatus]);

  const handleResetAll = useCallback(() => {
    teardownPeer();
    metaRef.current = null;
    chunksRef.current = [];
    receivedCountRef.current = 0;
    receivedBytesRef.current = 0;
    completingRef.current = false;
    setIncomingMeta(null);
    setMetrics(null);
    setSavedFile(null);
    setResumableCount(0);
    setErrorMsg(null);
    setSaveNotice(null);
    updateStatus('idle');
  }, [teardownPeer, updateStatus]);

  const isConnected = status === 'connected' || status === 'transferring';
  const hasPartialResume = Boolean(
    incomingMeta && resumableCount > 0 && resumableCount < incomingMeta.totalChunks && !savedFile
  );

  return (
    <div className="space-y-4">
      {/* Room Join Card */}
      <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
        <h2 className="mb-3 text-xs font-semibold tracking-wider text-[#57534E] uppercase">
          Enter Room Code
        </h2>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            connectToRoom(codeInput, hasPartialResume);
          }}
          className="space-y-3"
        >
          <input
            type="text"
            value={codeInput}
            onChange={(e) => {
              const raw = e.target.value;
              setCodeInput(raw.includes('code=') ? formatRoomCode(raw) : raw.toUpperCase());
              setErrorMsg(null);
            }}
            placeholder="DB-7K9P"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            className="font-mono-tabular w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-4 py-3.5 text-center text-2xl font-bold tracking-[0.16em] text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
          />

          {!isConnected && status !== 'connecting' ? (
            <button
              type="submit"
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3.5 text-sm font-semibold text-white transition active:bg-[#92400E]"
            >
              {hasPartialResume ? (
                <>
                  <RefreshCw className="h-4 w-4" />
                  Reconnect &amp; Resume
                </>
              ) : (
                <>
                  <Link2 className="h-4 w-4" />
                  Connect
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDisconnect}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 py-3 text-sm font-semibold text-[#44403C] active:bg-[#EFEBE3]"
            >
              {status === 'connecting' ? 'Cancel Connection' : 'Disconnect'}
            </button>
          )}
        </form>

        {errorMsg && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-[#FEF3C7]/60 p-3 text-xs text-[#92400E]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </section>

      {/* Active Transfer Card */}
      {incomingMeta && metrics && !savedFile && (
        <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <div className="mb-3 flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#FEF3C7] text-[#B45309]">
              <FileText className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-[#1C1917]">
                {incomingMeta.name}
              </p>
              <p className="font-mono-tabular mt-0.5 text-xs text-[#78716C]">
                {formatBytes(incomingMeta.size)} · {incomingMeta.totalChunks} chunks
              </p>
            </div>
            <span className="font-mono-tabular text-sm font-bold text-[#B45309]">
              {Math.round(metrics.percent)}%
            </span>
          </div>

          <div className="h-2.5 overflow-hidden rounded-full bg-[#ECE7DE]">
            <div
              className="h-full rounded-full bg-[#B45309] transition-all duration-150"
              style={{ width: `${metrics.percent}%` }}
            />
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-[#FAF9F6] px-2 py-2">
              <div className="text-[10px] font-medium text-[#78716C] uppercase">Speed</div>
              <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                {metrics.speedBps > 0 ? `${(metrics.speedBps / (1024 * 1024)).toFixed(2)} MB/s` : '—'}
              </div>
            </div>
            <div className="rounded-lg bg-[#FAF9F6] px-2 py-2">
              <div className="text-[10px] font-medium text-[#78716C] uppercase">Elapsed</div>
              <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                {formatDuration(metrics.elapsedSec)}
              </div>
            </div>
            <div className="rounded-lg bg-[#FAF9F6] px-2 py-2">
              <div className="text-[10px] font-medium text-[#78716C] uppercase">ETA</div>
              <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                {status === 'paused' ? 'Paused' : formatDuration(metrics.etaSec)}
              </div>
            </div>
          </div>

          <p className="font-mono-tabular mt-2 text-center text-[11px] text-[#78716C]">
            {formatBytes(metrics.bytesTransferred)} / {formatBytes(metrics.totalBytes)}
          </p>

          {hasPartialResume && (
            <button
              type="button"
              onClick={() => connectToRoom(codeInput, true)}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3 text-sm font-semibold text-white active:bg-[#92400E]"
            >
              <RefreshCw className="h-4 w-4" />
              Reconnect &amp; Resume from {Math.round(metrics.percent)}%
            </button>
          )}
        </section>
      )}

      {/* Waiting for metadata after connecting */}
      {status === 'connected' && !incomingMeta && !savedFile && (
        <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 text-center shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
            <Link2 className="h-5 w-5" />
          </div>
          <p className="text-sm font-semibold text-[#1C1917]">Direct P2P Connected</p>
          <p className="mt-1 text-xs text-[#78716C]">
            Waiting for sender to start the file transfer…
          </p>
        </section>
      )}

      {/* Received / Saved File Card */}
      {savedFile && (
        <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <div className="mb-3 flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-[#1C1917]">
                {savedFile.name}
              </p>
              <p className="font-mono-tabular mt-0.5 text-xs text-[#57534E]">
                {formatBytes(savedFile.size)} received
              </p>
            </div>
          </div>

          {saveNotice && (
            <p className="mb-3 rounded-lg bg-[#FAF9F6] px-3 py-2 text-xs text-[#57534E]">
              {saveNotice}
            </p>
          )}

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => void triggerSave(savedFile)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3 text-sm font-semibold text-white active:bg-[#92400E]"
            >
              {native ? (
                <>
                  <Share2 className="h-4 w-4" />
                  Save / Share Again
                </>
              ) : (
                <>
                  <ArrowDownToLine className="h-4 w-4" />
                  Save Again
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleResetAll}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 py-2.5 text-xs font-semibold text-[#44403C] active:bg-[#EFEBE3]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Receive Another
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
