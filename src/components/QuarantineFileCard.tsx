import { useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { CompletedFile } from '../lib/fileWriter';
import type { Strings } from '../lib/i18n';
import { formatBytes } from '../lib/p2pConfig';

interface QuarantineFileCardProps {
  file: CompletedFile;
  t: Strings;
  onSave: (file: CompletedFile) => Promise<void> | void;
  onDelete: (file: CompletedFile) => Promise<void> | void;
}

export function QuarantineFileCard({
  file,
  t,
  onSave,
  onDelete,
}: QuarantineFileCardProps) {
  const [confirmUnsafe, setConfirmUnsafe] = useState(false);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);

  const isDanger = file.safety.level === 'danger';
  const isCaution = file.safety.level === 'caution';

  const handleSave = async () => {
    if (busy) return;
    setBusy('save');
    try {
      await onSave(file);
    } finally {
      setBusy(null);
      setConfirmUnsafe(false);
    }
  };

  const handleDelete = async () => {
    if (busy) return;
    setBusy('delete');
    try {
      await onDelete(file);
    } finally {
      setBusy(null);
      setConfirmUnsafe(false);
    }
  };

  return (
    <div
      className={`rounded-xl border p-3 ${
        file.saved
          ? 'border-[#BBF7D0] bg-[#F0FDF4]/60'
          : isDanger
            ? 'border-[#FECACA] bg-[#FEF2F2]/70'
            : isCaution
              ? 'border-[#FDE68A] bg-[#FFFBEB]/70'
              : 'border-[#E5E0D8] bg-[#FAF9F6]'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-[#1C1917]">{file.name}</p>
          <p className="font-mono-tabular mt-0.5 text-[11px] text-[#78716C]">
            {formatBytes(file.size)}
          </p>
        </div>

        {/* SHA-256 Integrity Badge */}
        {file.intact ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#F0FDF4] px-2 py-0.5 text-[10px] font-semibold text-[#15803D]">
            <ShieldCheck className="h-3 w-3" />
            {t.intactBadge}
          </span>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FEF2F2] px-2 py-0.5 text-[10px] font-semibold text-[#DC2626]">
            <AlertTriangle className="h-3 w-3" />
            {t.hashMismatch}
          </span>
        )}
      </div>

      {/* Safety Badge + Quarantine Status */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {isDanger ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#FEE2E2] px-2 py-0.5 text-[10px] font-semibold text-[#B91C1C]">
            <ShieldAlert className="h-3 w-3" />
            {t.safetyDanger} • {file.safety.label}
          </span>
        ) : isCaution ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-semibold text-[#92400E]">
            <AlertTriangle className="h-3 w-3" />
            {t.safetyCaution} • {file.safety.label}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#F0FDF4] px-2 py-0.5 text-[10px] font-semibold text-[#15803D]">
            <ShieldCheck className="h-3 w-3" />
            {t.safetySafe}
          </span>
        )}

        <span className="text-[10px] font-medium text-[#78716C]">
          {file.saved ? (
            <span className="inline-flex items-center gap-1 font-semibold text-[#15803D]">
              <Check className="h-3 w-3" />
              {t.savedToDevice}
            </span>
          ) : (
            t.inQuarantineNote
          )}
        </span>
      </div>

      {file.safety.warning && (
        <p
          className={`mt-2 rounded-lg px-2.5 py-1.5 text-[11px] font-medium ${
            isDanger
              ? 'bg-[#FEE2E2]/80 text-[#991B1B]'
              : 'bg-[#FEF3C7]/80 text-[#92400E]'
          }`}
        >
          {file.safety.warning}
        </p>
      )}

      {!file.saved && (
        isDanger ? (
          <div className="mt-2.5 space-y-1.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleDelete()}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-[#DC2626] px-3 text-xs font-semibold text-white transition active:bg-[#B91C1C] disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
              {t.deleteNowBtn}
            </button>

            {confirmUnsafe ? (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setConfirmUnsafe(false)}
                  className="min-h-9 rounded-lg border border-[#E5E0D8] bg-white px-2 text-[11px] font-semibold text-[#57534E] active:bg-[#F3EFE8]"
                >
                  {t.cancelBtn}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleSave()}
                  className="min-h-9 rounded-lg border border-[#FECACA] bg-white px-2 text-[11px] font-semibold text-[#DC2626] active:bg-[#FEE2E2]"
                >
                  {t.confirmUnsafeSave}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmUnsafe(true)}
                className="w-full py-1 text-center text-[11px] font-medium text-[#78716C] underline underline-offset-2 active:text-[#DC2626]"
              >
                {t.saveAnywayUnsafe}
              </button>
            )}
          </div>
        ) : (
          <div className="mt-2.5 grid grid-cols-[1fr_auto] gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleSave()}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[#B45309] px-3 text-xs font-semibold text-white transition active:bg-[#92400E] disabled:opacity-50"
            >
              <ArrowDownToLine className="h-4 w-4" />
              {t.saveToDevice}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleDelete()}
              className="flex min-h-11 items-center justify-center gap-1 rounded-lg border border-[#FECACA] bg-white px-3 text-xs font-semibold text-[#DC2626] transition active:bg-[#FEF2F2] disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t.deleteBtn}
            </button>
          </div>
        )
      )}
    </div>
  );
}
