import { useState } from 'react';
import { ArrowLeft, Check, User, Zap } from 'lucide-react';
import { DEFAULT_USER_NAME } from '../lib/contacts';
import { LANGUAGES, TRANSLATIONS, type LangCode } from '../lib/i18n';

interface OnboardingScreenProps {
  initialLang: LangCode;
  initialName?: string;
  onContinue: (lang: LangCode, name: string) => void;
}

export function OnboardingScreen({
  initialLang,
  initialName = '',
  onContinue,
}: OnboardingScreenProps) {
  const [selected, setSelected] = useState<LangCode>(initialLang);
  const [step, setStep] = useState<'lang' | 'name'>('lang');
  const [nameInput, setNameInput] = useState<string>(
    initialName === DEFAULT_USER_NAME ? '' : initialName
  );
  const t = TRANSLATIONS[selected];

  const handleFinish = (e?: React.FormEvent) => {
    e?.preventDefault();
    onContinue(selected, nameInput.trim() || DEFAULT_USER_NAME);
  };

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
                onClick={() => setStep('name')}
                className="flex min-h-13 w-full items-center justify-center rounded-2xl bg-[#B45309] px-5 text-base font-semibold text-white shadow-sm transition active:bg-[#92400E]"
              >
                {t.continueBtn}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleFinish} className="flex flex-1 flex-col justify-between">
            <div className="pt-4">
              <button
                type="button"
                onClick={() => setStep('lang')}
                className="mb-6 flex min-h-11 items-center gap-1 rounded-xl pr-2 pl-1 text-sm font-semibold text-[#57534E] active:bg-[#E5E0D8]/70"
              >
                <ArrowLeft className="h-5 w-5" />
                {t.back}
              </button>

              <div className="mb-6 flex flex-col items-center text-center">
                <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FEF3C7] text-[#B45309]">
                  <User className="h-7 w-7" />
                </div>
                <h2 className="text-xl font-bold tracking-tight text-[#1C1917]">
                  {t.yourNameLabel}
                </h2>
                <p className="mt-1.5 text-sm text-[#78716C]">{t.yourNameHint}</p>
              </div>

              <div className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <input
                  type="text"
                  autoFocus
                  maxLength={32}
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder={t.yourNamePlaceholder}
                  className="min-h-13 w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-4 text-center text-lg font-semibold text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                />
              </div>
            </div>

            <div className="pt-8 pb-2">
              <button
                type="submit"
                className="flex min-h-13 w-full items-center justify-center rounded-2xl bg-[#B45309] px-5 text-base font-semibold text-white shadow-sm transition active:bg-[#92400E]"
              >
                {t.continueBtn}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
