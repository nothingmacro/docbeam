import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Loader2, Zap } from 'lucide-react';
import {
  ContactsModal,
  type ContactsModalTab,
  type SaveContactInput,
} from './components/ContactsModal';
import { HomeScreen, type QuietInboxOffer } from './components/HomeScreen';
import { OnboardingScreen } from './components/OnboardingScreen';
import { ReceivePanel } from './components/ReceivePanel';
import { SendPanel } from './components/SendPanel';
import {
  getSavedContacts,
  getSavedProfile,
  parseAddContactPayload,
  removeSavedContact,
  saveProfile,
  syncSavedContactsWithRegistry,
  tryNormalizeHandle,
  updateProfileDisplayName,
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
  computeMatchCode,
  deleteMyUserId,
  downloadRecoveryKeyFile,
  isRegistryConfigured,
  tryAutoRestoreProfile,
} from './lib/identity';
import {
  notifyIncomingOffer,
  registerNotificationTapHandler,
  requestNotificationPermission,
} from './lib/notifications';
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

function getDeepLinkAddContact(): { userId: string; name: string } | null {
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
  const [profile, setProfile] = useState<UserProfile | null>(() => getSavedProfile());
  const [bootChecking, setBootChecking] = useState<boolean>(
    () => !getSavedProfile() && Capacitor.isNativePlatform() && isRegistryConfigured()
  );
  const [contacts, setContacts] = useState<SavedContact[]>(() => getSavedContacts());
  const [targetContact, setTargetContact] = useState<SavedContact | null>(null);

  const [contactsModalOpen, setContactsModalOpen] = useState<boolean>(() =>
    Boolean(getSavedProfile() && getDeepLinkAddContact())
  );
  const [contactsModalTab, setContactsModalTab] = useState<ContactsModalTab>(() =>
    getDeepLinkAddContact() ? 'add' : 'myid'
  );
  const [contactsScannerOpen, setContactsScannerOpen] = useState<boolean>(false);
  const [receiveScannerOpen, setReceiveScannerOpen] = useState<boolean>(false);
  const [addPrefill, setAddPrefill] = useState<{ userId: string; name: string } | null>(() =>
    getDeepLinkAddContact()
  );

  const [screen, setScreen] = useState<Screen>(() => {
    const savedProfile = getSavedProfile();
    if (!savedProfile) return 'onboarding';
    if (getDeepLinkCode()) return 'receive';
    return 'home';
  });

  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [strictFilter, setStrictFilterState] = useState<boolean>(() => getStrictFileFilter());
  const [publicUrl, setPublicUrlState] = useState<string>(() => getPublicWebUrl());
  const [turnUrl, setTurnUrlState] = useState<string>(() => getTurnUrl());
  const [exitToastVisible, setExitToastVisible] = useState<boolean>(false);

  const [inboxStatus, setInboxStatus] = useState<InboxStatus>('connecting');
  const [inboxEpoch, setInboxEpoch] = useState<number>(0);
  const [inboxOffers, setInboxOffers] = useState<QuietInboxOffer[]>([]);
  const [quarantinedFiles, setQuarantinedFiles] = useState<CompletedFile[]>([]);

  const inboxRef = useRef<InboxHandle | null>(null);
  const receiveScannerCloseRef = useRef<(() => void) | null>(null);
  const contactsRef = useRef<SavedContact[]>(contacts);
  const lastBackPressRef = useRef<number>(0);
  const exitToastTimerRef = useRef<number>(0);
  const navStateRef = useRef({
    screen,
    settingsOpen,
    contactsModalOpen,
    contactsScannerOpen,
    receiveScannerOpen,
  });

  contactsRef.current = contacts;
  navStateRef.current = {
    screen,
    settingsOpen,
    contactsModalOpen,
    contactsScannerOpen,
    receiveScannerOpen,
  };

  const t = TRANSLATIONS[lang];

  const pushNavHistory = useCallback(() => {
    try {
      window.history.pushState({ docbeam: true }, '');
    } catch {
      // Ignore history API restrictions
    }
  }, []);

  // Silently wipe leftover quarantine cache entries on fresh app launch
  useEffect(() => {
    void wipeQuarantineCache();
  }, []);

  // Silent ANDROID_ID auto-restore on native APK reinstall before showing Onboarding
  useEffect(() => {
    if (!bootChecking) return;
    let disposed = false;
    void tryAutoRestoreProfile()
      .then((restored) => {
        if (disposed || !restored) return;
        const saved = saveProfile(restored);
        setProfile(saved);
        void requestNotificationPermission();
        const pendingAdd = getDeepLinkAddContact();
        if (pendingAdd) {
          setAddPrefill(pendingAdd);
          setContactsModalTab('add');
          setContactsModalOpen(true);
        }
        setScreen(getDeepLinkCode() ? 'receive' : 'home');
      })
      .finally(() => {
        if (!disposed) {
          setBootChecking(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [bootChecking]);

  // Automatically remove dead/replaced contacts and refresh same-owner public keys
  useEffect(() => {
    if (!profile || !isRegistryConfigured()) return;
    let disposed = false;
    void syncSavedContactsWithRegistry().then((updated) => {
      if (!disposed && updated) {
        setContacts(updated);
      }
    });
    return () => {
      disposed = true;
    };
  }, [profile?.userId]);

  // Global persistent Quiet Inbox listener: mounted ONCE whenever profile exists
  useEffect(() => {
    if (!profile) {
      inboxRef.current?.leave();
      inboxRef.current = null;
      return;
    }

    let disposed = false;
    void listenToInbox(profile, {
      onStatus: (next) => {
        if (!disposed) setInboxStatus(next);
      },
      onOffer: (offer, contact, replyDismiss) => {
        if (disposed) return;
        const senderHandle = tryNormalizeHandle(offer.fromUserId);
        if (!senderHandle) return;
        const senderName = contact.displayName || offer.fromName || senderHandle;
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

        const matchCode = computeMatchCode(senderHandle, profile.userId, offer.sessionCode);
        void notifyIncomingOffer({
          fromUserId: senderHandle,
          fileCount: offer.fileCount,
          totalSizeLabel: formatBytes(offer.totalSize),
          matchCode,
          sessionCode: offer.sessionCode,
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
  }, [inboxEpoch, profile]);

  // Recover inbox listener on online / visibilitychange
  useEffect(() => {
    if (!profile) return;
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
  }, [profile]);

  const handleGoHome = useCallback(() => {
    setDeepLinkCode('');
    setTargetContact(null);
    setSettingsOpen(false);
    setReceiveScannerOpen(false);
    setContactsScannerOpen(false);
    setContactsModalOpen(false);
    setScreen('home');
  }, []);

  // Tapping a local/web notification jumps straight to Home Quiet Inbox
  useEffect(() => {
    return registerNotificationTapHandler(() => {
      if (!profile) return;
      handleGoHome();
    });
  }, [handleGoHome, profile]);

  const closeContactsModal = useCallback(() => {
    setContactsScannerOpen(false);
    setContactsModalOpen(false);
    setAddPrefill(null);
    if (window.location.search.includes('add=')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  // Single unified Back handler for both Capacitor Android hardware Back and browser popstate
  const handleGoBack = useCallback(() => {
    const state = navStateRef.current;

    if (state.settingsOpen) {
      setSettingsOpen(false);
      return;
    }

    if (state.contactsModalOpen) {
      if (state.contactsScannerOpen) {
        setContactsScannerOpen(false);
      } else {
        closeContactsModal();
      }
      return;
    }

    if (state.receiveScannerOpen) {
      receiveScannerCloseRef.current?.();
      setReceiveScannerOpen(false);
      return;
    }

    if (state.screen === 'send' || state.screen === 'receive') {
      handleGoHome();
      return;
    }

    if (state.screen === 'home' && Capacitor.isNativePlatform()) {
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        void CapApp.exitApp();
      } else {
        lastBackPressRef.current = now;
        setExitToastVisible(true);
        if (exitToastTimerRef.current) {
          window.clearTimeout(exitToastTimerRef.current);
        }
        exitToastTimerRef.current = window.setTimeout(() => {
          setExitToastVisible(false);
        }, 2000);
      }
    }
  }, [closeContactsModal, handleGoHome]);

  // Wire handleGoBack to Capacitor Android backButton and browser popstate
  useEffect(() => {
    const onPopState = () => {
      handleGoBack();
    };
    window.addEventListener('popstate', onPopState);

    let disposed = false;
    let removeBackListener: (() => void) | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener('backButton', () => {
        handleGoBack();
      }).then((listener) => {
        if (disposed) {
          void listener.remove();
        } else {
          removeBackListener = () => {
            void listener.remove();
          };
        }
      });
    }

    return () => {
      disposed = true;
      window.removeEventListener('popstate', onPopState);
      removeBackListener?.();
      if (exitToastTimerRef.current) {
        window.clearTimeout(exitToastTimerRef.current);
      }
    };
  }, [handleGoBack]);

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

  const handleOnboardingContinue = (chosen: LangCode, claimedProfile: UserProfile) => {
    handleSelectLang(chosen);
    const saved = saveProfile(claimedProfile);
    setProfile(saved);
    void requestNotificationPermission();
    const pendingAdd = getDeepLinkAddContact();
    if (pendingAdd) {
      setAddPrefill(pendingAdd);
      setContactsModalTab('add');
      setContactsModalOpen(true);
    }
    setScreen(deepLinkCode ? 'receive' : 'home');
  };

  const handleNameChange = (name: string) => {
    setProfile((prev) => (prev ? { ...prev, displayName: name } : prev));
    const cleaned = name.trim();
    if (cleaned) {
      updateProfileDisplayName(cleaned);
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

  const handleSaveContact = useCallback((contact: SaveContactInput) => {
    const next = upsertContact(contact);
    setContacts(next);
  }, []);

  const handleRemoveContact = useCallback((userId: string) => {
    const next = removeSavedContact(userId);
    setContacts(next);
    const removedNorm = tryNormalizeHandle(userId);
    if (removedNorm) {
      setInboxOffers((prev) =>
        prev.filter((item) => tryNormalizeHandle(item.offer.fromUserId) !== removedNorm)
      );
    }
  }, []);

  const handleAcceptOffer = useCallback(
    (offer: OfferMessage) => {
      const code = offer.sessionCode;
      setInboxOffers((prev) => prev.filter((item) => item.offer.sessionCode !== code));
      setSettingsOpen(false);
      setContactsModalOpen(false);
      setTargetContact(null);
      setDeepLinkCode(code);
      pushNavHistory();
      setScreen('receive');
    },
    [pushNavHistory]
  );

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

  const toast = exitToastVisible ? (
    <div className="pointer-events-none fixed inset-x-0 bottom-8 z-50 flex justify-center px-4">
      <div className="rounded-full bg-[#1C1917] px-4 py-2 text-xs font-semibold text-white shadow-lg">
        {t.pressBackAgainExit}
      </div>
    </div>
  ) : null;

  const handleBackupKeyFile = useCallback(async () => {
    await downloadRecoveryKeyFile();
  }, []);

  const handleDeleteUserId = useCallback(async () => {
    if (!profile) return;
    await deleteMyUserId(profile.userId);
    inboxRef.current?.leave();
    inboxRef.current = null;
    setInboxOffers([]);
    setQuarantinedFiles([]);
    setTargetContact(null);
    setSettingsOpen(false);
    setContactsModalOpen(false);
    setContactsScannerOpen(false);
    setReceiveScannerOpen(false);
    setProfile(null);
    setScreen('onboarding');
  }, [profile]);

  if (bootChecking) {
    return (
      <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
        <div className="pt-safe pb-safe mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center px-4 text-center">
          <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#B45309] text-white shadow-sm">
            <Zap className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-[#1C1917]">DocBeam</h1>
          <Loader2 className="mt-4 h-5 w-5 animate-spin text-[#B45309]" />
        </div>
      </div>
    );
  }

  if (screen === 'onboarding' || !profile) {
    return (
      <OnboardingScreen
        initialLang={lang}
        initialName={profile?.displayName ?? ''}
        onContinue={handleOnboardingContinue}
      />
    );
  }

  if (screen === 'send') {
    return (
      <>
        <SendPanel
          t={t}
          publicUrl={publicUrl}
          profile={profile}
          contacts={contacts}
          targetContact={targetContact}
          onSaveContact={handleSaveContact}
          onBack={handleGoHome}
        />
        {toast}
      </>
    );
  }

  if (screen === 'receive') {
    return (
      <>
        <ReceivePanel
          t={t}
          profile={profile}
          contacts={contacts}
          autoConnectCode={deepLinkCode}
          onSaveContact={handleSaveContact}
          onScannerOpenChange={setReceiveScannerOpen}
          scannerCloseRef={receiveScannerCloseRef}
          onAddQuarantinedFile={handleAddQuarantinedFile}
          onSaveQuarantinedFile={handleSaveQuarantinedFile}
          onDeleteQuarantinedFile={handleDeleteQuarantinedFile}
          onBack={handleGoHome}
        />
        {toast}
      </>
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
        onToggleSettings={() =>
          setSettingsOpen((prev) => {
            const next = !prev;
            if (next) pushNavHistory();
            return next;
          })
        }
        onToggleStrictFilter={handleToggleStrictFilter}
        onSelectLang={handleSelectLang}
        onNameChange={handleNameChange}
        onPublicUrlChange={handlePublicUrlChange}
        onTurnUrlChange={handleTurnUrlChange}
        onBackupKeyFile={handleBackupKeyFile}
        onDeleteUserId={handleDeleteUserId}
        onAcceptOffer={handleAcceptOffer}
        onDismissOffer={handleDismissOffer}
        onSaveQuarantinedFile={handleSaveQuarantinedFile}
        onDeleteQuarantinedFile={handleDeleteQuarantinedFile}
        onOpenMyId={() => {
          setSettingsOpen(false);
          setAddPrefill(null);
          setContactsModalTab('myid');
          setContactsScannerOpen(false);
          setContactsModalOpen(true);
          pushNavHistory();
        }}
        onOpenAddContact={() => {
          setSettingsOpen(false);
          setAddPrefill(null);
          setContactsModalTab('add');
          setContactsScannerOpen(false);
          setContactsModalOpen(true);
          pushNavHistory();
        }}
        onSendToContact={(contact) => {
          setSettingsOpen(false);
          setTargetContact(contact);
          pushNavHistory();
          setScreen('send');
        }}
        onRemoveContact={handleRemoveContact}
        onChooseSend={() => {
          setSettingsOpen(false);
          setTargetContact(null);
          pushNavHistory();
          setScreen('send');
        }}
        onChooseReceive={() => {
          setSettingsOpen(false);
          setDeepLinkCode('');
          pushNavHistory();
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
          scannerOpen={contactsScannerOpen}
          onScannerOpenChange={(open) => {
            if (open) pushNavHistory();
            setContactsScannerOpen(open);
          }}
          onSaveContact={handleSaveContact}
          onClose={closeContactsModal}
        />
      )}

      {toast}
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
