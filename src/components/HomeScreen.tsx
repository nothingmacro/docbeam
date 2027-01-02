import { ArrowDownToLine, ArrowRight, Send, Settings, X } from 'lucide-react';
import { LANGUAGES, type LangCode, type Strings } from '../lib/i18n';

interface HomeScreenProps {
  t: Strings;
  lang: LangCode;
  settingsOpen: boolean;
  publicUrl: string;
  turnUrl: string;
  onToggleSettings: () => void;
  onSelectLang: (lang: LangCode) => void;
  onPublicUrlChange: (url: string) => void;
  onTurnUrlChange: (url: string) => void;
  onChooseSend: () => void;
  onChooseReceive: () => void;
}

export function HomeScreen({
  t,
  lang,
  settingsOpen,
  publicUrl,
  turnUrl,
  onToggleSettings,
  onSelectLang,
  onPublicUrlChange,
  onTurnUrlChange,
  onChooseSend,
  onChooseReceive,
}: HomeScreenProps) {
  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto flex min-h-dvh w-full max-w-md flex-col px-4">
        {/* Minimal Top Bar */}
        <header className="relative flex items-center justify-between pt-1 pb-2">
          <h1 className="text-xl font-bold tracking-tight text-[#1C1917]">DocBeam</h1>

          <button
            type="button"
            aria-label={t.settings}
            onClick={onToggleSettings}
            className="flex h-11 w-11 items-center justify-center rounded-xl text-[#78716C] transition active:bg-[#E5E0D8]/70 active:text-[#1C1917]"
          >
            {settingsOpen ? <X className="h-5 w-5" /> : <Settings className="h-5 w-5" />}
          </button>

          {settingsOpen && (
            <div className="absolute top-13 right-0 z-20 w-72 rounded-2xl border border-[#E5E0D8] bg-white p-3.5 shadow-lg">
              <div className="mb-2 text-[11px] font-semibold tracking-wider text-[#78716C] uppercase">
                {t.languageLabel}
              </div>
              <div className="mb-3 grid grid-cols-2 gap-1.5">
                {LANGUAGES.map((item) => (
                  <button
                    key={item.code}
                    type="button"
                    onClick={() => onSelectLang(item.code)}
                    className={`min-h-9 rounded-lg border px-2.5 text-xs font-semibold transition ${
                      lang === item.code
                        ? 'border-[#B45309] bg-[#FEF3C7]/60 text-[#92400E]'
                        : 'border-[#E5E0D8] bg-[#FAF9F6] text-[#1C1917]'
                    }`}
                  >
                    {item.nativeLabel}
                  </button>
                ))}
              </div>

              <label
                htmlFor="home-public-url"
                className="mb-1.5 block text-[11px] font-semibold text-[#57534E]"
              >
                {t.receiverWebUrl}
              </label>
              <input
                id="home-public-url"
                type="url"
                inputMode="url"
                value={publicUrl}
                onChange={(e) => onPublicUrlChange(e.target.value)}
                placeholder="https://docbeam-rho.vercel.app"
                className="font-mono-tabular w-full rounded-lg border border-[#D6D0C5] bg-[#FAF9F6] px-2.5 py-2 text-xs text-[#1C1917] outline-none focus:border-[#B45309] focus:bg-white"
              />
              <p className="mt-1.5 text-[10px] leading-snug text-[#78716C]">
                {t.receiverWebUrlHint}
              </p>

              <label
                htmlFor="home-turn-url"
                className="mt-3 mb-1.5 block text-[11px] font-semibold text-[#57534E]"
              >
                {t.turnRelayUrl}
              </label>
              <input
                id="home-turn-url"
                type="url"
                inputMode="url"
                value={turnUrl}
                onChange={(e) => onTurnUrlChange(e.target.value)}
                placeholder="https://example.com/turn"
                className="font-mono-tabular w-full rounded-lg border border-[#D6D0C5] bg-[#FAF9F6] px-2.5 py-2 text-xs text-[#1C1917] outline-none focus:border-[#B45309] focus:bg-white"
              />
              <p className="mt-1.5 text-[10px] leading-snug text-[#78716C]">
                {t.turnRelayUrlHint}
              </p>
            </div>
          )}
        </header>

        {/* Role Selection Content */}
        <main className="flex flex-1 flex-col justify-center py-8">
          <h2 className="mb-6 text-center text-xl font-bold tracking-tight text-[#1C1917]">
            {t.homePrompt}
          </h2>

          <div className="space-y-4">
            <button
              type="button"
              onClick={onChooseSend}
              className="group flex min-h-[112px] w-full items-center gap-4 rounded-2xl border border-[#E5E0D8] bg-white p-5 text-left shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition active:scale-[0.99] active:bg-[#FAF9F6]"
            >
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#B45309] text-white shadow-sm">
                <Send className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-lg font-bold text-[#1C1917]">{t.sendFilesTitle}</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[#78716C]">
                  {t.sendFilesDesc}
                </p>
              </div>
              <ArrowRight className="h-5 w-5 shrink-0 text-[#A8A29E]" />
            </button>

            <button
              type="button"
              onClick={onChooseReceive}
              className="group flex min-h-[112px] w-full items-center gap-4 rounded-2xl border border-[#E5E0D8] bg-white p-5 text-left shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition active:scale-[0.99] active:bg-[#FAF9F6]"
            >
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#1C1917] text-white shadow-sm">
                <ArrowDownToLine className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-lg font-bold text-[#1C1917]">{t.receiveFilesTitle}</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[#78716C]">
                  {t.receiveFilesDesc}
                </p>
              </div>
              <ArrowRight className="h-5 w-5 shrink-0 text-[#A8A29E]" />
            </button>
          </div>
        </main>

        <footer className="pb-2 text-center text-[11px] font-medium text-[#78716C]">
          {t.homeFooter}
        </footer>
      </div>
    </div>
  );
}
