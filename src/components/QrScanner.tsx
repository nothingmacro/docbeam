import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { CameraOff, X } from 'lucide-react';
import type { Strings } from '../lib/i18n';
import { normalizeRoomCode } from '../lib/p2pConfig';

interface QrScannerProps {
  t: Strings;
  onDetected: (rawCode: string) => void;
  onClose: () => void;
  mode?: 'room' | 'raw';
}

export function QrScanner({ t, onDetected, onClose, mode = 'room' }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectedRef = useRef<boolean>(false);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [starting, setStarting] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let lastScanMs = 0;

    const stopTracks = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        stream = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };

    const scanLoop = () => {
      if (!active || detectedRef.current) return;

      const now = performance.now();
      if (now - lastScanMs >= 90) {
        lastScanMs = now;
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video && canvas && video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth > 0) {
          const targetW = Math.min(video.videoWidth, 640);
          const scale = targetW / video.videoWidth;
          const targetH = Math.max(1, Math.round(video.videoHeight * scale));
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, targetW, targetH);
            const imgData = ctx.getImageData(0, 0, targetW, targetH);
            const decoded = jsQR(imgData.data, targetW, targetH, {
              inversionAttempts: 'dontInvert',
            });
            if (decoded?.data) {
              if (modeRef.current === 'raw') {
                detectedRef.current = true;
                stopTracks();
                onDetectedRef.current(decoded.data);
                return;
              }
              const digits = normalizeRoomCode(decoded.data);
              if (digits.length === 6) {
                detectedRef.current = true;
                stopTracks();
                onDetectedRef.current(digits);
                return;
              }
            }
          }
        }
      }

      rafId = window.requestAnimationFrame(scanLoop);
    };

    const startCamera = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setErrorMsg(t.cameraDenied);
        setStarting(false);
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });

        if (!active) {
          stopTracks();
          return;
        }

        const video = videoRef.current;
        if (!video) {
          stopTracks();
          return;
        }

        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        await video.play();
        setStarting(false);
        rafId = window.requestAnimationFrame(scanLoop);
      } catch {
        setErrorMsg(t.cameraDenied);
        setStarting(false);
      }
    };

    void startCamera();

    return () => {
      active = false;
      stopTracks();
    };
  }, [t.cameraDenied]);

  return (
    <div className="rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] p-3">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#1C1917]">{t.pointCamera}</span>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#E5E0D8] bg-white px-3 text-xs font-semibold text-[#57534E] active:bg-[#F3EFE8]"
        >
          <X className="h-3.5 w-3.5" />
          {t.closeScanner}
        </button>
      </div>

      {errorMsg ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-[#E5E0D8] bg-white px-4 py-6 text-center">
          <CameraOff className="mb-2 h-6 w-6 text-[#78716C]" />
          <p className="text-xs leading-relaxed text-[#57534E]">{errorMsg}</p>
        </div>
      ) : (
        <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-[#1C1917]">
          <video
            ref={videoRef}
            muted
            playsInline
            autoPlay
            className="h-full w-full object-cover"
          />
          <canvas ref={canvasRef} className="hidden" />

          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative h-48 w-48">
              <span className="absolute top-0 left-0 h-7 w-7 rounded-tl-md border-t-[3px] border-l-[3px] border-white/95" />
              <span className="absolute top-0 right-0 h-7 w-7 rounded-tr-md border-t-[3px] border-r-[3px] border-white/95" />
              <span className="absolute bottom-0 left-0 h-7 w-7 rounded-bl-md border-b-[3px] border-l-[3px] border-white/95" />
              <span className="absolute right-0 bottom-0 h-7 w-7 rounded-br-md border-r-[3px] border-b-[3px] border-white/95" />
            </div>
          </div>

          {starting && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#1C1917]/60 text-xs font-medium text-white">
              {t.startingCamera}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
