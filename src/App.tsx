import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDownToLine, Send, Zap } from 'lucide-react';
import { ReceivePanel } from './components/ReceivePanel';
import { SendPanel } from './components/SendPanel';
import { formatRoomCode } from './lib/p2pConfig';
import type { TransferStatus } from './lib/p2pTransfer';
import './index.css';

type Tab = 'send' | 'receive';

const STATUS_META: Record<TransferStatus, { label: string; dot: string; badge: string }> = {
  idle: {
    label: 'Waiting',
    dot: 'bg-[#A8A29E]',
    badge: 'bg-[#EFECE6] text-[#57534E] border-[#E5E0D8]',
  },
  waiting: {
    label: 'Waiting',
    dot: 'bg-[#D97706]',
    badge: 'bg-[#FEF3C7]/60 text-[#92400E] border-[#FDE68A]',
  },
  connecting: {
    label: 'Connecting',
    dot: 'bg-[#D97706] animate-pulse',
    badge: 'bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]',
  },
  connected: {
    label: 'Direct P2P Connected',
    dot: 'bg-emerald-600',
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  transferring: {
    label: 'Transferring',
    dot: 'bg-[#B45309] animate-pulse',
    badge: 'bg-[#FEF3C7] text-[#92400E] border-[#F59E0B]/40',
  },
  paused: {
    label: 'Paused',
    dot: 'bg-amber-600',
    badge: 'bg-amber-50 text-amber-900 border-amber-200',
  },
  completed: {
    label: 'Saved',
    dot: 'bg-emerald-600',
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  saved: {
    label: 'Saved',
    dot: 'bg-emerald-600',
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  error: {
    label: 'Error',
    dot: 'bg-red-600',
    badge: 'bg-red-50 text-red-800 border-red-200',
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

  useEffect(() => {
    if (initialCode) {
      setActiveTab('receive');
    }
  }, [initialCode]);

  const currentStatus = activeTab === 'send' ? sendStatus : receiveStatus;
  const badgeMeta = STATUS_META[currentStatus];

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto w-full max-w-md px-4">
        {/* Header */}
        <header className="mb-4 flex items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#B45309] text-white shadow-sm">
              <Zap className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg leading-tight font-bold tracking-tight text-[#1C1917]">
                DocBeam
              </h1>
              <p className="text-[11px] leading-tight text-[#78716C]">
                Direct P2P · No cloud upload
              </p>
            </div>
          </div>

          <div
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${badgeMeta.badge}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${badgeMeta.dot}`} />
            {badgeMeta.label}
          </div>
        </header>

        {/* Two-Tab Switcher */}
        <nav
          aria-label="Transfer mode"
          className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-[#E5E0D8] bg-[#ECE7DE]/70 p-1"
        >
          <button
            type="button"
            onClick={() => setActiveTab('send')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 text-sm font-semibold transition ${
              activeTab === 'send'
                ? 'bg-white text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.08)]'
                : 'text-[#57534E]'
            }`}
          >
            <Send className="h-4 w-4" />
            Send
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('receive')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 text-sm font-semibold transition ${
              activeTab === 'receive'
                ? 'bg-white text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.08)]'
                : 'text-[#57534E]'
            }`}
          >
            <ArrowDownToLine className="h-4 w-4" />
            Receive
          </button>
        </nav>

        {/* Panels stay mounted to preserve active transfers & partial buffers */}
        <main>
          <div className={activeTab === 'send' ? '' : 'hidden'}>
            <SendPanel active={activeTab === 'send'} onStatusChange={setSendStatus} />
          </div>
          <div className={activeTab === 'receive' ? '' : 'hidden'}>
            <ReceivePanel initialCode={initialCode} onStatusChange={setReceiveStatus} />
          </div>
        </main>

        <footer className="mt-6 text-center text-[11px] text-[#78716C]">
          WebRTC encrypted peer-to-peer · Files never touch a server
        </footer>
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
