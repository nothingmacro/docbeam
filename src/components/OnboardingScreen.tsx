import { useState } from 'react';
import { Check, Zap } from 'lucide-react';
import { LANGUAGES, TRANSLATIONS, type LangCode } from '../lib/i18n';

interface OnboardingScreenProps {
  initialLang: LangCode;
  onContinue: (lang: LangCode) => void;
}

export function OnboardingScreen({ initialLang, onContinue }: OnboardingScreenProps) {
  const [selected, setSelected] = useState<LangCode>(initialLang);
  const t = TRANSLATIONS[selected];

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto flex min-h-dvh w-full max-w-md flex-col justify-between px-4">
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
            onClick={() => onContinue(selected)}
            className="flex min-h-13 w-full items-center justify-center rounded-2xl bg-[#B45309] px-5 text-base font-semibold text-white shadow-sm transition active:bg-[#92400E]"
          >
            {t.continueBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
