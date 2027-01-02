import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HomeScreen } from './components/HomeScreen';
import { OnboardingScreen } from './components/OnboardingScreen';
import { ReceivePanel } from './components/ReceivePanel';
import { SendPanel } from './components/SendPanel';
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

export function App() {
  const [deepLinkCode, setDeepLinkCode] = useState<string>(() => getDeepLinkCode());
  const [lang, setLang] = useState<LangCode>(() => getSavedLanguage() ?? 'en');
  const [screen, setScreen] = useState<Screen>(() => {
    const code = getDeepLinkCode();
    if (code) return 'receive';
    return getSavedLanguage() ? 'home' : 'onboarding';
  });
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [publicUrl, setPublicUrlState] = useState<string>(() => getPublicWebUrl());
  const [turnUrl, setTurnUrlState] = useState<string>(() => getTurnUrl());

  const t = TRANSLATIONS[lang];

  const handleSelectLang = (next: LangCode) => {
    setLang(next);
    saveLanguage(next);
  };

  const handleOnboardingContinue = (chosen: LangCode) => {
    handleSelectLang(chosen);
    setScreen('home');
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

  const handleGoHome = () => {
    setDeepLinkCode('');
    setSettingsOpen(false);
    setScreen('home');
  };

  if (screen === 'onboarding') {
    return <OnboardingScreen initialLang={lang} onContinue={handleOnboardingContinue} />;
  }

  if (screen === 'send') {
    return <SendPanel t={t} publicUrl={publicUrl} onBack={handleGoHome} />;
  }

  if (screen === 'receive') {
    return (
      <ReceivePanel
        t={t}
        autoConnectCode={deepLinkCode}
        onBack={handleGoHome}
      />
    );
  }

  return (
    <HomeScreen
      t={t}
      lang={lang}
      settingsOpen={settingsOpen}
      publicUrl={publicUrl}
      turnUrl={turnUrl}
      onToggleSettings={() => setSettingsOpen((prev) => !prev)}
      onSelectLang={handleSelectLang}
      onPublicUrlChange={handlePublicUrlChange}
      onTurnUrlChange={handleTurnUrlChange}
      onChooseSend={() => {
        setSettingsOpen(false);
        setScreen('send');
      }}
      onChooseReceive={() => {
        setSettingsOpen(false);
        setDeepLinkCode('');
        setScreen('receive');
      }}
    />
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
