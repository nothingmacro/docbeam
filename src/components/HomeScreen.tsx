import { useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  BadgeCheck,
  Inbox,
  KeyRound,
  Loader2,
  QrCode,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  formatHandle,
  getInitials,
  type SavedContact,
  type UserProfile,
} from '../lib/contacts';
import { inspectFileMeta } from '../lib/fileSafety';
import type { CompletedFile } from '../lib/fileWriter';
import type { InboxStatus, OfferMessage } from '../lib/inboxService';
import { LANGUAGES, type LangCode, type Strings } from '../lib/i18n';
import { computeMatchCode } from '../lib/identity';
import { formatBytes } from '../lib/p2pConfig';
import { QuarantineFileCard } from './QuarantineFileCard';

export interface QuietInboxOffer {
  offer: OfferMessage;
  senderName: string;
  replyDismiss: () => void;
}

interface HomeScreenProps {
  t: Strings;
  lang: LangCode;
  profile: UserProfile;
  contacts: SavedContact[];
  inboxStatus: InboxStatus;
  inboxOffers: QuietInboxOffer[];
  quarantinedFiles: CompletedFile[];
  strictFilter: boolean;
  settingsOpen: boolean;
  publicUrl: string;
  turnUrl: string;
  onToggleSettings: () => void;
  onToggleStrictFilter: () => void;
  onSelectLang: (lang: LangCode) => void;
  onNameChange: (name: string) => void;
  onPublicUrlChange: (url: string) => void;
  onTurnUrlChange: (url: string) => void;
  onBackupKeyFile: () => Promise<void>;
  onDeleteUserId: () => Promise<void>;
  onAcceptOffer: (offer: OfferMessage) => void;
  onDismissOffer: (sessionCode: string) => void;
  onSaveQuarantinedFile: (file: CompletedFile) => Promise<void>;
  onDeleteQuarantinedFile: (file: CompletedFile) => Promise<void>;
  onOpenMyId: () => void;
  onOpenAddContact: () => void;
  onSendToContact: (contact: SavedContact) => void;
  onRemoveContact: (userId: string) => void;
  onChooseSend: () => void;
  onChooseReceive: () => void;
}

export function HomeScreen({
  t,
  lang,
  profile,
  contacts,
  inboxStatus,
  inboxOffers,
  quarantinedFiles,
  strictFilter,
  settingsOpen,
  publicUrl,
  turnUrl,
  onToggleSettings,
  onToggleStrictFilter,
  onSelectLang,
  onNameChange,
  onPublicUrlChange,
  onTurnUrlChange,
  onBackupKeyFile,
  onDeleteUserId,
  onAcceptOffer,
  onDismissOffer,
  onSaveQuarantinedFile,
  onDeleteQuarantinedFile,
  onOpenMyId,
  onOpenAddContact,
  onSendToContact,
  onRemoveContact,
  onChooseSend,
  onChooseReceive,
}: HomeScreenProps) {
  const [backupState, setBackupState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [backupError, setBackupError] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const handleBackupClick = async () => {
    if (backupState === 'saving') return;
    setBackupState('saving');
    setBackupError(null);
    try {
      await onBackupKeyFile();
      setBackupState('saved');
      window.setTimeout(() => setBackupState('idle'), 2400);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : t.backupKeyFileFailed);
      setBackupState('error');
    }
  };

  const handleConfirmDelete = async () => {
    if (deletingId) return;
    setDeletingId(true);
    setDeleteError(null);
    try {
      await onDeleteUserId();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : t.deleteUserIdBtn);
      setDeletingId(false);
    }
  };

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

  const inboxCount = inboxOffers.length + quarantinedFiles.length;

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
            <div className="absolute top-13 right-0 z-20 max-h-[75dvh] w-76 overflow-y-auto rounded-2xl border border-[#E5E0D8] bg-white p-3.5 shadow-lg">
              <div className="mb-3 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-2">
                <div className="text-[10px] font-semibold tracking-wider text-[#78716C] uppercase">
                  {t.userIdLabel}
                </div>
                <div className="font-mono-tabular mt-0.5 text-sm font-bold text-[#1C1917]">
                  {formatHandle(profile.userId)}
                </div>
              </div>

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
                value={profile.displayName}
                onChange={(e) => onNameChange(e.target.value)}
                placeholder={t.yourNamePlaceholder}
                className="mb-3 w-full rounded-lg border border-[#D6D0C5] bg-[#FAF9F6] px-2.5 py-2 text-xs font-medium text-[#1C1917] outline-none focus:border-[#B45309] focus:bg-white"
              />

              {/* Strict File Filter Toggle (Default ON) */}
              <div className="mb-3 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#1C1917]">
                    {t.strictFileFilter}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={strictFilter}
                    aria-label={t.strictFileFilter}
                    onClick={onToggleStrictFilter}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                      strictFilter ? 'bg-[#15803D]' : 'bg-[#D6D0C5]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                        strictFilter ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
                <p className="mt-1 text-[10px] leading-snug text-[#78716C]">
                  {t.strictFileFilterHint}
                </p>
              </div>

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

              <div className="mt-3 space-y-2 border-t border-[#F0ECE4] pt-3">
                <button
                  type="button"
                  disabled={backupState === 'saving' || deletingId}
                  onClick={() => void handleBackupClick()}
                  className="flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 text-xs font-semibold text-[#1C1917] transition active:bg-[#EFEBE3] disabled:opacity-50"
                >
                  {backupState === 'saving' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#B45309]" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5 text-[#B45309]" />
                  )}
                  {backupState === 'saved' ? t.backupKeyFileSaved : t.backupKeyFileBtn}
                </button>
                {backupError && (
                  <p className="text-center text-[10px] font-medium text-[#DC2626]">
                    {backupError}
                  </p>
                )}

                {!confirmDeleteOpen ? (
                  <button
                    type="button"
                    disabled={deletingId}
                    onClick={() => {
                      setDeleteError(null);
                      setConfirmDeleteOpen(true);
                    }}
                    className="flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2.5 text-xs font-semibold text-[#DC2626] transition active:bg-[#FEE2E2] disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t.deleteUserIdBtn}
                  </button>
                ) : (
                  <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-2.5">
                    <p className="text-[10px] leading-snug font-medium text-[#991B1B]">
                      {t.deleteUserIdConfirm}
                    </p>
                    {deleteError && (
                      <p className="mt-1 text-[10px] font-semibold text-[#B91C1C]">
                        {deleteError}
                      </p>
                    )}
                    <div className="mt-2 grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={deletingId}
                        onClick={() => setConfirmDeleteOpen(false)}
                        className="min-h-8 rounded-md border border-[#E5E0D8] bg-white px-2 text-[11px] font-semibold text-[#57534E] disabled:opacity-50"
                      >
                        {t.cancelBtn}
                      </button>
                      <button
                        type="button"
                        disabled={deletingId}
                        onClick={() => void handleConfirmDelete()}
                        className="flex min-h-8 items-center justify-center gap-1 rounded-md bg-[#DC2626] px-2 text-[11px] font-semibold text-white disabled:opacity-50"
                      >
                        {deletingId && <Loader2 className="h-3 w-3 animate-spin" />}
                        {deletingId ? t.deletingUserId : t.confirmDeleteBtn}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </header>

        <main className="flex flex-1 flex-col gap-5 py-2">
          {/* Gate 1: Quiet Inbox (zero-auto-download offers + unsaved quarantined files) */}
          <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Inbox className="h-4 w-4 text-[#B45309]" />
                <h2 className="text-sm font-bold text-[#1C1917]">{t.quietInboxTitle}</h2>
              </div>
              {inboxCount > 0 && (
                <span className="font-mono-tabular inline-flex min-w-5 items-center justify-center rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-bold text-[#92400E]">
                  {inboxCount}
                </span>
              )}
            </div>

            {inboxCount === 0 ? (
              <p className="mt-1.5 text-xs text-[#78716C]">{t.quietInboxEmpty}</p>
            ) : (
              <div className="mt-3 space-y-2.5">
                {inboxOffers.map((entry) => {
                  const { offer, senderName } = entry;
                  const metaResults = offer.files.map((f) => ({
                    file: f,
                    safety: inspectFileMeta(f.name),
                  }));
                  const hasBlocked = metaResults.some((m) => m.safety.level === 'blocked');
                  const hasCaution = metaResults.some((m) => m.safety.level === 'caution');
                  const blockReceive = strictFilter && hasBlocked;
                  const firstBlockedWarning = metaResults.find(
                    (m) => m.safety.level === 'blocked'
                  )?.safety.warning;
                  const matchCode = computeMatchCode(
                    offer.fromUserId,
                    profile.userId,
                    offer.sessionCode
                  );

                  return (
                    <div
                      key={offer.sessionCode}
                      className={`rounded-xl border p-3 ${
                        hasBlocked
                          ? 'border-[#FECACA] bg-[#FEF2F2]/70'
                          : hasCaution
                            ? 'border-[#FDE68A] bg-[#FFFBEB]/70'
                            : 'border-[#E5E0D8] bg-[#FAF9F6]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-bold text-[#1C1917]">{senderName}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#F0FDF4] px-2 py-0.5 text-[10px] font-semibold text-[#15803D]">
                              <BadgeCheck className="h-3 w-3" />
                              {t.verifiedBadge} {formatHandle(offer.fromUserId)}
                            </span>
                            <span className="font-mono-tabular inline-flex items-center gap-1 rounded-full border border-[#E5E0D8] bg-white px-2 py-0.5 text-[10px] font-bold text-[#1C1917]">
                              {t.verifyCodeLabel}: {matchCode}
                            </span>
                          </div>
                          <p className="font-mono-tabular mt-1 text-[11px] text-[#78716C]">
                            {offer.fileCount}{' '}
                            {offer.fileCount === 1 ? t.fileSingular : t.filePlural} •{' '}
                            {formatBytes(offer.totalSize)}
                          </p>
                        </div>

                        {hasBlocked ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FEE2E2] px-2 py-0.5 text-[10px] font-semibold text-[#B91C1C]">
                            <ShieldAlert className="h-3 w-3" />
                            {blockReceive ? t.blockedUnsafeType : t.safetyBlocked}
                          </span>
                        ) : hasCaution ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-semibold text-[#92400E]">
                            <AlertTriangle className="h-3 w-3" />
                            {t.safetyCaution}
                          </span>
                        ) : (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#F0FDF4] px-2 py-0.5 text-[10px] font-semibold text-[#15803D]">
                            <ShieldCheck className="h-3 w-3" />
                            {t.safetySafe}
                          </span>
                        )}
                      </div>

                      <div className="mt-2 space-y-1 rounded-lg bg-white/80 px-2.5 py-2">
                        {metaResults.slice(0, 4).map((item, idx) => (
                          <div
                            key={`${item.file.name}-${idx}`}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span
                              className={`min-w-0 flex-1 truncate font-medium ${
                                item.safety.level === 'blocked'
                                  ? 'text-[#B91C1C]'
                                  : 'text-[#1C1917]'
                              }`}
                            >
                              {item.file.name}
                            </span>
                            <span className="font-mono-tabular shrink-0 text-[#78716C]">
                              {formatBytes(item.file.size)}
                            </span>
                          </div>
                        ))}
                        {metaResults.length > 4 && (
                          <p className="text-[10px] text-[#78716C]">
                            +{metaResults.length - 4} more
                          </p>
                        )}
                      </div>

                      {hasBlocked && firstBlockedWarning && (
                        <p className="mt-2 text-[11px] font-medium text-[#991B1B]">
                          {firstBlockedWarning}
                        </p>
                      )}

                      {blockReceive ? (
                        <button
                          type="button"
                          onClick={() => onDismissOffer(offer.sessionCode)}
                          className="mt-2.5 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-[#FECACA] bg-white px-3 text-xs font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
                        >
                          <X className="h-3.5 w-3.5" />
                          {t.dismissBtn}
                        </button>
                      ) : (
                        <div className="mt-2.5 grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => onAcceptOffer(offer)}
                            className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[#15803D] px-3 text-xs font-semibold text-white transition active:bg-[#166534]"
                          >
                            <ArrowDownToLine className="h-3.5 w-3.5" />
                            {t.receiveBtn}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDismissOffer(offer.sessionCode)}
                            className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[#E5E0D8] bg-white px-3 text-xs font-semibold text-[#57534E] transition active:bg-[#EFEBE3]"
                          >
                            <X className="h-3.5 w-3.5" />
                            {t.dismissBtn}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {quarantinedFiles.map((file) => (
                  <QuarantineFileCard
                    key={file.id}
                    file={file}
                    t={t}
                    onSave={onSaveQuarantinedFile}
                    onDelete={onDeleteQuarantinedFile}
                  />
                ))}
              </div>
            )}
          </section>

          {/* Quick Send to Contacts */}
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
                    key={contact.userId}
                    className="flex items-center gap-2 py-2 first:pt-0 last:pb-0"
                  >
                    <button
                      type="button"
                      onClick={() => onSendToContact(contact)}
                      className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 py-1 text-left transition active:bg-[#FAF9F6]"
                    >
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FEF3C7] text-sm font-bold text-[#92400E]">
                        {getInitials(contact.displayName)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-[#1C1917]">
                          {contact.displayName}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-[#78716C]">
                          {formatHandle(contact.userId)}
                        </div>
                      </div>
                      <Send className="h-4 w-4 shrink-0 text-[#B45309]" />
                    </button>

                    <button
                      type="button"
                      aria-label={`${t.removeContactAria} ${contact.displayName}`}
                      onClick={() => onRemoveContact(contact.userId)}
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
