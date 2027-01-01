import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Check,
  Copy,
  FileText,
  Globe,
  RefreshCw,
  Send,
  Share2,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  PDF_PRESETS,
  getFileKind,
  prepareFileForTransfer,
  type OptimizeMode,
  type OptimizeProgress,
  type OptimizeResult,
  type PdfPreset,
} from '../lib/docOptimizer';
import { shareTextOrUrl } from '../lib/fileSaver';
import {
  buildShareUrl,
  formatBytes,
  formatDuration,
  generateRoomCode,
  getPeerOptions,
  getPublicWebUrl,
  isNativeApp,
  roomCodeToPeerId,
  setPublicWebUrl,
} from '../lib/p2pConfig';
import {
  CHUNK_SIZE,
  isConnectionOpen,
  isProtocolMessage,
  sendFileChunks,
  type FileMetadataMessage,
  type TransferMetrics,
  type TransferStatus,
} from '../lib/p2pTransfer';

interface SendPanelProps {
  active: boolean;
  onStatusChange: (status: TransferStatus) => void;
}

export function SendPanel({ active, onStatusChange }: SendPanelProps) {
  const native = isNativeApp();

  const [roomCode, setRoomCode] = useState<string>(() => generateRoomCode());
  const [publicUrl, setPublicUrl] = useState<string>(() => getPublicWebUrl());
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'link' | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [mode, setMode] = useState<OptimizeMode>('compact');
  const [pdfPreset, setPdfPreset] = useState<PdfPreset>('balanced');
  const [isOptimizing, setIsOptimizing] = useState<boolean>(false);
  const [optProgress, setOptProgress] = useState<OptimizeProgress | null>(null);
  const [prepared, setPrepared] = useState<OptimizeResult | null>(null);
  const [optError, setOptError] = useState<string | null>(null);

  const [peerError, setPeerError] = useState<string | null>(null);
  const [status, setStatus] = useState<TransferStatus>('waiting');
  const [metrics, setMetrics] = useState<TransferMetrics | null>(null);
  const [lastAcked, setLastAcked] = useState<number>(-1);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const preparedRef = useRef<OptimizeResult | null>(null);
  const sendingRef = useRef<boolean>(false);
  const abortSendRef = useRef<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const peerInitializedRef = useRef<boolean>(false);

  const shareUrl = buildShareUrl(roomCode, native ? publicUrl : undefined);

  const updateStatus = useCallback(
    (next: TransferStatus) => {
      setStatus(next);
      onStatusChange(next);
    },
    [onStatusChange]
  );

  useEffect(() => {
    preparedRef.current = prepared;
  }, [prepared]);

  // Generate QR code whenever room code or public URL changes
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(shareUrl, {
      width: 240,
      margin: 2,
      color: {
        dark: '#1C1917',
        light: '#FFFFFF',
      },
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
  }, [shareUrl]);

  const sendMetadata = useCallback((conn: DataConnection, fileResult: OptimizeResult) => {
    if (!conn.open) return;
    const totalChunks = Math.max(1, Math.ceil(fileResult.blob.size / CHUNK_SIZE));
    const meta: FileMetadataMessage = {
      type: 'METADATA',
      fileId: fileResult.fileId,
      name: fileResult.fileName,
      size: fileResult.blob.size,
      mime: fileResult.mimeType,
      totalChunks,
    };
    conn.send(meta);
  }, []);

  const startSendingFrom = useCallback(
    async (chunkIndex: number) => {
      const conn = connRef.current;
      const fileResult = preparedRef.current;
      if (!isConnectionOpen(conn) || !fileResult) return;

      // Cancel any previous send loop before starting at a new offset
      if (sendingRef.current) {
        abortSendRef.current = true;
        await new Promise((r) => window.setTimeout(r, 30));
      }

      abortSendRef.current = false;
      sendingRef.current = true;
      updateStatus('transferring');

      try {
        await sendFileChunks({
          conn,
          fileId: fileResult.fileId,
          blob: fileResult.blob,
          startChunk: chunkIndex,
          shouldAbort: () => abortSendRef.current,
          onProgress: (m) => {
            setMetrics((prev) => ({
              ...m,
              lastAckedIndex: prev?.lastAckedIndex ?? -1,
            }));
          },
          onFinish: () => {
            if (!abortSendRef.current) {
              updateStatus('completed');
            }
          },
        });
      } catch {
        if (!abortSendRef.current) {
          setPeerError('Transfer interrupted. Keep this tab open to resume.');
          updateStatus('paused');
        }
      } finally {
        sendingRef.current = false;
      }
    },
    [updateStatus]
  );

  // Manage PeerJS host session
  useEffect(() => {
    if (!active && !peerInitializedRef.current) return;
    peerInitializedRef.current = true;

    let disposed = false;
    setPeerError(null);
    updateStatus('waiting');

    const peerId = roomCodeToPeerId(roomCode);
    const peer = new Peer(peerId, getPeerOptions());
    peerRef.current = peer;

    peer.on('open', () => {
      if (disposed) return;
      if (!connRef.current?.open) {
        updateStatus('waiting');
      }
    });

    peer.on('connection', (conn) => {
      if (disposed) {
        conn.close();
        return;
      }

      // Close previous stale connection if any
      if (connRef.current && connRef.current !== conn) {
        abortSendRef.current = true;
        try {
          connRef.current.close();
        } catch {
          // Ignore close error
        }
      }

      connRef.current = conn;
      setPeerError(null);
      updateStatus('connecting');

      conn.on('open', () => {
        if (disposed || connRef.current !== conn) return;
        updateStatus('connected');
        if (preparedRef.current) {
          sendMetadata(conn, preparedRef.current);
        }
      });

      conn.on('data', (raw: unknown) => {
        if (disposed || !isProtocolMessage(raw)) return;

        if (raw.type === 'ACK') {
          if (preparedRef.current && raw.fileId === preparedRef.current.fileId) {
            setLastAcked(raw.lastReceivedIndex);
            setMetrics((prev) =>
              prev ? { ...prev, lastAckedIndex: raw.lastReceivedIndex } : prev
            );
            const totalChunks = Math.max(1, Math.ceil(preparedRef.current.blob.size / CHUNK_SIZE));
            if (raw.lastReceivedIndex >= totalChunks - 1) {
              updateStatus('saved');
            }
          }
        } else if (raw.type === 'RESUME_FROM') {
          if (preparedRef.current && raw.fileId === preparedRef.current.fileId) {
            void startSendingFrom(raw.chunkIndex);
          }
        }
      });

      conn.on('close', () => {
        if (disposed || connRef.current !== conn) return;
        abortSendRef.current = true;
        connRef.current = null;
        if (preparedRef.current && sendingRef.current) {
          updateStatus('paused');
        } else {
          updateStatus('waiting');
        }
      });

      conn.on('error', () => {
        if (disposed || connRef.current !== conn) return;
        abortSendRef.current = true;
        setPeerError('Connection interrupted. Receiver can reconnect to resume.');
        updateStatus('paused');
      });
    });

    peer.on('error', (err: { type?: string; message?: string }) => {
      if (disposed) return;
      if (err.type === 'unavailable-id') {
        setRoomCode(generateRoomCode());
        return;
      }
      setPeerError(err.message || 'Signaling connection error. Try regenerating the code.');
      updateStatus('error');
    });

    return () => {
      disposed = true;
      abortSendRef.current = true;
      try {
        connRef.current?.close();
      } catch {
        // Ignore
      }
      connRef.current = null;
      peer.destroy();
      peerRef.current = null;
    };
  }, [active, roomCode, sendMetadata, startSendingFrom, updateStatus]);

  const handleFilePicked = useCallback(
    async (file: File | null) => {
      if (!file) return;
      abortSendRef.current = true;
      setSelectedFile(file);
      setPrepared(null);
      setOptError(null);
      setOptProgress(null);
      setMetrics(null);
      setLastAcked(-1);

      const kind = getFileKind(file);
      const nextMode: OptimizeMode = kind === 'other' ? 'original' : mode;
      setMode(nextMode);

      if (nextMode === 'original' || kind === 'other') {
        const result = await prepareFileForTransfer(file, 'original', pdfPreset);
        setPrepared(result);
        preparedRef.current = result;
        if (isConnectionOpen(connRef.current)) {
          sendMetadata(connRef.current, result);
        }
      }
    },
    [mode, pdfPreset, sendMetadata]
  );

  const handleModeSelect = useCallback(
    async (nextMode: OptimizeMode) => {
      setMode(nextMode);
      setOptError(null);
      setMetrics(null);
      setLastAcked(-1);

      if (!selectedFile) return;
      const kind = getFileKind(selectedFile);
      if (nextMode === 'original' || kind === 'other') {
        const result = await prepareFileForTransfer(selectedFile, 'original', pdfPreset);
        setPrepared(result);
        preparedRef.current = result;
        if (isConnectionOpen(connRef.current)) {
          sendMetadata(connRef.current, result);
        }
      } else {
        setPrepared(null);
        preparedRef.current = null;
      }
    },
    [pdfPreset, selectedFile, sendMetadata]
  );

  const handlePresetSelect = useCallback((nextPreset: PdfPreset) => {
    setPdfPreset(nextPreset);
    setPrepared(null);
    preparedRef.current = null;
    setOptError(null);
    setMetrics(null);
  }, []);

  const handleOptimizeAndReady = useCallback(async () => {
    if (!selectedFile) return;
    setIsOptimizing(true);
    setOptError(null);
    setOptProgress({ phase: 'Starting…', current: 0, total: 1, percent: 0 });
    setMetrics(null);
    setLastAcked(-1);

    try {
      const result = await prepareFileForTransfer(selectedFile, mode, pdfPreset, (prog) => {
        setOptProgress(prog);
      });
      setPrepared(result);
      preparedRef.current = result;
      if (isConnectionOpen(connRef.current)) {
        sendMetadata(connRef.current, result);
      }
    } catch (err) {
      setOptError(
        err instanceof Error ? err.message : 'Optimization failed. Try Original mode.'
      );
    } finally {
      setIsOptimizing(false);
    }
  }, [mode, pdfPreset, selectedFile, sendMetadata]);

  const handleCopy = useCallback(async (text: string, target: 'code' | 'link') => {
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
      'DocBeam Transfer',
      `Receive my file directly over P2P with code ${roomCode}`,
      shareUrl
    );
    if (!shared) {
      await handleCopy(shareUrl, 'link');
    }
  }, [handleCopy, roomCode, shareUrl]);

  const handlePublicUrlChange = useCallback((value: string) => {
    setPublicUrl(value);
    if (value.trim().length > 0) {
      setPublicWebUrl(value);
    }
  }, []);

  const handleRegenerateCode = useCallback(() => {
    abortSendRef.current = true;
    setMetrics(null);
    setLastAcked(-1);
    setPeerError(null);
    setRoomCode(generateRoomCode());
  }, []);

  const handleTriggerSend = useCallback(() => {
    if (isConnectionOpen(connRef.current) && preparedRef.current) {
      sendMetadata(connRef.current, preparedRef.current);
    }
  }, [sendMetadata]);

  const fileKind = selectedFile ? getFileKind(selectedFile) : null;
  const isCompactEligible = fileKind === 'pdf' || fileKind === 'docx';

  return (
    <div className="space-y-4">
      {/* File Selection Card */}
      <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold tracking-wider text-[#57534E] uppercase">
            1. Document
          </h2>
          {selectedFile && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-xs font-medium text-[#B45309] active:opacity-70"
            >
              Change file
            </button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            void handleFilePicked(e.target.files?.[0] ?? null);
            e.target.value = '';
          }}
        />

        {!selectedFile ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              void handleFilePicked(e.dataTransfer.files?.[0] ?? null);
            }}
            className={`flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition ${
              isDragging
                ? 'border-[#B45309] bg-[#FEF3C7]/40'
                : 'border-[#D6D0C5] bg-[#FAF9F6] active:bg-[#F3EFE8]'
            }`}
          >
            <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
              <Upload className="h-5 w-5" />
            </div>
            <span className="text-sm font-semibold text-[#1C1917]">
              Choose PDF, DOCX, or any file
            </span>
            <span className="mt-1 text-xs text-[#78716C]">
              Stays on your device · Direct P2P transfer
            </span>
          </button>
        ) : (
          <div className="space-y-3">
            <div className="flex items-start gap-3 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] p-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#FEF3C7] text-[#B45309]">
                <FileText className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[#1C1917]">
                  {selectedFile.name}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[#57534E]">
                  <span className="rounded bg-[#E5E0D8]/70 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#44403C] uppercase">
                    {fileKind === 'other' ? 'FILE' : fileKind?.toUpperCase()}
                  </span>
                  <span className="font-mono-tabular">{formatBytes(selectedFile.size)}</span>
                </div>
              </div>
            </div>

            {/* Mode Selector */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isOptimizing}
                onClick={() => void handleModeSelect('original')}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  mode === 'original'
                    ? 'border-[#B45309] bg-[#FEF3C7]/45 text-[#1C1917]'
                    : 'border-[#E5E0D8] bg-white text-[#57534E]'
                }`}
              >
                <div className="text-xs font-semibold">Original</div>
                <div className="mt-0.5 text-[11px] text-[#78716C]">Exact lossless</div>
              </button>

              <button
                type="button"
                disabled={isOptimizing || !isCompactEligible}
                onClick={() => void handleModeSelect('compact')}
                className={`rounded-xl border px-3 py-2.5 text-left transition disabled:opacity-45 ${
                  mode === 'compact' && isCompactEligible
                    ? 'border-[#B45309] bg-[#FEF3C7]/45 text-[#1C1917]'
                    : 'border-[#E5E0D8] bg-white text-[#57534E]'
                }`}
              >
                <div className="flex items-center gap-1 text-xs font-semibold">
                  <Sparkles className="h-3.5 w-3.5 text-[#B45309]" />
                  Smart Compact
                </div>
                <div className="mt-0.5 text-[11px] text-[#78716C]">
                  {isCompactEligible ? 'Data saver' : 'PDF/DOCX only'}
                </div>
              </button>
            </div>

            {/* PDF Preset Selector */}
            {mode === 'compact' && fileKind === 'pdf' && (
              <div className="grid grid-cols-2 gap-2">
                {(['balanced', 'light'] as PdfPreset[]).map((presetKey) => {
                  const preset = PDF_PRESETS[presetKey];
                  const selected = pdfPreset === presetKey;
                  return (
                    <button
                      key={presetKey}
                      type="button"
                      disabled={isOptimizing}
                      onClick={() => handlePresetSelect(presetKey)}
                      className={`rounded-lg border px-2.5 py-2 text-left transition ${
                        selected
                          ? 'border-[#B45309] bg-white ring-1 ring-[#B45309]/30'
                          : 'border-[#E5E0D8] bg-[#FAF9F6]'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[#1C1917]">{preset.label}</div>
                      <div className="font-mono-tabular text-[11px] text-[#78716C]">
                        {preset.summary}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Optimize Action Button */}
            {mode === 'compact' && isCompactEligible && !prepared && !isOptimizing && (
              <button
                type="button"
                onClick={() => void handleOptimizeAndReady()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3 text-sm font-semibold text-white transition active:bg-[#92400E]"
              >
                <Sparkles className="h-4 w-4" />
                Optimize {fileKind === 'pdf' ? 'PDF' : 'DOCX'} on Device
              </button>
            )}

            {/* Optimization Progress */}
            {isOptimizing && optProgress && (
              <div className="rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] p-3">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-medium text-[#1C1917]">{optProgress.phase}</span>
                  <span className="font-mono-tabular font-semibold text-[#B45309]">
                    {optProgress.percent}%
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-[#E5E0D8]">
                  <div
                    className="h-full rounded-full bg-[#B45309] transition-all duration-150"
                    style={{ width: `${optProgress.percent}%` }}
                  />
                </div>
              </div>
            )}

            {/* Optimization Error */}
            {optError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{optError}</span>
              </div>
            )}

            {/* Prepared / Before -> After Summary Pill */}
            {prepared && !isOptimizing && (
              <div className="rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono-tabular text-xs font-semibold text-[#1C1917]">
                    {formatBytes(prepared.originalSize)}
                    {!prepared.usedOriginal && (
                      <>
                        <span className="mx-1.5 text-[#78716C]">→</span>
                        <span className="text-[#B45309]">
                          {formatBytes(prepared.optimizedSize)}
                        </span>
                      </>
                    )}
                  </div>
                  {!prepared.usedOriginal ? (
                    <span className="rounded-full bg-[#FEF3C7] px-2.5 py-0.5 font-mono-tabular text-[11px] font-semibold text-[#92400E]">
                      −{prepared.savedPercent}% saved
                    </span>
                  ) : (
                    <span className="rounded-full bg-[#E5E0D8] px-2.5 py-0.5 text-[11px] font-semibold text-[#44403C]">
                      Original kept
                    </span>
                  )}
                </div>
                {(prepared.fallbackReason || prepared.detailText) && (
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#57534E]">
                    {prepared.fallbackReason || prepared.detailText}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Room Pairing Card */}
      <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold tracking-wider text-[#57534E] uppercase">
            2. Share Room
          </h2>
          <button
            type="button"
            onClick={handleRegenerateCode}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#57534E] active:text-[#1C1917]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            New code
          </button>
        </div>

        {/* APK Public Web URL Override */}
        {native && (
          <div className="mb-3 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] p-2.5">
            <label
              htmlFor="receiver-web-url"
              className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[#57534E]"
            >
              <Globe className="h-3.5 w-3.5 text-[#B45309]" />
              Receiver Web URL
            </label>
            <input
              id="receiver-web-url"
              type="url"
              inputMode="url"
              value={publicUrl}
              onChange={(e) => handlePublicUrlChange(e.target.value)}
              placeholder="https://docbeam.vercel.app"
              className="font-mono-tabular w-full rounded-lg border border-[#D6D0C5] bg-white px-2.5 py-2 text-xs text-[#1C1917] outline-none focus:border-[#B45309]"
            />
          </div>
        )}

        <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-center">
          <div className="flex h-36 w-36 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#E5E0D8] bg-white p-1.5">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR code for room ${roomCode}`}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="text-xs text-[#78716C]">QR…</div>
            )}
          </div>

          <div className="w-full min-w-0 flex-1 space-y-2.5 text-center sm:text-left">
            <div>
              <div className="text-[11px] font-medium text-[#78716C]">Room Code</div>
              <div className="font-mono-tabular mt-0.5 text-3xl font-bold tracking-[0.14em] text-[#1C1917]">
                {roomCode}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopy(roomCode, 'code')}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-2 py-2.5 text-xs font-semibold text-[#1C1917] active:bg-[#EFEBE3]"
              >
                {copiedTarget === 'code' ? (
                  <Check className="h-3.5 w-3.5 text-[#B45309]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedTarget === 'code' ? 'Copied' : 'Code'}
              </button>

              <button
                type="button"
                onClick={() => void handleCopy(shareUrl, 'link')}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-2 py-2.5 text-xs font-semibold text-[#1C1917] active:bg-[#EFEBE3]"
              >
                {copiedTarget === 'link' ? (
                  <Check className="h-3.5 w-3.5 text-[#B45309]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedTarget === 'link' ? 'Copied' : 'Link'}
              </button>

              <button
                type="button"
                onClick={() => void handleShareLink()}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#B45309] px-2 py-2.5 text-xs font-semibold text-white active:bg-[#92400E]"
              >
                <Share2 className="h-3.5 w-3.5" />
                Share
              </button>
            </div>
          </div>
        </div>

        <p className="font-mono-tabular mt-3 truncate rounded-lg bg-[#FAF9F6] px-2.5 py-1.5 text-[11px] text-[#78716C]">
          {shareUrl}
        </p>

        {peerError && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{peerError}</span>
          </div>
        )}
      </section>

      {/* Transfer Status Card */}
      {(metrics || status === 'connected' || status === 'transferring' || status === 'completed' || status === 'saved' || status === 'paused') && (
        <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <div className="mb-2.5 flex items-center justify-between">
            <h2 className="text-xs font-semibold tracking-wider text-[#57534E] uppercase">
              3. Transfer
            </h2>
            {metrics && (
              <span className="font-mono-tabular text-xs font-bold text-[#B45309]">
                {Math.round(metrics.percent)}%
              </span>
            )}
          </div>

          {metrics && (
            <>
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
                    {status === 'completed' || status === 'saved'
                      ? '0s'
                      : formatDuration(metrics.etaSec)}
                  </div>
                </div>
              </div>

              <div className="font-mono-tabular mt-2 flex items-center justify-between text-[11px] text-[#78716C]">
                <span>
                  {formatBytes(metrics.bytesTransferred)} / {formatBytes(metrics.totalBytes)}
                </span>
                <span>
                  ACK {lastAcked >= 0 ? lastAcked + 1 : 0}/{metrics.totalChunks}
                </span>
              </div>
            </>
          )}

          {prepared && isConnectionOpen(connRef.current) && status !== 'transferring' && (
            <button
              type="button"
              onClick={handleTriggerSend}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3 text-sm font-semibold text-white active:bg-[#92400E]"
            >
              <Send className="h-4 w-4" />
              {status === 'completed' || status === 'saved' ? 'Send Again' : 'Send File Now'}
            </button>
          )}

          {status === 'connected' && !prepared && (
            <p className="mt-1 text-xs text-[#57534E]">
              Peer connected. Choose and prepare a document above to start streaming.
            </p>
          )}

          {status === 'saved' && (
            <div className="mt-3 flex items-center gap-2 rounded-xl bg-[#FEF3C7]/60 px-3 py-2 text-xs font-medium text-[#92400E]">
              <Check className="h-4 w-4 shrink-0" />
              Receiver confirmed all chunks.
            </div>
          )}
        </section>
      )}
    </div>
  );
}
