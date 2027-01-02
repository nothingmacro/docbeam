export const STRICT_FILTER_STORAGE_KEY = 'docbeam_strict_filter';

export type MetaSafetyLevel = 'safe' | 'caution' | 'blocked';
export type BytesSafetyLevel = 'safe' | 'caution' | 'danger';

export interface FileMetaSafetyResult {
  level: MetaSafetyLevel;
  label: string;
  warning?: string;
  ext: string;
}

export interface FileBytesSafetyResult {
  level: BytesSafetyLevel;
  label: string;
  warning?: string;
}

const DANGEROUS_EXTENSIONS = new Set([
  '.apk',
  '.exe',
  '.msi',
  '.bat',
  '.cmd',
  '.sh',
  '.vbs',
  '.ps1',
  '.js',
  '.mjs',
  '.jar',
  '.scr',
  '.com',
  '.pif',
  '.hta',
  '.html',
  '.htm',
  '.svg',
]);

const CAUTION_EXTENSIONS = new Set([
  '.docm',
  '.xlsm',
  '.pptm',
  '.zip',
  '.rar',
  '.7z',
]);

const SAFE_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.xlsx',
  '.pptx',
  '.txt',
  '.csv',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.mp3',
  '.mp4',
]);

// Extensions commonly used as decoys in double-extension spoofing (e.g. notes.pdf.exe)
const DECOY_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.csv',
  '.rtf',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.mp3',
  '.mp4',
  '.mov',
  '.zip',
  '.rar',
  '.7z',
]);

const BIDI_OVERRIDE_RE = /[\u202A-\u202E\u2066-\u2069]/;

function extractExtensions(rawName: string): { lastExt: string; prevExt: string } {
  const cleaned = rawName.trim().replace(/\.+$/, '');
  const baseName = cleaned.split(/[/\\]/).pop() ?? cleaned;
  const lastDot = baseName.lastIndexOf('.');
  if (lastDot <= 0) {
    return { lastExt: '', prevExt: '' };
  }
  const lastExt = baseName.slice(lastDot).toLowerCase();
  const beforeLast = baseName.slice(0, lastDot);
  const prevDot = beforeLast.lastIndexOf('.');
  const prevExt = prevDot > 0 ? beforeLast.slice(prevDot).toLowerCase() : '';
  return { lastExt, prevExt };
}

function startsWithBytes(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

export function getStrictFileFilter(): boolean {
  try {
    const raw = window.localStorage.getItem(STRICT_FILTER_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== 'false' && raw !== '0';
  } catch {
    return true;
  }
}

export function setStrictFileFilter(enabled: boolean): void {
  try {
    window.localStorage.setItem(STRICT_FILTER_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage access errors
  }
}

export function inspectFileMeta(name: string): FileMetaSafetyResult {
  const raw = name ?? '';
  const { lastExt, prevExt } = extractExtensions(raw);

  // Detect Unicode bidi override spoofing (e.g. RLO disguising .exe as .pdf)
  if (BIDI_OVERRIDE_RE.test(raw)) {
    return {
      level: 'blocked',
      label: 'Blocked unsafe file type',
      warning: 'Suspicious hidden direction characters detected in filename',
      ext: lastExt,
    };
  }

  const isDoubleExtSpoof =
    Boolean(prevExt) &&
    DECOY_EXTENSIONS.has(prevExt) &&
    lastExt !== prevExt &&
    (DANGEROUS_EXTENSIONS.has(lastExt) ||
      (!SAFE_EXTENSIONS.has(lastExt) && !CAUTION_EXTENSIONS.has(lastExt)));

  if (isDoubleExtSpoof) {
    return {
      level: 'blocked',
      label: 'Blocked unsafe file type',
      warning: `Spoofed double extension (${prevExt}${lastExt})`,
      ext: lastExt,
    };
  }

  if (DANGEROUS_EXTENSIONS.has(lastExt)) {
    return {
      level: 'blocked',
      label: 'Blocked unsafe file type',
      warning: `Executable or active file type (${lastExt})`,
      ext: lastExt,
    };
  }

  if (CAUTION_EXTENSIONS.has(lastExt)) {
    const isMacro = lastExt === '.docm' || lastExt === '.xlsm' || lastExt === '.pptm';
    return {
      level: 'caution',
      label: isMacro ? 'Macro Office doc' : 'Archive',
      warning: isMacro
        ? 'Contains macros — open only if you trust the sender'
        : 'Archive file — inspect contents before opening',
      ext: lastExt,
    };
  }

  if (SAFE_EXTENSIONS.has(lastExt)) {
    return {
      level: 'safe',
      label: 'Safe file type',
      ext: lastExt,
    };
  }

  return {
    level: 'caution',
    label: lastExt ? `Uncommon (${lastExt})` : 'Unknown file type',
    warning: 'Unrecognized file extension — verify before saving',
    ext: lastExt,
  };
}

export function inspectFileBytes(name: string, first16Bytes: Uint8Array): FileBytesSafetyResult {
  const bytes = first16Bytes instanceof Uint8Array ? first16Bytes : new Uint8Array(0);
  const meta = inspectFileMeta(name);
  const { lastExt } = extractExtensions(name ?? '');

  // Check for disguised executable signatures regardless of extension
  const isMz = startsWithBytes(bytes, [0x4d, 0x5a]); // Windows PE / DOS MZ
  const isElf = startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46]); // Linux / Android ELF
  const isShebang = startsWithBytes(bytes, [0x23, 0x21]); // Shell / script #!

  if (isMz || isElf || isShebang) {
    return {
      level: 'danger',
      label: 'Disguised executable',
      warning: 'Disguised executable detected — do not save',
    };
  }

  // Verify magic bytes for common document and image formats
  if (lastExt === '.pdf') {
    if (!startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46])) {
      return {
        level: 'danger',
        label: 'Extension mismatch',
        warning: 'File content does not match its extension',
      };
    }
  } else if (
    lastExt === '.docx' ||
    lastExt === '.xlsx' ||
    lastExt === '.pptx' ||
    lastExt === '.docm' ||
    lastExt === '.xlsm' ||
    lastExt === '.pptm' ||
    lastExt === '.zip'
  ) {
    if (!startsWithBytes(bytes, [0x50, 0x4b])) {
      return {
        level: 'danger',
        label: 'Extension mismatch',
        warning: 'File content does not match its extension',
      };
    }
  } else if (lastExt === '.png') {
    if (!startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47])) {
      return {
        level: 'danger',
        label: 'Extension mismatch',
        warning: 'File content does not match its extension',
      };
    }
  } else if (lastExt === '.jpg' || lastExt === '.jpeg') {
    if (!startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
      return {
        level: 'danger',
        label: 'Extension mismatch',
        warning: 'File content does not match its extension',
      };
    }
  }

  if (meta.level === 'blocked') {
    return {
      level: 'danger',
      label: 'Unsafe file type',
      warning: meta.warning ?? 'Blocked unsafe file type',
    };
  }

  if (meta.level === 'caution') {
    return {
      level: 'caution',
      label: meta.label,
      warning: meta.warning,
    };
  }

  return {
    level: 'safe',
    label: 'Verified safe',
  };
}
