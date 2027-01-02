import {
  ArrowDownToLine,
  QrCode,
  Send,
  Settings,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  formatDocBeamId,
  getInitials,
  type SavedContact,
  type UserProfile,
} from '../lib/contacts';
import type { InboxStatus } from '../lib/inboxService';
import { LANGUAGES, type LangCode, type Strings } from '../lib/i18n';

interface HomeScreenProps {
  t: Strings;
  lang: LangCode;
  profile: UserProfile;
  contacts: SavedContact[];
  inboxStatus: InboxStatus;
  settingsOpen: boolean;
  publicUrl: string;
  turnUrl: string;
  onToggleSettings: () => void;
  onSelectLang: (lang: LangCode) => void;
  onNameChange: (name: string) => void;
  onPublicUrlChange: (url: string) => void;
  onTurnUrlChange: (url: string) => void;
  onOpenMyId: () => void;
  onOpenAddContact: () => void;
  onSendToContact: (contact: SavedContact) => void;
  onRemoveContact: (id: string) => void;
  onChooseSend: () => void;
  onChooseReceive: () => void;
}

export function HomeScreen({
  t,
  lang,
  profile,
  contacts,
  inboxStatus,
  settingsOpen,
  publicUrl,
  turnUrl,
  onToggleSettings,
  onSelectLang,
  onNameChange,
  onPublicUrlChange,
  onTurnUrlChange,
  onOpenMyId,
  onOpenAddContact,
  onSendToContact,
  onRemoveContact,
  onChooseSend,
  onChooseReceive,
}: HomeScreenProps) {
  const pill =
    inboxStatus === 'online'
      ? { label: t.statusReady, dot: 'bg-[#15803D]', style: 'bg-[#F0FDF4] text-[#15803D]' }
      : inboxStatus === 'connecting'
        ? {
            label: t.statusConnecting,
            dot: 'bg-[#D97706] animate-pulse',
            style: 'bg-[#FEF3C7] text-[#92400E]',
          }
        : { label: t.statusOffline, dot: 'bg-[#DC2626]', style: 'bg-[#FEF2F2] text-[#DC2626]' };

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto flex min-h-dvh w-full max-w-md flex-col px-4">
        {/* Top Bar: DocBeam + status pill on left; My ID/QR + Settings on right */}
        <header className="relative flex items-center justify-between gap-2 pt-1 pb-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-[#1C1917]">DocBeam</h1>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${pill.style}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${pill.dot}`} />
              {pill.label}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label={t.showMyIdBtn}
              onClick={onOpenMyId}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-[#57534E] transition active:bg-[#E5E0D8]/70 active:text-[#1C1917]"
            >
              <QrCode className="h-5 w-5" />
            </button>

            <button
              type="button"
              aria-label={t.settings}
              onClick={onToggleSettings}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-[#78716C] transition active:bg-[#E5E0D8]/70 active:text-[#1C1917]"
            >
              {settingsOpen ? <X className="h-5 w-5" /> : <Settings className="h-5 w-5" />}
            </button>
          </div>

          {settingsOpen && (
            <div className="absolute top-13 right-0 z-20 w-76 rounded-2xl border border-[#E5E0D8] bg-white p-3.5 shadow-lg">
              <label
                htmlFor="home-user-name"
                className="mb-1.5 block text-[11px] font-semibold text-[#57534E]"
              >
                {t.yourNameLabel}
              </label>
              <input
                id="home-user-name"
                type="text"
                maxLength={32}
                value={profile.name}
                onChange={(e) => onNameChange(e.target.value)}
                placeholder={t.yourNamePlaceholder}
                className="mb-3 w-full rounded-lg border border-[#D6D0C5] bg-[#FAF9F6] px-2.5 py-2 text-xs font-medium text-[#1C1917] outline-none focus:border-[#B45309] focus:bg-white"
              />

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

        <main className="flex flex-1 flex-col gap-5 py-2">
          {/* Top Section: Quick Send to Contacts */}
          <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-[#1C1917]">{t.quickSendTitle}</h2>
              {contacts.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenAddContact}
                  className="inline-flex min-h-8 items-center rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 text-[11px] font-semibold text-[#B45309] transition active:bg-[#FEF3C7]/60"
                >
                  {t.addContactBtn}
                </button>
              )}
            </div>

            {contacts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#D6D0C5] bg-[#FAF9F6] px-4 py-5 text-center">
                <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
                  <Users className="h-5 w-5" />
                </div>
                <p className="text-xs leading-relaxed text-[#78716C]">{t.contactsEmptyHint}</p>
                <div className="mt-3.5 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={onOpenAddContact}
                    className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-[#B45309] px-3 text-xs font-semibold text-white transition active:bg-[#92400E]"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    {t.addContactBtn.replace(/^\+\s*/, '')}
                  </button>
                  <button
                    type="button"
                    onClick={onOpenMyId}
                    className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D8] bg-white px-3 text-xs font-semibold text-[#1C1917] transition active:bg-[#EFEBE3]"
                  >
                    <QrCode className="h-3.5 w-3.5 text-[#78716C]" />
                    {t.showMyIdBtn}
                  </button>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[#F0ECE4]">
                {contacts.map((contact) => (
                  <div
                    key={contact.id}
                    className="flex items-center gap-2 py-2 first:pt-0 last:pb-0"
                  >
                    <button
                      type="button"
                      onClick={() => onSendToContact(contact)}
                      className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 py-1 text-left transition active:bg-[#FAF9F6]"
                    >
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FEF3C7] text-sm font-bold text-[#92400E]">
                        {getInitials(contact.name)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-[#1C1917]">
                          {contact.name}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-[#78716C]">
                          {formatDocBeamId(contact.id)}
                        </div>
                      </div>
                      <Send className="h-4 w-4 shrink-0 text-[#B45309]" />
                    </button>

                    <button
                      type="button"
                      aria-label={`${t.removeContactAria} ${contact.name}`}
                      onClick={() => onRemoveContact(contact.id)}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#A8A29E] transition active:bg-[#FEF2F2] active:text-[#DC2626]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Bottom Section: Send or Receive with Stranger */}
          <section className="space-y-2.5">
            <h2 className="px-0.5 text-xs font-semibold tracking-wider text-[#78716C] uppercase">
              {t.withStrangerTitle}
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={onChooseSend}
                className="flex min-h-[120px] flex-col items-start justify-between rounded-2xl border border-[#E5E0D8] bg-white p-4 text-left shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition active:scale-[0.99] active:bg-[#FAF9F6]"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#B45309] text-white shadow-sm">
                  <Send className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-base font-bold text-[#1C1917]">{t.sendStrangerTitle}</div>
                  <div className="text-xs font-medium text-[#78716C]">{t.sendStrangerDesc}</div>
                </div>
              </button>

              <button
                type="button"
                onClick={onChooseReceive}
                className="flex min-h-[120px] flex-col items-start justify-between rounded-2xl border border-[#E5E0D8] bg-white p-4 text-left shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition active:scale-[0.99] active:bg-[#FAF9F6]"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#1C1917] text-white shadow-sm">
                  <ArrowDownToLine className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-base font-bold text-[#1C1917]">
                    {t.receiveStrangerTitle}
                  </div>
                  <div className="text-xs font-medium text-[#78716C]">
                    {t.receiveStrangerDesc}
                  </div>
                </div>
              </button>
            </div>
          </section>
        </main>

        <footer className="pt-4 pb-2 text-center text-[11px] font-medium text-[#78716C]">
          {t.homeFooter}
        </footer>
      </div>
    </div>
  );
}
