import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ContactsModal, type ContactsModalTab } from './components/ContactsModal';
import { HomeScreen, type QuietInboxOffer } from './components/HomeScreen';
import { OnboardingScreen } from './components/OnboardingScreen';
import { ReceivePanel } from './components/ReceivePanel';
import { SendPanel } from './components/SendPanel';
import {
  getOrCreateProfile,
  getSavedContacts,
  normalizeDocBeamId,
  parseAddContactPayload,
  removeSavedContact,
  saveProfile,
  updateProfileName,
  upsertContact,
  type SavedContact,
  type UserProfile,
} from './lib/contacts';
import { getStrictFileFilter, setStrictFileFilter } from './lib/fileSafety';
import {
  deleteQuarantinedFile,
  saveQuarantinedFileToDevice,
  wipeQuarantineCache,
  type CompletedFile,
} from './lib/fileWriter';
import {
  listenToInbox,
  type InboxHandle,
  type InboxStatus,
  type OfferMessage,
} from './lib/inboxService';
import {
  TRANSLATIONS,
  getSavedLanguage,
  saveLanguage,
  type LangCode,
} from './lib/i18n';
import {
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
  const [strictFilter, setStrictFilterState] = useState<boolean>(() => getStrictFileFilter());
  const [publicUrl, setPublicUrlState] = useState<string>(() => getPublicWebUrl());
  const [turnUrl, setTurnUrlState] = useState<string>(() => getTurnUrl());

  const [inboxStatus, setInboxStatus] = useState<InboxStatus>('connecting');
  const [inboxEpoch, setInboxEpoch] = useState<number>(0);
  const [inboxOffers, setInboxOffers] = useState<QuietInboxOffer[]>([]);
  const [quarantinedFiles, setQuarantinedFiles] = useState<CompletedFile[]>([]);
  const inboxRef = useRef<InboxHandle | null>(null);
  const contactsRef = useRef<SavedContact[]>(contacts);
  contactsRef.current = contacts;

  const t = TRANSLATIONS[lang];

  // Silently wipe leftover quarantine cache entries on fresh app launch
  useEffect(() => {
    void wipeQuarantineCache();
  }, []);

  // Quietly listen on personal inbox room while on Home screen (zero ringing, zero auto-download)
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
      onOffer: (offer, replyDismiss) => {
        if (disposed) return;
        const senderId = normalizeDocBeamId(offer.fromId);
        const match = contactsRef.current.find((c) => normalizeDocBeamId(c.id) === senderId);
        if (!match) return;
        const senderName = match.name || offer.fromName;
        setInboxOffers((prev) => {
          const exists = prev.some((item) => item.offer.sessionCode === offer.sessionCode);
          if (exists) {
            return prev.map((item) =>
              item.offer.sessionCode === offer.sessionCode
                ? { offer, senderName, replyDismiss }
                : item
            );
          }
          return [{ offer, senderName, replyDismiss }, ...prev];
        });
      },
      onOfferCancel: (sessionCode) => {
        if (!disposed) {
          setInboxOffers((prev) => prev.filter((item) => item.offer.sessionCode !== sessionCode));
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

  const handleToggleStrictFilter = () => {
    setStrictFilterState((prev) => {
      const next = !prev;
      setStrictFileFilter(next);
      return next;
    });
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
    const removedNorm = normalizeDocBeamId(id);
    setInboxOffers((prev) =>
      prev.filter((item) => normalizeDocBeamId(item.offer.fromId) !== removedNorm)
    );
  }, []);

  const handleGoHome = () => {
    setDeepLinkCode('');
    setTargetContact(null);
    setSettingsOpen(false);
    setScreen('home');
  };

  const handleAcceptOffer = useCallback((offer: OfferMessage) => {
    const code = offer.sessionCode;
    setInboxOffers((prev) => prev.filter((item) => item.offer.sessionCode !== code));
    setSettingsOpen(false);
    setContactsModalOpen(false);
    setTargetContact(null);
    setDeepLinkCode(code);
    setScreen('receive');
  }, []);

  const handleDismissOffer = useCallback((sessionCode: string) => {
    setInboxOffers((prev) => {
      const target = prev.find((item) => item.offer.sessionCode === sessionCode);
      target?.replyDismiss();
      return prev.filter((item) => item.offer.sessionCode !== sessionCode);
    });
  }, []);

  const handleAddQuarantinedFile = useCallback((file: CompletedFile) => {
    setQuarantinedFiles((prev) => {
      if (prev.some((item) => item.id === file.id)) return prev;
      return [file, ...prev];
    });
  }, []);

  const handleSaveQuarantinedFile = useCallback(async (file: CompletedFile) => {
    await saveQuarantinedFileToDevice(file);
    setQuarantinedFiles((prev) => prev.filter((item) => item.id !== file.id));
  }, []);

  const handleDeleteQuarantinedFile = useCallback(async (file: CompletedFile) => {
    await deleteQuarantinedFile(file);
    setQuarantinedFiles((prev) => prev.filter((item) => item.id !== file.id));
  }, []);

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
        onAddQuarantinedFile={handleAddQuarantinedFile}
        onSaveQuarantinedFile={handleSaveQuarantinedFile}
        onDeleteQuarantinedFile={handleDeleteQuarantinedFile}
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
        inboxOffers={inboxOffers}
        quarantinedFiles={quarantinedFiles}
        strictFilter={strictFilter}
        settingsOpen={settingsOpen}
        publicUrl={publicUrl}
        turnUrl={turnUrl}
        onToggleSettings={() => setSettingsOpen((prev) => !prev)}
        onToggleStrictFilter={handleToggleStrictFilter}
        onSelectLang={handleSelectLang}
        onNameChange={handleNameChange}
        onPublicUrlChange={handlePublicUrlChange}
        onTurnUrlChange={handleTurnUrlChange}
        onAcceptOffer={handleAcceptOffer}
        onDismissOffer={handleDismissOffer}
        onSaveQuarantinedFile={handleSaveQuarantinedFile}
        onDeleteQuarantinedFile={handleDeleteQuarantinedFile}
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
