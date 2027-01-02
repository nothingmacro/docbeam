import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Camera,
  Check,
  Copy,
  QrCode,
  Share2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  buildAddContactUrl,
  formatDocBeamId,
  normalizeDocBeamId,
  parseAddContactPayload,
  type UserProfile,
} from '../lib/contacts';
import { shareTextOrUrl } from '../lib/fileWriter';
import type { Strings } from '../lib/i18n';
import { isNativeApp } from '../lib/p2pConfig';
import { QrScanner } from './QrScanner';

export type ContactsModalTab = 'add' | 'myid';

interface ContactsModalProps {
  t: Strings;
  profile: UserProfile;
  publicUrl: string;
  initialTab: ContactsModalTab;
  prefill?: { id: string; name: string } | null;
  onSaveContact: (id: string, name: string) => void;
  onClose: () => void;
}

export function ContactsModal({
  t,
  profile,
  publicUrl,
  initialTab,
  prefill,
  onSaveContact,
  onClose,
}: ContactsModalProps) {
  const native = isNativeApp();
  const [tab, setTab] = useState<ContactsModalTab>(prefill ? 'add' : initialTab);
  const [idInput, setIdInput] = useState<string>(() =>
    prefill ? formatDocBeamId(prefill.id) : ''
  );
  const [nameInput, setNameInput] = useState<string>(() => prefill?.name ?? '');
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedTarget, setCopiedTarget] = useState<'id' | 'link' | null>(null);

  const formattedMyId = formatDocBeamId(profile.id);
  const myAddUrl = buildAddContactUrl(profile, native ? publicUrl : undefined);

  useEffect(() => {
    if (prefill) {
      setTab('add');
      setIdInput(formatDocBeamId(prefill.id));
      setNameInput(prefill.name);
      setErrorMsg(null);
    }
  }, [prefill]);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(myAddUrl, {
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
  }, [myAddUrl]);

  const handleCopy = async (text: string, target: 'id' | 'link') => {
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
  };

  const handleShareMyId = async () => {
    const shared = await shareTextOrUrl(
      'DocBeam',
      `${profile.name} — ${formattedMyId}`,
      myAddUrl
    );
    if (!shared) {
      await handleCopy(myAddUrl, 'link');
    }
  };

  const handleQrDetected = (raw: string) => {
    setScannerOpen(false);
    const parsed = parseAddContactPayload(raw);
    if (!parsed) {
      setErrorMsg(t.invalidDocBeamId);
      return;
    }
    if (parsed.id === profile.id) {
      setErrorMsg(t.cannotAddSelf);
      return;
    }
    setIdInput(formatDocBeamId(parsed.id));
    if (parsed.name) {
      setNameInput(parsed.name);
    }
    setErrorMsg(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const digits = normalizeDocBeamId(idInput);
    if (digits.length !== 8) {
      setErrorMsg(t.invalidDocBeamId);
      return;
    }
    if (digits === profile.id) {
      setErrorMsg(t.cannotAddSelf);
      return;
    }
    onSaveContact(digits, nameInput.trim() || formatDocBeamId(digits));
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-[#1C1917]/40 p-0 sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-md rounded-t-3xl border border-[#E5E0D8] bg-white p-5 shadow-xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="mb-4 flex items-center justify-between">
          <div className="inline-flex rounded-xl bg-[#F3EFE8] p-1">
            <button
              type="button"
              onClick={() => {
                setTab('add');
                setScannerOpen(false);
                setErrorMsg(null);
              }}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                tab === 'add'
                  ? 'bg-white text-[#1C1917] shadow-sm'
                  : 'text-[#78716C]'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" />
              {t.addContactTab}
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('myid');
                setScannerOpen(false);
                setErrorMsg(null);
              }}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                tab === 'myid'
                  ? 'bg-white text-[#1C1917] shadow-sm'
                  : 'text-[#78716C]'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" />
              {t.myIdTab}
            </button>
          </div>

          <button
            type="button"
            aria-label={t.close}
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-[#78716C] active:bg-[#F3EFE8] active:text-[#1C1917]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {tab === 'add' ? (
          <div className="space-y-4">
            {scannerOpen ? (
              <QrScanner
                t={t}
                mode="raw"
                onDetected={handleQrDetected}
                onClose={() => setScannerOpen(false)}
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setScannerOpen(true);
                }}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 text-sm font-semibold text-[#1C1917] transition active:bg-[#EFEBE3]"
              >
                <Camera className="h-4 w-4 text-[#B45309]" />
                {t.scanIdQr}
              </button>
            )}

            <div className="flex items-center gap-3 text-[11px] font-medium text-[#A8A29E]">
              <span className="h-px flex-1 bg-[#E5E0D8]" />
              {t.or}
              <span className="h-px flex-1 bg-[#E5E0D8]" />
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="contact-id-input"
                  className="mb-1 block text-xs font-semibold text-[#57534E]"
                >
                  {t.contactIdLabel}
                </label>
                <input
                  id="contact-id-input"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9 ]*"
                  value={idInput}
                  onChange={(e) => {
                    setIdInput(formatDocBeamId(e.target.value));
                    setErrorMsg(null);
                  }}
                  placeholder="4829 1703"
                  className="font-mono-tabular min-h-12 w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-3.5 text-center text-xl font-bold tracking-[0.12em] text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                />
              </div>

              <div>
                <label
                  htmlFor="contact-name-input"
                  className="mb-1 block text-xs font-semibold text-[#57534E]"
                >
                  {t.contactNameLabel}
                </label>
                <input
                  id="contact-name-input"
                  type="text"
                  maxLength={32}
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder={t.contactNamePlaceholder}
                  className="min-h-11 w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-3.5 text-sm font-medium text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                />
              </div>

              {errorMsg && (
                <p className="text-center text-xs font-medium text-[#DC2626]">{errorMsg}</p>
              )}

              <button
                type="submit"
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white shadow-sm transition active:bg-[#92400E]"
              >
                <UserPlus className="h-4 w-4" />
                {t.saveContactBtn}
              </button>
            </form>
          </div>
        ) : (
          <div className="text-center">
            <div className="mx-auto mb-3.5 flex h-48 w-48 items-center justify-center overflow-hidden rounded-2xl border border-[#E5E0D8] bg-white p-2.5">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR ${formattedMyId}`}
                  className="h-full w-full object-contain"
                />
              ) : (
                <span className="text-xs text-[#78716C]">QR…</span>
              )}
            </div>

            <div className="text-[11px] font-medium tracking-wider text-[#78716C] uppercase">
              {t.yourDocBeamId}
            </div>
            <div className="font-mono-tabular mt-1 text-3xl font-bold tracking-[0.1em] text-[#1C1917]">
              {formattedMyId}
            </div>
            <p className="mt-1 text-xs font-medium text-[#57534E]">{profile.name}</p>

            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleCopy(profile.id, 'id')}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-3 text-xs font-semibold text-[#1C1917] active:bg-[#EFEBE3]"
              >
                {copiedTarget === 'id' ? (
                  <>
                    <Check className="h-4 w-4 text-[#15803D]" />
                    {t.copied}
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4 text-[#78716C]" />
                    {t.copyId}
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleShareMyId()}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-[#B45309] px-3 text-xs font-semibold text-white active:bg-[#92400E]"
              >
                {copiedTarget === 'link' ? (
                  <>
                    <Check className="h-4 w-4" />
                    {t.linkCopied}
                  </>
                ) : (
                  <>
                    <Share2 className="h-4 w-4" />
                    {t.shareMyId}
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
