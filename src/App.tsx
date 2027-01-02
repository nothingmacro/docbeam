import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PhoneIncoming, PhoneOff } from 'lucide-react';
import { ContactsModal, type ContactsModalTab } from './components/ContactsModal';
import { HomeScreen } from './components/HomeScreen';
import { OnboardingScreen } from './components/OnboardingScreen';
import { ReceivePanel } from './components/ReceivePanel';
import { SendPanel } from './components/SendPanel';
import {
  getOrCreateProfile,
  getSavedContacts,
  parseAddContactPayload,
  removeSavedContact,
  saveProfile,
  updateProfileName,
  upsertContact,
  type SavedContact,
  type UserProfile,
} from './lib/contacts';
import {
  listenToInbox,
  type InboxHandle,
  type InboxStatus,
  type RingMessage,
} from './lib/inboxService';
import {
  TRANSLATIONS,
  getSavedLanguage,
  saveLanguage,
  type LangCode,
} from './lib/i18n';
import {
  formatBytes,
  getPublicWebUrl,
  getTurnUrl,
  normalizeRoomCode,
  setPublicWebUrl,
  setTurnUrl,
} from './lib/p2pConfig';
import '../index.css';

type Screen = 'onboarding' | 'home' | 'send' | 'receive';

function getDeepLinkCode(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('code');
    if (!raw) return '';
    const digits = normalizeRoomCode(raw);
    return digits.length === 6 ? digits : '';
  } catch {
    return '';
  }
}

function getDeepLinkAddContact(): { id: string; name: string } | null {
  try {
    if (!window.location.search.includes('add=')) return null;
    return parseAddContactPayload(window.location.search);
  } catch {
    return null;
  }
}

export function App() {
  const [deepLinkCode, setDeepLinkCode] = useState<string>(() => getDeepLinkCode());
  const [lang, setLang] = useState<LangCode>(() => getSavedLanguage() ?? 'en');
  const [profile, setProfile] = useState<UserProfile>(() => getOrCreateProfile());
  const [contacts, setContacts] = useState<SavedContact[]>(() => getSavedContacts());
  const [targetContact, setTargetContact] = useState<SavedContact | null>(null);

  const [contactsModalOpen, setContactsModalOpen] = useState<boolean>(() =>
    Boolean(getDeepLinkAddContact())
  );
  const [contactsModalTab, setContactsModalTab] = useState<ContactsModalTab>(() =>
    getDeepLinkAddContact() ? 'add' : 'myid'
  );
  const [addPrefill, setAddPrefill] = useState<{ id: string; name: string } | null>(() =>
    getDeepLinkAddContact()
  );

  const [screen, setScreen] = useState<Screen>(() => {
    const code = getDeepLinkCode();
    if (code) return 'receive';
    if (getDeepLinkAddContact()) return 'home';
    return getSavedLanguage() ? 'home' : 'onboarding';
  });

  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [publicUrl, setPublicUrlState] = useState<string>(() => getPublicWebUrl());
  const [turnUrl, setTurnUrlState] = useState<string>(() => getTurnUrl());

  const [inboxStatus, setInboxStatus] = useState<InboxStatus>('connecting');
  const [inboxEpoch, setInboxEpoch] = useState<number>(0);
  const [incomingRing, setIncomingRing] = useState<{
    ring: RingMessage;
    replyDecline: () => void;
  } | null>(null);
  const inboxRef = useRef<InboxHandle | null>(null);

  const t = TRANSLATIONS[lang];

  // Silently listen on personal inbox room while on Home screen
  useEffect(() => {
    if (screen !== 'home') {
      inboxRef.current?.leave();
      inboxRef.current = null;
      return;
    }

    let disposed = false;
    void listenToInbox(profile.id, {
      onStatus: (next) => {
        if (!disposed) setInboxStatus(next);
      },
      onRing: (ring, replyDecline) => {
        if (!disposed) {
          setIncomingRing({ ring, replyDecline });
        }
      },
      onRingCancel: (sessionCode) => {
        if (!disposed) {
          setIncomingRing((prev) =>
            prev && prev.ring.sessionCode === sessionCode ? null : prev
          );
        }
      },
    }).then((handle) => {
      if (disposed) {
        handle.leave();
        return;
      }
      inboxRef.current = handle;
    });

    return () => {
      disposed = true;
      inboxRef.current?.leave();
      inboxRef.current = null;
    };
  }, [inboxEpoch, profile.id, screen]);

  // Recover inbox listener on online / visibilitychange
  useEffect(() => {
    if (screen !== 'home') return;
    const verifyInbox = () => {
      if (document.visibilityState === 'hidden') return;
      if (!inboxRef.current || !inboxRef.current.isAlive()) {
        setInboxEpoch((prev) => prev + 1);
      }
    };
    window.addEventListener('online', verifyInbox);
    document.addEventListener('visibilitychange', verifyInbox);
    return () => {
      window.removeEventListener('online', verifyInbox);
      document.removeEventListener('visibilitychange', verifyInbox);
    };
  }, [screen]);

  const handleSelectLang = (next: LangCode) => {
    setLang(next);
    saveLanguage(next);
  };

  const handleOnboardingContinue = (chosen: LangCode, name: string) => {
    handleSelectLang(chosen);
    const updated = saveProfile({ id: profile.id, name });
    setProfile(updated);
    setScreen('home');
  };

  const handleNameChange = (name: string) => {
    setProfile((prev) => ({ ...prev, name }));
    const cleaned = name.trim();
    if (cleaned) {
      updateProfileName(cleaned);
    }
  };

  const handlePublicUrlChange = (val: string) => {
    setPublicUrlState(val);
    if (val.trim().length > 0) {
      setPublicWebUrl(val);
    }
  };

  const handleTurnUrlChange = (val: string) => {
    setTurnUrlState(val);
    setTurnUrl(val);
  };

  const handleSaveContact = useCallback((id: string, name: string) => {
    const next = upsertContact(id, name);
    setContacts(next);
  }, []);

  const handleRemoveContact = useCallback((id: string) => {
    const next = removeSavedContact(id);
    setContacts(next);
  }, []);

  const handleGoHome = () => {
    setDeepLinkCode('');
    setTargetContact(null);
    setSettingsOpen(false);
    setScreen('home');
  };

  const handleAcceptRing = () => {
    if (!incomingRing) return;
    const code = incomingRing.ring.sessionCode;
    setIncomingRing(null);
    setSettingsOpen(false);
    setContactsModalOpen(false);
    setTargetContact(null);
    setDeepLinkCode(code);
    setScreen('receive');
  };

  const handleDeclineRing = () => {
    if (!incomingRing) return;
    incomingRing.replyDecline();
    setIncomingRing(null);
  };

  if (screen === 'onboarding') {
    return (
      <OnboardingScreen
        initialLang={lang}
        initialName={profile.name}
        onContinue={handleOnboardingContinue}
      />
    );
  }

  if (screen === 'send') {
    return (
      <SendPanel
        t={t}
        publicUrl={publicUrl}
        profile={profile}
        contacts={contacts}
        targetContact={targetContact}
        onSaveContact={handleSaveContact}
        onBack={handleGoHome}
      />
    );
  }

  if (screen === 'receive') {
    return (
      <ReceivePanel
        t={t}
        profile={profile}
        contacts={contacts}
        autoConnectCode={deepLinkCode}
        onSaveContact={handleSaveContact}
        onBack={handleGoHome}
      />
    );
  }

  return (
    <>
      <HomeScreen
        t={t}
        lang={lang}
        profile={profile}
        contacts={contacts}
        inboxStatus={inboxStatus}
        settingsOpen={settingsOpen}
        publicUrl={publicUrl}
        turnUrl={turnUrl}
        onToggleSettings={() => setSettingsOpen((prev) => !prev)}
        onSelectLang={handleSelectLang}
        onNameChange={handleNameChange}
        onPublicUrlChange={handlePublicUrlChange}
        onTurnUrlChange={handleTurnUrlChange}
        onOpenMyId={() => {
          setSettingsOpen(false);
          setAddPrefill(null);
          setContactsModalTab('myid');
          setContactsModalOpen(true);
        }}
        onOpenAddContact={() => {
          setSettingsOpen(false);
          setAddPrefill(null);
          setContactsModalTab('add');
          setContactsModalOpen(true);
        }}
        onSendToContact={(contact) => {
          setSettingsOpen(false);
          setTargetContact(contact);
          setScreen('send');
        }}
        onRemoveContact={handleRemoveContact}
        onChooseSend={() => {
          setSettingsOpen(false);
          setTargetContact(null);
          setScreen('send');
        }}
        onChooseReceive={() => {
          setSettingsOpen(false);
          setDeepLinkCode('');
          setScreen('receive');
        }}
      />

      {contactsModalOpen && (
        <ContactsModal
          t={t}
          profile={profile}
          publicUrl={publicUrl}
          initialTab={contactsModalTab}
          prefill={addPrefill}
          onSaveContact={handleSaveContact}
          onClose={() => {
            setContactsModalOpen(false);
            setAddPrefill(null);
            if (window.location.search.includes('add=')) {
              window.history.replaceState({}, '', window.location.pathname);
            }
          }}
        />
      )}

      {incomingRing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/50 p-4"
          role="alertdialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-3xl border border-[#E5E0D8] bg-white p-6 text-center shadow-2xl">
            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
              <PhoneIncoming className="h-7 w-7 animate-pulse" />
            </div>
            <h2 className="text-lg font-bold text-[#1C1917]">
              {incomingRing.ring.fromName}
            </h2>
            <p className="mt-1 text-sm text-[#57534E]">
              {t.wantsToSend}{' '}
              <span className="font-semibold text-[#1C1917]">
                {incomingRing.ring.fileCount}{' '}
                {incomingRing.ring.fileCount === 1 ? t.fileSingular : t.filePlural}
              </span>{' '}
              ({formatBytes(incomingRing.ring.totalSize)})
            </p>

            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={handleDeclineRing}
                className="flex min-h-12 items-center justify-center gap-1.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
              >
                <PhoneOff className="h-4 w-4" />
                {t.declineBtn}
              </button>
              <button
                type="button"
                onClick={handleAcceptRing}
                className="flex min-h-12 items-center justify-center gap-1.5 rounded-xl bg-[#15803D] px-4 text-sm font-semibold text-white shadow-sm transition active:bg-[#166534]"
              >
                <PhoneIncoming className="h-4 w-4" />
                {t.acceptBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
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
