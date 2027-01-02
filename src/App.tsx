import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Settings, X } from 'lucide-react';
import { ReceivePanel } from './components/ReceivePanel';
import { SendPanel } from './components/SendPanel';
import {
  formatRoomCode,
  getPublicWebUrl,
  setPublicWebUrl,
} from './lib/p2pConfig';
import type { TransferStatus } from './lib/p2pTransfer';
import './index.css';

type Tab = 'send' | 'receive';

const STATUS_BADGE: Record<TransferStatus, { label: string; dot: string; style: string }> = {
  idle: {
    label: 'Ready',
    dot: 'bg-[#A8A29E]',
    style: 'bg-[#EFECE6] text-[#57534E]',
  },
  waiting: {
    label: 'Ready',
    dot: 'bg-[#D97706]',
    style: 'bg-[#FEF3C7]/70 text-[#92400E]',
  },
  connecting: {
    label: 'Connecting',
    dot: 'bg-[#D97706] animate-pulse',
    style: 'bg-[#FEF3C7] text-[#92400E]',
  },
  connected: {
    label: 'Connected',
    dot: 'bg-[#15803D]',
    style: 'bg-[#F0FDF4] text-[#15803D]',
  },
  transferring: {
    label: 'Transferring',
    dot: 'bg-[#B45309] animate-pulse',
    style: 'bg-[#FEF3C7] text-[#92400E]',
  },
  paused: {
    label: 'Paused',
    dot: 'bg-[#D97706]',
    style: 'bg-[#FEF3C7]/80 text-[#92400E]',
  },
  completed: {
    label: 'Complete',
    dot: 'bg-[#15803D]',
    style: 'bg-[#F0FDF4] text-[#15803D]',
  },
  cancelled: {
    label: 'Cancelled',
    dot: 'bg-[#78716C]',
    style: 'bg-[#EFECE6] text-[#57534E]',
  },
  error: {
    label: 'Offline',
    dot: 'bg-[#DC2626]',
    style: 'bg-[#FEF2F2] text-[#DC2626]',
  },
};

function getInitialCodeFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    return code ? formatRoomCode(code) : '';
  } catch {
    return '';
  }
}

export function App() {
  const [initialCode] = useState<string>(() => getInitialCodeFromUrl());
  const [activeTab, setActiveTab] = useState<Tab>(() => (initialCode ? 'receive' : 'send'));
  const [sendStatus, setSendStatus] = useState<TransferStatus>('waiting');
  const [receiveStatus, setReceiveStatus] = useState<TransferStatus>('idle');
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [publicUrl, setPublicUrlState] = useState<string>(() => getPublicWebUrl());

  useEffect(() => {
    if (initialCode) {
      setActiveTab('receive');
    }
  }, [initialCode]);

  const currentStatus = activeTab === 'send' ? sendStatus : receiveStatus;
  const badge = STATUS_BADGE[currentStatus];

  const handlePublicUrlChange = (val: string) => {
    setPublicUrlState(val);
    if (val.trim().length > 0) {
      setPublicWebUrl(val);
    }
  };

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto w-full max-w-md px-4">
        {/* Ultra-clean Header */}
        <header className="relative mb-4 flex items-center justify-between pt-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-bold tracking-tight text-[#1C1917]">DocBeam</h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.style}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
              {badge.label}
            </span>
          </div>

          <button
            type="button"
            aria-label="Receiver Web URL settings"
            onClick={() => setSettingsOpen((prev) => !prev)}
            className="flex h-11 w-11 items-center justify-center rounded-xl text-[#78716C] transition active:bg-[#E5E0D8]/70 active:text-[#1C1917]"
          >
            {settingsOpen ? <X className="h-4 w-4" /> : <Settings className="h-4 w-4" />}
          </button>

          {settingsOpen && (
            <div className="absolute top-12 right-0 z-20 w-72 rounded-xl border border-[#E5E0D8] bg-white p-3 shadow-lg">
              <label
                htmlFor="public-url-input"
                className="mb-1.5 block text-[11px] font-semibold text-[#57534E]"
              >
                Receiver Web URL
              </label>
              <input
                id="public-url-input"
                type="url"
                inputMode="url"
                value={publicUrl}
                onChange={(e) => handlePublicUrlChange(e.target.value)}
                placeholder="https://docbeam.vercel.app"
                className="font-mono-tabular w-full rounded-lg border border-[#D6D0C5] bg-[#FAF9F6] px-2.5 py-2 text-xs text-[#1C1917] outline-none focus:border-[#B45309] focus:bg-white"
              />
              <p className="mt-1.5 text-[10px] leading-snug text-[#78716C]">
                Used for QR codes and share links when running as the Android APK.
              </p>
            </div>
          )}
        </header>

        {/* 2-Tab Pill Switcher */}
        <nav
          aria-label="Transfer mode"
          className="mb-4 grid grid-cols-2 gap-1 rounded-full border border-[#E5E0D8] bg-[#ECE7DE]/70 p-1"
        >
          <button
            type="button"
            onClick={() => setActiveTab('send')}
            className={`min-h-11 rounded-full py-2 text-sm font-semibold transition ${
              activeTab === 'send'
                ? 'bg-white text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.08)]'
                : 'text-[#78716C]'
            }`}
          >
            Send
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('receive')}
            className={`min-h-11 rounded-full py-2 text-sm font-semibold transition ${
              activeTab === 'receive'
                ? 'bg-white text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.08)]'
                : 'text-[#78716C]'
            }`}
          >
            Receive
          </button>
        </nav>

        <main>
          <div className={activeTab === 'send' ? '' : 'hidden'}>
            <SendPanel
              active={activeTab === 'send'}
              publicUrl={publicUrl}
              onStatusChange={setSendStatus}
            />
          </div>
          <div className={activeTab === 'receive' ? '' : 'hidden'}>
            <ReceivePanel initialCode={initialCode} onStatusChange={setReceiveStatus} />
          </div>
        </main>
      </div>
    </div>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
