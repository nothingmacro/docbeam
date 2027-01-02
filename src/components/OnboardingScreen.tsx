import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, AtSign, Check, KeyRound, Loader2, X, Zap } from 'lucide-react';
import {
  sanitizeHandleInput,
  tryNormalizeHandle,
  type UserProfile,
} from '../lib/contacts';
import { checkHandleAvailability, claimUniqueHandle, restoreFromKeyFile } from '../lib/identity';
import { LANGUAGES, TRANSLATIONS, type LangCode } from '../lib/i18n';

type HandleStatus = 'idle' | 'invalid' | 'checking' | 'available' | 'taken';

interface OnboardingScreenProps {
  initialLang: LangCode;
  initialName?: string;
  onContinue: (lang: LangCode, profile: UserProfile) => void;
}

export function OnboardingScreen({
  initialLang,
  initialName = '',
  onContinue,
}: OnboardingScreenProps) {
  const [selected, setSelected] = useState<LangCode>(initialLang);
  const [step, setStep] = useState<'lang' | 'userid'>('lang');
  const [handleInput, setHandleInput] = useState<string>('');
  const [nameInput, setNameInput] = useState<string>(initialName);
  const [handleStatus, setHandleStatus] = useState<HandleStatus>('idle');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [restoring, setRestoring] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const t = TRANSLATIONS[selected];

  useEffect(() => {
    if (step !== 'userid') return;
    const raw = handleInput.trim();
    if (!raw) {
      setHandleStatus('idle');
      return;
    }
    const normalized = tryNormalizeHandle(raw);
    if (!normalized) {
      setHandleStatus('invalid');
      return;
    }

    let cancelled = false;
    setHandleStatus('checking');
    const timer = window.setTimeout(() => {
      void checkHandleAvailability(normalized)
        .then((available) => {
          if (!cancelled) {
            setHandleStatus(available ? 'available' : 'taken');
          }
        })
        .catch(() => {
          if (!cancelled) {
            setHandleStatus('idle');
          }
        });
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [handleInput, step]);

  const handleFinish = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (submitting || restoring) return;
    const normalized = tryNormalizeHandle(handleInput);
    if (!normalized) {
      setHandleStatus('invalid');
      setErrorMsg(t.handleInvalid);
      return;
    }
    if (handleStatus === 'taken') {
      setErrorMsg(t.handleTaken);
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const displayName = nameInput.trim() || normalized;
      const claimed = await claimUniqueHandle(normalized, displayName);
      onContinue(selected, {
        uid: claimed.uid,
        userId: claimed.userId,
        displayName: claimed.displayName,
        publicKeyJwk: claimed.publicKeyJwk,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : t.handleTaken;
      if (message.toLowerCase().includes('taken')) {
        setHandleStatus('taken');
        setErrorMsg(t.handleTaken);
      } else {
        setErrorMsg(message);
      }
      setSubmitting(false);
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || restoring || submitting) return;

    setRestoring(true);
    setErrorMsg(null);
    try {
      const jsonText = await file.text();
      const restored = await restoreFromKeyFile(jsonText);
      onContinue(selected, {
        uid: restored.uid,
        userId: restored.userId,
        displayName: restored.displayName,
        publicKeyJwk: restored.publicKeyJwk,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : t.restoreKeyFileFailed;
      setErrorMsg(message || t.restoreKeyFileFailed);
      setRestoring(false);
    }
  };

  const canSubmit =
    Boolean(tryNormalizeHandle(handleInput)) &&
    handleStatus !== 'taken' &&
    handleStatus !== 'checking' &&
    !submitting &&
    !restoring;

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto flex min-h-dvh w-full max-w-md flex-col justify-between px-4">
        {step === 'lang' ? (
          <>
            <div className="pt-10">
              {/* Brand */}
              <div className="mb-8 flex flex-col items-center text-center">
                <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#B45309] text-white shadow-sm">
                  <Zap className="h-7 w-7" />
                </div>
                <h1 className="text-2xl font-bold tracking-tight text-[#1C1917]">DocBeam</h1>
                <p className="mt-1.5 text-sm text-[#78716C]">{t.appSubtitle}</p>
              </div>

              {/* 2-Column Language Grid */}
              <div className="grid grid-cols-2 gap-3">
                {LANGUAGES.map((lang) => {
                  const active = selected === lang.code;
                  return (
                    <button
                      key={lang.code}
                      type="button"
                      onClick={() => setSelected(lang.code)}
                      className={`relative flex min-h-[72px] flex-col items-start justify-center rounded-2xl border px-4 py-3 text-left transition ${
                        active
                          ? 'border-[#B45309] bg-white ring-2 ring-[#B45309]/20'
                          : 'border-[#E5E0D8] bg-white active:bg-[#FAF9F6]'
                      }`}
                    >
                      <span className="text-base font-bold text-[#1C1917]">{lang.nativeLabel}</span>
                      <span className="mt-0.5 text-xs text-[#78716C]">{lang.englishLabel}</span>
                      {active && (
                        <span className="absolute top-3 right-3 flex h-5 w-5 items-center justify-center rounded-full bg-[#B45309] text-white">
                          <Check className="h-3 w-3" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-8 pb-2">
              <button
                type="button"
                onClick={() => setStep('userid')}
                className="flex min-h-13 w-full items-center justify-center rounded-2xl bg-[#B45309] px-5 text-base font-semibold text-white shadow-sm transition active:bg-[#92400E]"
              >
                {t.continueBtn}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={(e) => void handleFinish(e)} className="flex flex-1 flex-col justify-between">
            <div className="pt-4">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setStep('lang');
                }}
                className="mb-6 flex min-h-11 items-center gap-1 rounded-xl pr-2 pl-1 text-sm font-semibold text-[#57534E] active:bg-[#E5E0D8]/70"
              >
                <ArrowLeft className="h-5 w-5" />
                {t.back}
              </button>

              <div className="mb-6 flex flex-col items-center text-center">
                <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FEF3C7] text-[#B45309]">
                  <AtSign className="h-7 w-7" />
                </div>
                <h2 className="text-xl font-bold tracking-tight text-[#1C1917]">
                  {t.createUniqueUserId}
                </h2>
                <p className="mt-1.5 text-sm text-[#78716C]">{t.userIdHint}</p>
              </div>

              <div className="space-y-3 rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <div>
                  <label
                    htmlFor="onboarding-userid"
                    className="mb-1.5 block text-xs font-semibold text-[#57534E]"
                  >
                    {t.userIdLabel}
                  </label>
                  <div className="relative flex items-center">
                    <span className="pointer-events-none absolute left-3.5 text-lg font-bold text-[#B45309]">
                      @
                    </span>
                    <input
                      id="onboarding-userid"
                      type="text"
                      autoFocus
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      maxLength={20}
                      value={handleInput}
                      onChange={(e) => {
                        setHandleInput(sanitizeHandleInput(e.target.value));
                        setErrorMsg(null);
                      }}
                      placeholder="priya_docs"
                      className="font-mono-tabular min-h-13 w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] pr-10 pl-9 text-lg font-bold text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                    />
                    <span className="pointer-events-none absolute right-3.5 flex items-center">
                      {handleStatus === 'checking' && (
                        <Loader2 className="h-4 w-4 animate-spin text-[#78716C]" />
                      )}
                      {handleStatus === 'available' && (
                        <Check className="h-4 w-4 text-[#15803D]" />
                      )}
                      {handleStatus === 'taken' && (
                        <X className="h-4 w-4 text-[#DC2626]" />
                      )}
                    </span>
                  </div>

                  <div className="mt-1.5 min-h-4 text-xs font-semibold">
                    {handleStatus === 'checking' && (
                      <span className="text-[#78716C]">{t.handleChecking}</span>
                    )}
                    {handleStatus === 'available' && (
                      <span className="text-[#15803D]">{t.handleAvailable}</span>
                    )}
                    {handleStatus === 'taken' && (
                      <span className="text-[#DC2626]">{t.handleTaken}</span>
                    )}
                    {handleStatus === 'invalid' && (
                      <span className="text-[#DC2626]">{t.handleInvalid}</span>
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="onboarding-displayname"
                    className="mb-1.5 block text-xs font-semibold text-[#57534E]"
                  >
                    {t.yourNameLabel}
                  </label>
                  <input
                    id="onboarding-displayname"
                    type="text"
                    maxLength={32}
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder={t.yourNamePlaceholder}
                    className="min-h-12 w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-3.5 text-sm font-semibold text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                  />
                </div>

                {errorMsg && (
                  <p className="text-center text-xs font-medium text-[#DC2626]">{errorMsg}</p>
                )}
              </div>
            </div>

            <div className="space-y-2 pt-8 pb-2">
              <button
                type="submit"
                disabled={!canSubmit}
                className="flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl bg-[#B45309] px-5 text-base font-semibold text-white shadow-sm transition active:bg-[#92400E] disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {t.continueBtn}
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".docbeamkey,application/json,.json"
                onChange={(e) => void handleRestoreFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={restoring || submitting}
                onClick={() => fileInputRef.current?.click()}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-xs font-semibold text-[#78716C] transition active:bg-[#E5E0D8]/60 active:text-[#1C1917] disabled:opacity-50"
              >
                {restoring ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#B45309]" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5 text-[#B45309]" />
                )}
                {restoring ? t.restoringAccount : t.restoreFromKeyFileBtn}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
