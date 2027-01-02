export type LangCode = 'en' | 'hi' | 'mr' | 'bn' | 'ta' | 'te';

export const LANG_STORAGE_KEY = 'docbeam_lang';

export interface LanguageOption {
  code: LangCode;
  nativeLabel: string;
  englishLabel: string;
}

export const LANGUAGES: LanguageOption[] = [
  { code: 'en', nativeLabel: 'English', englishLabel: 'English' },
  { code: 'hi', nativeLabel: 'हिन्दी', englishLabel: 'Hindi' },
  { code: 'mr', nativeLabel: 'मराठी', englishLabel: 'Marathi' },
  { code: 'bn', nativeLabel: 'বাংলা', englishLabel: 'Bengali' },
  { code: 'ta', nativeLabel: 'தமிழ்', englishLabel: 'Tamil' },
  { code: 'te', nativeLabel: 'తెలుగు', englishLabel: 'Telugu' },
];

export interface Strings {
  // Common / Onboarding
  appSubtitle: string;
  chooseLanguage: string;
  continueBtn: string;
  back: string;
  settings: string;
  languageLabel: string;
  receiverWebUrl: string;
  receiverWebUrlHint: string;
  or: string;
  // Home
  homePrompt: string;
  sendFilesTitle: string;
  sendFilesDesc: string;
  receiveFilesTitle: string;
  receiveFilesDesc: string;
  homeFooter: string;
  // Status pills
  statusWaitingReceiver: string;
  statusReady: string;
  statusConnecting: string;
  statusConnected: string;
  statusSending: string;
  statusReceiving: string;
  statusPaused: string;
  statusComplete: string;
  statusCancelled: string;
  statusOffline: string;
  // Send screen
  sendTitle: string;
  sixDigitCode: string;
  newCodeAria: string;
  copyCode: string;
  copied: string;
  shareLink: string;
  linkCopied: string;
  stepChooseDocs: string;
  pickFilesTitle: string;
  pickFilesHint: string;
  selectDocumentsBtn: string;
  stepSharePairing: string;
  addFiles: string;
  fileSingular: string;
  filePlural: string;
  intactNote: string;
  receiverConnectedBanner: string;
  sendFilesBtn: string;
  sendNowBtn: string;
  sendAgainBtn: string;
  sentSummary: string;
  packedLabel: string;
  connectingReceiver: string;
  waitingResume: string;
  currentFile: string;
  overallQueue: string;
  speedLabel: string;
  blocksLabel: string;
  etaLabel: string;
  autoLosslessBadge: string;
  pause: string;
  resume: string;
  cancelSending: string;
  transferCancelled: string;
  cancelledByReceiver: string;
  cancelledBySender: string;
  connInterruptedWait: string;
  connFailed: string;
  signalingError: string;
  confirmCancelBack: string;
  // Receive screen
  receiveTitle: string;
  scanQrCode: string;
  enterCodeLabel: string;
  invalidCode: string;
  connect: string;
  disconnect: string;
  waitingForFiles: string;
  connectedWaitingTitle: string;
  connectedWaitingDesc: string;
  pausedBySender: string;
  droppedVerifiedSaved: string;
  interruptedResume: string;
  roomNotFound: string;
  reconnectResume: string;
  cancelReceiving: string;
  receivedHeading: string;
  saveAll: string;
  intactBadge: string;
  hashMismatch: string;
  openSave: string;
  receiveMore: string;
  writeError: string;
  couldNotOpen: string;
  // QR scanner
  pointCamera: string;
  closeScanner: string;
  startingCamera: string;
  cameraDenied: string;
  // Networking & reliability additions
  turnRelayUrl: string;
  turnRelayUrlHint: string;
  routeWifi: string;
  routeDirect: string;
  routeRelay: string;
  takingLongerHint: string;
  retryBtn: string;
  autoPauseSlow: string;
  autoPausedSlowNotice: string;
  sendMoreFiles: string;
}

const en: Strings = {
  appSubtitle: 'Choose your language to get started',
  chooseLanguage: 'Language',
  continueBtn: 'Continue',
  back: 'Back',
  settings: 'Settings',
  languageLabel: 'Language',
  receiverWebUrl: 'Receiver Web URL',
  receiverWebUrlHint: 'Used for QR codes and share links inside the Android APK.',
  or: 'or',
  homePrompt: 'What would you like to do?',
  sendFilesTitle: 'Send Files',
  sendFilesDesc: 'Share documents & files via QR or 6-digit code',
  receiveFilesTitle: 'Receive Files',
  receiveFilesDesc: "Scan sender's QR or enter 6-digit code",
  homeFooter: 'Direct P2P • 100% Intact • SHA-256 Verified',
  statusWaitingReceiver: 'Waiting for receiver',
  statusReady: 'Ready',
  statusConnecting: 'Connecting',
  statusConnected: 'Connected',
  statusSending: 'Sending',
  statusReceiving: 'Receiving',
  statusPaused: 'Paused',
  statusComplete: 'Complete',
  statusCancelled: 'Cancelled',
  statusOffline: 'Offline',
  sendTitle: 'Send',
  sixDigitCode: '6-Digit Code',
  newCodeAria: 'Generate new 6-digit code',
  copyCode: 'Copy Code',
  copied: 'Copied',
  shareLink: 'Share Link',
  linkCopied: 'Link Copied',
  stepChooseDocs: '1. Choose your documents or files',
  pickFilesTitle: 'Tap here to choose PDF, DOCX, or any files to send',
  pickFilesHint: 'PDF, DOCX, photos, videos & more',
  selectDocumentsBtn: 'Select Documents',
  stepSharePairing: '2. Ask receiver to scan QR or enter code',
  addFiles: '+ Add files',
  fileSingular: 'file',
  filePlural: 'files',
  intactNote: '100% intact • Direct P2P • SHA-256 verified',
  receiverConnectedBanner: 'Receiver Connected — select files to send',
  sendFilesBtn: 'Send Files',
  sendNowBtn: 'Send Now',
  sendAgainBtn: 'Send Again',
  sentSummary: 'Sent',
  packedLabel: 'packed',
  connectingReceiver: 'Connecting to receiver…',
  waitingResume: 'Waiting to resume…',
  currentFile: 'Current file',
  overallQueue: 'Overall queue',
  speedLabel: 'Speed',
  blocksLabel: 'Blocks',
  etaLabel: 'ETA',
  autoLosslessBadge: 'Auto-lossless',
  pause: 'Pause',
  resume: 'Resume',
  cancelSending: 'Cancel Sending',
  transferCancelled: 'Transfer cancelled',
  cancelledByReceiver: 'Cancelled by receiver',
  cancelledBySender: 'Cancelled by sender',
  connInterruptedWait: 'Connection interrupted — waiting for receiver to resume.',
  connFailed: 'Direct connection failed.',
  signalingError: 'Signaling error. Try again.',
  confirmCancelBack: 'A transfer is active. Cancel transfer and go back?',
  receiveTitle: 'Receive',
  scanQrCode: 'Scan QR Code',
  enterCodeLabel: 'Enter 6-Digit Code',
  invalidCode: 'Enter a valid 6-digit code (e.g. 482 917).',
  connect: 'Connect',
  disconnect: 'Disconnect',
  waitingForFiles: 'Connected — waiting for files…',
  connectedWaitingTitle: 'Connected to sender — waiting for files...',
  connectedWaitingDesc: 'Keep this screen open. Transfer starts automatically.',
  pausedBySender: 'Paused by sender.',
  droppedVerifiedSaved: 'Connection dropped — verified blocks saved. Ready to resume.',
  interruptedResume: 'Connection interrupted — tap Reconnect & Resume.',
  roomNotFound: 'Room not found — confirm the sender screen is open.',
  reconnectResume: 'Reconnect & Resume',
  cancelReceiving: 'Cancel Receiving',
  receivedHeading: 'Received',
  saveAll: 'Save All',
  intactBadge: '100% Intact',
  hashMismatch: 'Hash Mismatch',
  openSave: 'Open / Save',
  receiveMore: 'Receive More',
  writeError: 'Write error while receiving file.',
  couldNotOpen: 'Could not open file.',
  pointCamera: 'Point camera at QR code',
  closeScanner: 'Close Scanner',
  startingCamera: 'Starting camera…',
  cameraDenied: 'Camera access denied — enter the room code manually.',
  turnRelayUrl: 'TURN Relay URL (Optional)',
  turnRelayUrlHint: 'Optional JSON endpoint returning iceServers for strict mobile networks.',
  routeWifi: 'Local Wi-Fi',
  routeDirect: 'Direct P2P',
  routeRelay: 'Relay',
  takingLongerHint: "Taking longer than usual — make sure sender's screen is open",
  retryBtn: 'Retry',
  autoPauseSlow: 'Auto-pause if slow',
  autoPausedSlowNotice: 'Auto-paused — speed stayed under 250 KB/s.',
  sendMoreFiles: 'Send More Files',
};

const hi: Strings = {
  appSubtitle: 'शुरू करने के लिए अपनी भाषा चुनें',
  chooseLanguage: 'भाषा',
  continueBtn: 'आगे बढ़ें',
  back: 'वापस',
  settings: 'सेटिंग्स',
  languageLabel: 'भाषा',
  receiverWebUrl: 'रिसीवर वेब URL',
  receiverWebUrlHint: 'Android APK में QR कोड और शेयर लिंक के लिए उपयोग होता है।',
  or: 'या',
  homePrompt: 'आप क्या करना चाहते हैं?',
  sendFilesTitle: 'फ़ाइलें भेजें',
  sendFilesDesc: 'QR या 6-अंकीय कोड से दस्तावेज़ व फ़ाइलें शेयर करें',
  receiveFilesTitle: 'फ़ाइलें प्राप्त करें',
  receiveFilesDesc: 'भेजने वाले का QR स्कैन करें या 6-अंकीय कोड दर्ज करें',
  homeFooter: 'डायरेक्ट P2P • 100% सुरक्षित • SHA-256 सत्यापित',
  statusWaitingReceiver: 'रिसीवर की प्रतीक्षा',
  statusReady: 'तैयार',
  statusConnecting: 'कनेक्ट हो रहा है',
  statusConnected: 'कनेक्टेड',
  statusSending: 'भेजा जा रहा है',
  statusReceiving: 'प्राप्त हो रहा है',
  statusPaused: 'रुका हुआ',
  statusComplete: 'पूर्ण',
  statusCancelled: 'रद्द',
  statusOffline: 'ऑफ़लाइन',
  sendTitle: 'भेजें',
  sixDigitCode: '6-अंकीय कोड',
  newCodeAria: 'नया 6-अंकीय कोड बनाएं',
  copyCode: 'कोड कॉपी करें',
  copied: 'कॉपी हो गया',
  shareLink: 'लिंक शेयर करें',
  linkCopied: 'लिंक कॉपी हुआ',
  stepChooseDocs: '1. अपने दस्तावेज़ या फ़ाइलें चुनें',
  pickFilesTitle: 'PDF, DOCX या कोई भी फ़ाइल चुनने के लिए यहाँ टैप करें',
  pickFilesHint: 'PDF, DOCX, फ़ोटो, वीडियो और अन्य',
  selectDocumentsBtn: 'दस्तावेज़ चुनें',
  stepSharePairing: '2. रिसीवर से QR स्कैन करने या कोड दर्ज करने को कहें',
  addFiles: '+ और जोड़ें',
  fileSingular: 'फ़ाइल',
  filePlural: 'फ़ाइलें',
  intactNote: '100% सुरक्षित • डायरेक्ट P2P • SHA-256 सत्यापित',
  receiverConnectedBanner: 'रिसीवर कनेक्ट हो गया — भेजने के लिए फ़ाइलें चुनें',
  sendFilesBtn: 'फ़ाइलें भेजें',
  sendNowBtn: 'अभी भेजें',
  sendAgainBtn: 'फिर भेजें',
  sentSummary: 'भेजी गईं',
  packedLabel: 'पैक',
  connectingReceiver: 'रिसीवर से कनेक्ट हो रहा है…',
  waitingResume: 'फिर शुरू करने की प्रतीक्षा…',
  currentFile: 'मौजूदा फ़ाइल',
  overallQueue: 'कुल प्रगति',
  speedLabel: 'गति',
  blocksLabel: 'ब्लॉक',
  etaLabel: 'शेष समय',
  autoLosslessBadge: 'ऑटो-लॉसलेस',
  pause: 'रोकें',
  resume: 'जारी रखें',
  cancelSending: 'भेजना रद्द करें',
  transferCancelled: 'ट्रांसफ़र रद्द हुआ',
  cancelledByReceiver: 'रिसीवर ने रद्द किया',
  cancelledBySender: 'भेजने वाले ने रद्द किया',
  connInterruptedWait: 'कनेक्शन टूटा — रिसीवर के फिर जुड़ने की प्रतीक्षा।',
  connFailed: 'सीधा कनेक्शन विफल हुआ।',
  signalingError: 'सिग्नलिंग त्रुटि। पुनः प्रयास करें।',
  confirmCancelBack: 'ट्रांसफ़र जारी है। रद्द करके वापस जाएं?',
  receiveTitle: 'प्राप्त करें',
  scanQrCode: 'QR कोड स्कैन करें',
  enterCodeLabel: '6-अंकीय कोड दर्ज करें',
  invalidCode: 'सही 6-अंकीय कोड दर्ज करें (जैसे 482 917)।',
  connect: 'कनेक्ट करें',
  disconnect: 'डिस्कनेक्ट करें',
  waitingForFiles: 'कनेक्टेड — फ़ाइलों की प्रतीक्षा…',
  connectedWaitingTitle: 'भेजने वाले से कनेक्टेड — फ़ाइलों की प्रतीक्षा...',
  connectedWaitingDesc: 'यह स्क्रीन खुली रखें। ट्रांसफ़र अपने आप शुरू होगा।',
  pausedBySender: 'भेजने वाले ने रोका है।',
  droppedVerifiedSaved: 'कनेक्शन टूटा — सत्यापित ब्लॉक सुरक्षित हैं।',
  interruptedResume: 'कनेक्शन बाधित — फिर से कनेक्ट व जारी रखें।',
  roomNotFound: 'रूम नहीं मिला — जांचें कि भेजने वाली स्क्रीन खुली है।',
  reconnectResume: 'फिर कनेक्ट व जारी रखें',
  cancelReceiving: 'प्राप्त करना रद्द करें',
  receivedHeading: 'प्राप्त फ़ाइलें',
  saveAll: 'सभी सहेजें',
  intactBadge: '100% सुरक्षित',
  hashMismatch: 'हैश मेल नहीं खाया',
  openSave: 'खोलें / सहेजें',
  receiveMore: 'और प्राप्त करें',
  writeError: 'फ़ाइल सहेजते समय त्रुटि।',
  couldNotOpen: 'फ़ाइल नहीं खुल सकी।',
  pointCamera: 'QR कोड पर कैमरा रखें',
  closeScanner: 'स्कैनर बंद करें',
  startingCamera: 'कैमरा शुरू हो रहा है…',
  cameraDenied: 'कैमरा अनुमति नहीं मिली — कोड हाथ से दर्ज करें।',
  turnRelayUrl: 'TURN रिले URL (वैकल्पिक)',
  turnRelayUrlHint: 'कठोर मोबाइल नेटवर्क के लिए iceServers देने वाला वैकल्पिक JSON एंडपॉइंट।',
  routeWifi: 'लोकल Wi-Fi',
  routeDirect: 'डायरेक्ट P2P',
  routeRelay: 'रिले',
  takingLongerHint: 'सामान्य से ज़्यादा समय लग रहा है — जांचें कि भेजने वाले की स्क्रीन खुली है',
  retryBtn: 'पुनः प्रयास',
  autoPauseSlow: 'धीमा हो तो रोकें',
  autoPausedSlowNotice: 'अपने आप रुका — गति 250 KB/s से कम रही।',
  sendMoreFiles: 'और फ़ाइलें भेजें',
};

const mr: Strings = {
  appSubtitle: 'सुरू करण्यासाठी तुमची भाषा निवडा',
  chooseLanguage: 'भाषा',
  continueBtn: 'पुढे जा',
  back: 'मागे',
  settings: 'सेटिंग्ज',
  languageLabel: 'भाषा',
  receiverWebUrl: 'रिसीव्हर वेब URL',
  receiverWebUrlHint: 'Android APK मधील QR कोड आणि शेअर लिंकसाठी वापरला जातो.',
  or: 'किंवा',
  homePrompt: 'तुम्हाला काय करायचे आहे?',
  sendFilesTitle: 'फायली पाठवा',
  sendFilesDesc: 'QR किंवा 6-अंकी कोडद्वारे कागदपत्रे व फायली शेअर करा',
  receiveFilesTitle: 'फायली मिळवा',
  receiveFilesDesc: 'पाठवणाऱ्याचा QR स्कॅन करा किंवा 6-अंकी कोड टाका',
  homeFooter: 'डायरेक्ट P2P • 100% अखंड • SHA-256 सत्यापित',
  statusWaitingReceiver: 'रिसीव्हरची प्रतीक्षा',
  statusReady: 'तयार',
  statusConnecting: 'कनेक्ट होत आहे',
  statusConnected: 'कनेक्टेड',
  statusSending: 'पाठवत आहे',
  statusReceiving: 'मिळवत आहे',
  statusPaused: 'थांबलेले',
  statusComplete: 'पूर्ण',
  statusCancelled: 'रद्द',
  statusOffline: 'ऑफलाइन',
  sendTitle: 'पाठवा',
  sixDigitCode: '6-अंकी कोड',
  newCodeAria: 'नवीन 6-अंकी कोड तयार करा',
  copyCode: 'कोड कॉपी करा',
  copied: 'कॉपी झाले',
  shareLink: 'लिंक शेअर करा',
  linkCopied: 'लिंक कॉपी झाली',
  stepChooseDocs: '1. तुमची कागदपत्रे किंवा फायली निवडा',
  pickFilesTitle: 'PDF, DOCX किंवा कोणतीही फाइल निवडण्यासाठी येथे टॅप करा',
  pickFilesHint: 'PDF, DOCX, फोटो, व्हिडिओ आणि अधिक',
  selectDocumentsBtn: 'कागदपत्रे निवडा',
  stepSharePairing: '2. रिसीव्हरला QR स्कॅन करायला किंवा कोड टाकायला सांगा',
  addFiles: '+ आणखी जोडा',
  fileSingular: 'फाइल',
  filePlural: 'फायली',
  intactNote: '100% अखंड • डायरेक्ट P2P • SHA-256 सत्यापित',
  receiverConnectedBanner: 'रिसीव्हर कनेक्ट झाला — पाठवण्यासाठी फायली निवडा',
  sendFilesBtn: 'फायली पाठवा',
  sendNowBtn: 'आत्ता पाठवा',
  sendAgainBtn: 'पुन्हा पाठवा',
  sentSummary: 'पाठवले',
  packedLabel: 'पॅक',
  connectingReceiver: 'रिसीव्हरशी कनेक्ट होत आहे…',
  waitingResume: 'पुन्हा सुरू करण्याची प्रतीक्षा…',
  currentFile: 'सध्याची फाइल',
  overallQueue: 'एकूण प्रगती',
  speedLabel: 'वेग',
  blocksLabel: 'ब्लॉक',
  etaLabel: 'उरलेला वेळ',
  autoLosslessBadge: 'ऑटो-लॉसलेस',
  pause: 'थांबवा',
  resume: 'सुरू ठेवा',
  cancelSending: 'पाठवणे रद्द करा',
  transferCancelled: 'ट्रान्सफर रद्द झाले',
  cancelledByReceiver: 'रिसीव्हरने रद्द केले',
  cancelledBySender: 'पाठवणाऱ्याने रद्द केले',
  connInterruptedWait: 'कनेक्शन तुटले — रिसीव्हरची प्रतीक्षा.',
  connFailed: 'थेट कनेक्शन अयशस्वी झाले.',
  signalingError: 'सिग्नलिंग त्रुटी. पुन्हा प्रयत्न करा.',
  confirmCancelBack: 'ट्रान्सफर सुरू आहे. रद्द करून मागे जायचे?',
  receiveTitle: 'मिळवा',
  scanQrCode: 'QR कोड स्कॅन करा',
  enterCodeLabel: '6-अंकी कोड टाका',
  invalidCode: 'योग्य 6-अंकी कोड टाका (उदा. 482 917).',
  connect: 'कनेक्ट करा',
  disconnect: 'डिस्कनेक्ट करा',
  waitingForFiles: 'कनेक्टेड — फायलींची प्रतीक्षा…',
  connectedWaitingTitle: 'पाठवणाऱ्याशी कनेक्टेड — फायलींची प्रतीक्षा...',
  connectedWaitingDesc: 'ही स्क्रीन उघडी ठेवा. ट्रान्सफर आपोआप सुरू होईल.',
  pausedBySender: 'पाठवणाऱ्याने थांबवले आहे.',
  droppedVerifiedSaved: 'कनेक्शन तुटले — सत्यापित ब्लॉक जतन आहेत.',
  interruptedResume: 'कनेक्शन तुटले — पुन्हा कनेक्ट व सुरू ठेवा.',
  roomNotFound: 'रूम सापडली नाही — पाठवणारी स्क्रीन उघडी असल्याचे तपासा.',
  reconnectResume: 'पुन्हा कनेक्ट व सुरू ठेवा',
  cancelReceiving: 'मिळवणे रद्द करा',
  receivedHeading: 'मिळालेल्या फायली',
  saveAll: 'सर्व जतन करा',
  intactBadge: '100% अखंड',
  hashMismatch: 'हॅश जुळले नाही',
  openSave: 'उघडा / जतन करा',
  receiveMore: 'आणखी मिळवा',
  writeError: 'फाइल जतन करताना त्रुटी.',
  couldNotOpen: 'फाइल उघडता आली नाही.',
  pointCamera: 'QR कोडवर कॅमेरा धरा',
  closeScanner: 'स्कॅनर बंद करा',
  startingCamera: 'कॅमेरा सुरू होत आहे…',
  cameraDenied: 'कॅमेरा परवानगी नाकारली — कोड हाताने टाका.',
  turnRelayUrl: 'TURN रिले URL (ऐच्छिक)',
  turnRelayUrlHint: 'कठोर मोबाइल नेटवर्कसाठी iceServers देणारा ऐच्छिक JSON एंडपॉइंट.',
  routeWifi: 'लोकल Wi-Fi',
  routeDirect: 'डायरेक्ट P2P',
  routeRelay: 'रिले',
  takingLongerHint: 'नेहमीपेक्षा जास्त वेळ लागत आहे — पाठवणारी स्क्रीन उघडी असल्याचे तपासा',
  retryBtn: 'पुन्हा प्रयत्न',
  autoPauseSlow: 'वेग कमी झाल्यास थांबवा',
  autoPausedSlowNotice: 'आपोआप थांबवले — वेग 250 KB/s पेक्षा कमी राहिला.',
  sendMoreFiles: 'आणखी फायली पाठवा',
};

const bn: Strings = {
  appSubtitle: 'শুরু করতে আপনার ভাষা বেছে নিন',
  chooseLanguage: 'ভাষা',
  continueBtn: 'এগিয়ে যান',
  back: 'পিছনে',
  settings: 'সেটিংস',
  languageLabel: 'ভাষা',
  receiverWebUrl: 'রিসিভার ওয়েব URL',
  receiverWebUrlHint: 'Android APK-তে QR কোড ও শেয়ার লিংকের জন্য ব্যবহৃত হয়।',
  or: 'অথবা',
  homePrompt: 'আপনি কী করতে চান?',
  sendFilesTitle: 'ফাইল পাঠান',
  sendFilesDesc: 'QR বা 6-সংখ্যার কোডে ডকুমেন্ট ও ফাইল শেয়ার করুন',
  receiveFilesTitle: 'ফাইল গ্রহণ করুন',
  receiveFilesDesc: 'প্রেরকের QR স্ক্যান করুন বা 6-সংখ্যার কোড লিখুন',
  homeFooter: 'ডাইরেক্ট P2P • 100% অক্ষত • SHA-256 যাচাইকৃত',
  statusWaitingReceiver: 'রিসিভারের অপেক্ষায়',
  statusReady: 'প্রস্তুত',
  statusConnecting: 'সংযুক্ত হচ্ছে',
  statusConnected: 'সংযুক্ত',
  statusSending: 'পাঠানো হচ্ছে',
  statusReceiving: 'গ্রহণ হচ্ছে',
  statusPaused: 'বিরতি',
  statusComplete: 'সম্পন্ন',
  statusCancelled: 'বাতিল',
  statusOffline: 'অফলাইন',
  sendTitle: 'পাঠান',
  sixDigitCode: '6-সংখ্যার কোড',
  newCodeAria: 'নতুন 6-সংখ্যার কোড তৈরি করুন',
  copyCode: 'কোড কপি',
  copied: 'কপি হয়েছে',
  shareLink: 'লিংক শেয়ার',
  linkCopied: 'লিংক কপি হয়েছে',
  stepChooseDocs: '1. আপনার ডকুমেন্ট বা ফাইল বেছে নিন',
  pickFilesTitle: 'PDF, DOCX বা যেকোনো ফাইল পাঠাতে এখানে ট্যাপ করুন',
  pickFilesHint: 'PDF, DOCX, ছবি, ভিডিও এবং আরও অনেক কিছু',
  selectDocumentsBtn: 'ডকুমেন্ট নির্বাচন করুন',
  stepSharePairing: '2. প্রাপককে QR স্ক্যান করতে বা কোড লিখতে বলুন',
  addFiles: '+ আরও যোগ করুন',
  fileSingular: 'ফাইল',
  filePlural: 'ফাইল',
  intactNote: '100% অক্ষত • ডাইরেক্ট P2P • SHA-256 যাচাইকৃত',
  receiverConnectedBanner: 'রিসিভার সংযুক্ত হয়েছে — পাঠানোর জন্য ফাইল বেছে নিন',
  sendFilesBtn: 'ফাইল পাঠান',
  sendNowBtn: 'এখনই পাঠান',
  sendAgainBtn: 'আবার পাঠান',
  sentSummary: 'পাঠানো হয়েছে',
  packedLabel: 'প্যাক',
  connectingReceiver: 'রিসিভারের সাথে সংযুক্ত হচ্ছে…',
  waitingResume: 'আবার শুরুর অপেক্ষায়…',
  currentFile: 'বর্তমান ফাইল',
  overallQueue: 'মোট অগ্রগতি',
  speedLabel: 'গতি',
  blocksLabel: 'ব্লক',
  etaLabel: 'বাকি সময়',
  autoLosslessBadge: 'অটো-লসলেস',
  pause: 'বিরতি',
  resume: 'চালু করুন',
  cancelSending: 'পাঠানো বাতিল করুন',
  transferCancelled: 'ট্রান্সফার বাতিল হয়েছে',
  cancelledByReceiver: 'রিসিভার বাতিল করেছে',
  cancelledBySender: 'প্রেরক বাতিল করেছে',
  connInterruptedWait: 'সংযোগ বিচ্ছিন্ন — রিসিভারের পুনঃসংযোগের অপেক্ষা।',
  connFailed: 'সরাসরি সংযোগ ব্যর্থ হয়েছে।',
  signalingError: 'সিগনালিং ত্রুটি। আবার চেষ্টা করুন।',
  confirmCancelBack: 'ট্রান্সফার চলছে। বাতিল করে ফিরে যাবেন?',
  receiveTitle: 'গ্রহণ করুন',
  scanQrCode: 'QR কোড স্ক্যান করুন',
  enterCodeLabel: '6-সংখ্যার কোড লিখুন',
  invalidCode: 'সঠিক 6-সংখ্যার কোড লিখুন (যেমন 482 917)।',
  connect: 'সংযুক্ত হন',
  disconnect: 'বিচ্ছিন্ন করুন',
  waitingForFiles: 'সংযুক্ত — ফাইলের অপেক্ষায়…',
  connectedWaitingTitle: 'প্রেরকের সাথে সংযুক্ত — ফাইলের অপেক্ষায়...',
  connectedWaitingDesc: 'এই স্ক্রিন খোলা রাখুন। ট্রান্সফার নিজে থেকেই শুরু হবে।',
  pausedBySender: 'প্রেরক বিরতি দিয়েছেন।',
  droppedVerifiedSaved: 'সংযোগ বিচ্ছিন্ন — যাচাইকৃত ব্লক সংরক্ষিত আছে।',
  interruptedResume: 'সংযোগ বিচ্ছিন্ন — পুনরায় সংযুক্ত ও চালু করুন।',
  roomNotFound: 'রুম পাওয়া যায়নি — প্রেরকের স্ক্রিন খোলা আছে কিনা দেখুন।',
  reconnectResume: 'পুনরায় সংযুক্ত ও চালু করুন',
  cancelReceiving: 'গ্রহণ বাতিল করুন',
  receivedHeading: 'প্রাপ্ত ফাইল',
  saveAll: 'সব সংরক্ষণ',
  intactBadge: '100% অক্ষত',
  hashMismatch: 'হ্যাশ মেলেনি',
  openSave: 'খুলুন / সংরক্ষণ',
  receiveMore: 'আরও গ্রহণ করুন',
  writeError: 'ফাইল সংরক্ষণের সময় ত্রুটি।',
  couldNotOpen: 'ফাইল খোলা যায়নি।',
  pointCamera: 'QR কোডে ক্যামেরা ধরুন',
  closeScanner: 'স্ক্যানার বন্ধ করুন',
  startingCamera: 'ক্যামেরা চালু হচ্ছে…',
  cameraDenied: 'ক্যামেরা অনুমতি দেওয়া হয়নি — কোড নিজে লিখুন।',
  turnRelayUrl: 'TURN রিলে URL (ঐচ্ছিক)',
  turnRelayUrlHint: 'কঠোর মোবাইল নেটওয়ার্কের জন্য iceServers দেয় এমন ঐচ্ছিক JSON এন্ডপয়েন্ট।',
  routeWifi: 'লোকাল Wi-Fi',
  routeDirect: 'ডাইরেক্ট P2P',
  routeRelay: 'রিলে',
  takingLongerHint: 'স্বাভাবিকের চেয়ে বেশি সময় লাগছে — প্রেরকের স্ক্রিন খোলা আছে কিনা দেখুন',
  retryBtn: 'আবার চেষ্টা',
  autoPauseSlow: 'ধীর হলে বিরতি',
  autoPausedSlowNotice: 'স্বয়ংক্রিয় বিরতি — গতি 250 KB/s এর নিচে ছিল।',
  sendMoreFiles: 'আরও ফাইল পাঠান',
};

const ta: Strings = {
  appSubtitle: 'தொடங்க உங்கள் மொழியைத் தேர்ந்தெடுக்கவும்',
  chooseLanguage: 'மொழி',
  continueBtn: 'தொடரவும்',
  back: 'பின்',
  settings: 'அமைப்புகள்',
  languageLabel: 'மொழி',
  receiverWebUrl: 'பெறுநர் வெப் URL',
  receiverWebUrlHint: 'Android APK இல் QR குறியீடு மற்றும் பகிர்வு இணைப்பிற்குப் பயன்படுகிறது.',
  or: 'அல்லது',
  homePrompt: 'நீங்கள் என்ன செய்ய விரும்புகிறீர்கள்?',
  sendFilesTitle: 'கோப்புகளை அனுப்பு',
  sendFilesDesc: 'QR அல்லது 6-இலக்கக் குறியீடு மூலம் ஆவணங்களைப் பகிரவும்',
  receiveFilesTitle: 'கோப்புகளைப் பெறு',
  receiveFilesDesc: 'அனுப்புநரின் QR-ஐ ஸ்கேன் செய் அல்லது 6-இலக்கக் குறியீட்டை உள்ளிடவும்',
  homeFooter: 'நேரடி P2P • 100% மாறாதது • SHA-256 சரிபார்க்கப்பட்டது',
  statusWaitingReceiver: 'பெறுநருக்காக காத்திருக்கிறது',
  statusReady: 'தயார்',
  statusConnecting: 'இணைகிறது',
  statusConnected: 'இணைந்தது',
  statusSending: 'அனுப்புகிறது',
  statusReceiving: 'பெறுகிறது',
  statusPaused: 'நிறுத்தப்பட்டது',
  statusComplete: 'முடிந்தது',
  statusCancelled: 'ரத்து',
  statusOffline: 'ஆஃப்லைன்',
  sendTitle: 'அனுப்பு',
  sixDigitCode: '6-இலக்கக் குறியீடு',
  newCodeAria: 'புதிய 6-இலக்கக் குறியீட்டை உருவாக்கு',
  copyCode: 'நகலெடு',
  copied: 'நகலெடுக்கப்பட்டது',
  shareLink: 'இணைப்பைப் பகிர்',
  linkCopied: 'இணைப்பு நகலானது',
  stepChooseDocs: '1. உங்கள் ஆவணங்கள் அல்லது கோப்புகளைத் தேர்ந்தெடுக்கவும்',
  pickFilesTitle: 'PDF, DOCX அல்லது எந்த கோப்பையும் அனுப்ப இங்கே தட்டவும்',
  pickFilesHint: 'PDF, DOCX, படங்கள், வீடியோக்கள் மற்றும் பல',
  selectDocumentsBtn: 'ஆவணங்களைத் தேர்ந்தெடு',
  stepSharePairing: '2. பெறுநரை QR ஸ்கேன் செய்ய அல்லது குறியீட்டை உள்ளிடச் சொல்லவும்',
  addFiles: '+ மேலும் சேர்',
  fileSingular: 'கோப்பு',
  filePlural: 'கோப்புகள்',
  intactNote: '100% மாறாதது • நேரடி P2P • SHA-256 சரிபார்ப்பு',
  receiverConnectedBanner: 'பெறுநர் இணைந்தார் — அனுப்ப கோப்புகளைத் தேர்ந்தெடுக்கவும்',
  sendFilesBtn: 'கோப்புகளை அனுப்பு',
  sendNowBtn: 'இப்போது அனுப்பு',
  sendAgainBtn: 'மீண்டும் அனுப்பு',
  sentSummary: 'அனுப்பப்பட்டது',
  packedLabel: 'சுருக்கம்',
  connectingReceiver: 'பெறுநருடன் இணைகிறது…',
  waitingResume: 'மீண்டும் தொடர காத்திருக்கிறது…',
  currentFile: 'தற்போதைய கோப்பு',
  overallQueue: 'மொத்த முன்னேற்றம்',
  speedLabel: 'வேகம்',
  blocksLabel: 'பிளாக்குகள்',
  etaLabel: 'மீதமுள்ள நேரம்',
  autoLosslessBadge: 'ஆட்டோ-லாஸ்லெஸ்',
  pause: 'நிறுத்து',
  resume: 'தொடர்',
  cancelSending: 'அனுப்புவதை ரத்து செய்',
  transferCancelled: 'பரிமாற்றம் ரத்து செய்யப்பட்டது',
  cancelledByReceiver: 'பெறுநர் ரத்து செய்தார்',
  cancelledBySender: 'அனுப்புநர் ரத்து செய்தார்',
  connInterruptedWait: 'இணைப்பு துண்டிக்கப்பட்டது — பெறுநருக்காக காத்திருக்கிறது.',
  connFailed: 'நேரடி இணைப்பு தோல்வியடைந்தது.',
  signalingError: 'சிக்னலிங் பிழை. மீண்டும் முயற்சிக்கவும்.',
  confirmCancelBack: 'பரிமாற்றம் நடைபெறுகிறது. ரத்து செய்து திரும்பலாமா?',
  receiveTitle: 'பெறு',
  scanQrCode: 'QR குறியீட்டை ஸ்கேன் செய்',
  enterCodeLabel: '6-இலக்கக் குறியீட்டை உள்ளிடவும்',
  invalidCode: 'சரியான 6-இலக்கக் குறியீட்டை உள்ளிடவும் (எ.கா. 482 917).',
  connect: 'இணை',
  disconnect: 'துண்டி',
  waitingForFiles: 'இணைந்தது — கோப்புகளுக்காக காத்திருக்கிறது…',
  connectedWaitingTitle: 'அனுப்புநருடன் இணைந்தது — கோப்புகளுக்காக காத்திருக்கிறது...',
  connectedWaitingDesc: 'இந்தத் திரையைத் திறந்திருக்கவும். பரிமாற்றம் தானாக தொடங்கும்.',
  pausedBySender: 'அனுப்புநரால் நிறுத்தப்பட்டது.',
  droppedVerifiedSaved: 'இணைப்பு துண்டிக்கப்பட்டது — சரிபார்க்கப்பட்ட பிளாக்குகள் சேமிக்கப்பட்டுள்ளன.',
  interruptedResume: 'இணைப்பு துண்டிக்கப்பட்டது — மீண்டும் இணைத்துத் தொடரவும்.',
  roomNotFound: 'அறை காணப்படவில்லை — அனுப்புநர் திரை திறந்திருக்கிறதா எனப் பார்க்கவும்.',
  reconnectResume: 'மீண்டும் இணை & தொடர்',
  cancelReceiving: 'பெறுவதை ரத்து செய்',
  receivedHeading: 'பெறப்பட்ட கோப்புகள்',
  saveAll: 'அனைத்தையும் சேமி',
  intactBadge: '100% மாறாதது',
  hashMismatch: 'ஹேஷ் பொருந்தவில்லை',
  openSave: 'திற / சேமி',
  receiveMore: 'மேலும் பெறு',
  writeError: 'கோப்பைச் சேமிக்கும்போது பிழை.',
  couldNotOpen: 'கோப்பைத் திறக்க முடியவில்லை.',
  pointCamera: 'QR குறியீட்டில் கேமராவைக் காட்டு',
  closeScanner: 'ஸ்கேனரை மூடு',
  startingCamera: 'கேமரா தொடங்குகிறது…',
  cameraDenied: 'கேமரா அனுமதி மறுக்கப்பட்டது — குறியீட்டைக் கைமுறையாக உள்ளிடவும்.',
  turnRelayUrl: 'TURN ரிலே URL (விருப்பம்)',
  turnRelayUrlHint: 'கடுமையான மொபைல் நெட்வொர்க்கிற்கு iceServers வழங்கும் விருப்ப JSON முனை.',
  routeWifi: 'உள்ளூர் Wi-Fi',
  routeDirect: 'நேரடி P2P',
  routeRelay: 'ரிலே',
  takingLongerHint: 'வழக்கத்தை விட அதிக நேரம் எடுக்கிறது — அனுப்புநர் திரை திறந்திருக்கிறதா எனப் பார்க்கவும்',
  retryBtn: 'மீண்டும் முயற்சி',
  autoPauseSlow: 'வேகம் குறைந்தால் நிறுத்து',
  autoPausedSlowNotice: 'தானாக நிறுத்தப்பட்டது — வேகம் 250 KB/s கீழ் இருந்தது.',
  sendMoreFiles: 'மேலும் கோப்புகள் அனுப்பு',
};

const te: Strings = {
  appSubtitle: 'ప్రారంభించడానికి మీ భాషను ఎంచుకోండి',
  chooseLanguage: 'భాష',
  continueBtn: 'కొనసాగించు',
  back: 'వెనుకకు',
  settings: 'సెట్టింగ్స్',
  languageLabel: 'భాష',
  receiverWebUrl: 'రిసీవర్ వెబ్ URL',
  receiverWebUrlHint: 'Android APK లో QR కోడ్ మరియు షేర్ లింక్‌ల కోసం ఉపయోగించబడుతుంది.',
  or: 'లేదా',
  homePrompt: 'మీరు ఏమి చేయాలనుకుంటున్నారు?',
  sendFilesTitle: 'ఫైల్‌లను పంపండి',
  sendFilesDesc: 'QR లేదా 6-అంకెల కోడ్‌తో పత్రాలు & ఫైల్‌లను షేర్ చేయండి',
  receiveFilesTitle: 'ఫైల్‌లను స్వీకరించండి',
  receiveFilesDesc: 'పంపినవారి QR స్కాన్ చేయండి లేదా 6-అంకెల కోడ్ నమోదు చేయండి',
  homeFooter: 'డైరెక్ట్ P2P • 100% సురక్షితం • SHA-256 ధృవీకరించబడింది',
  statusWaitingReceiver: 'రిసీవర్ కోసం వేచి ఉంది',
  statusReady: 'సిద్ధం',
  statusConnecting: 'కనెక్ట్ అవుతోంది',
  statusConnected: 'కనెక్ట్ అయింది',
  statusSending: 'పంపుతోంది',
  statusReceiving: 'స్వీకరిస్తోంది',
  statusPaused: 'ఆగింది',
  statusComplete: 'పూర్తయింది',
  statusCancelled: 'రద్దు చేయబడింది',
  statusOffline: 'ఆఫ్‌లైన్',
  sendTitle: 'పంపండి',
  sixDigitCode: '6-అంకెల కోడ్',
  newCodeAria: 'కొత్త 6-అంకెల కోడ్ రూపొందించండి',
  copyCode: 'కోడ్ కాపీ',
  copied: 'కాపీ అయింది',
  shareLink: 'లింక్ షేర్',
  linkCopied: 'లింక్ కాపీ అయింది',
  stepChooseDocs: '1. మీ పత్రాలు లేదా ఫైల్‌లను ఎంచుకోండి',
  pickFilesTitle: 'PDF, DOCX లేదా ఏవైనా ఫైల్‌లను పంపడానికి ఇక్కడ ట్యాప్ చేయండి',
  pickFilesHint: 'PDF, DOCX, ఫోటోలు, వీడియోలు మరియు మరిన్ని',
  selectDocumentsBtn: 'పత్రాలను ఎంచుకోండి',
  stepSharePairing: '2. రిసీవర్‌ను QR స్కాన్ చేయమని లేదా కోడ్ నమోదు చేయమని చెప్పండి',
  addFiles: '+ మరిన్ని జోడించండి',
  fileSingular: 'ఫైల్',
  filePlural: 'ఫైల్‌లు',
  intactNote: '100% సురక్షితం • డైరెక్ట్ P2P • SHA-256 ధృవీకరణ',
  receiverConnectedBanner: 'రిసీవర్ కనెక్ట్ అయ్యారు — పంపడానికి ఫైల్‌లను ఎంచుకోండి',
  sendFilesBtn: 'ఫైల్‌లను పంపండి',
  sendNowBtn: 'ఇప్పుడే పంపండి',
  sendAgainBtn: 'మళ్ళీ పంపండి',
  sentSummary: 'పంపబడింది',
  packedLabel: 'ప్యాక్',
  connectingReceiver: 'రిసీవర్‌తో కనెక్ట్ అవుతోంది…',
  waitingResume: 'మళ్ళీ ప్రారంభించడానికి వేచి ఉంది…',
  currentFile: 'ప్రస్తుత ఫైల్',
  overallQueue: 'మొత్తం పురోగతి',
  speedLabel: 'వేగం',
  blocksLabel: 'బ్లాక్‌లు',
  etaLabel: 'మిగిలిన సమయం',
  autoLosslessBadge: 'ఆటో-లాస్‌లెస్',
  pause: 'ఆపు',
  resume: 'కొనసాగించు',
  cancelSending: 'పంపడం రద్దు చేయండి',
  transferCancelled: 'బదిలీ రద్దు చేయబడింది',
  cancelledByReceiver: 'రిసీవర్ రద్దు చేశారు',
  cancelledBySender: 'పంపినవారు రద్దు చేశారు',
  connInterruptedWait: 'కనెక్షన్ తెగింది — రిసీవర్ కోసం వేచి ఉంది.',
  connFailed: 'నేరుగా కనెక్ట్ కావడం విఫలమైంది.',
  signalingError: 'సిగ్నలింగ్ లోపం. మళ్ళీ ప్రయత్నించండి.',
  confirmCancelBack: 'బదిలీ జరుగుతోంది. రద్దు చేసి వెనుకకు వెళ్ళాలా?',
  receiveTitle: 'స్వీకరించండి',
  scanQrCode: 'QR కోడ్ స్కాన్ చేయండి',
  enterCodeLabel: '6-అంకెల కోడ్ నమోదు చేయండి',
  invalidCode: 'సరైన 6-అంకెల కోడ్ నమోదు చేయండి (ఉదా. 482 917).',
  connect: 'కనెక్ట్ చేయండి',
  disconnect: 'డిస్‌కనెక్ట్ చేయండి',
  waitingForFiles: 'కనెక్ట్ అయింది — ఫైల్‌ల కోసం వేచి ఉంది…',
  connectedWaitingTitle: 'పంపినవారితో కనెక్ట్ అయింది — ఫైల్‌ల కోసం వేచి ఉంది...',
  connectedWaitingDesc: 'ఈ స్క్రీన్ తెరిచి ఉంచండి. బదిలీ ఆటోమేటిక్‌గా మొదలవుతుంది.',
  pausedBySender: 'పంపినవారు ఆపారు.',
  droppedVerifiedSaved: 'కనెక్షన్ తెగింది — ధృవీకరించిన బ్లాక్‌లు సేవ్ అయ్యాయి.',
  interruptedResume: 'కనెక్షన్ అంతరాయం — మళ్ళీ కనెక్ట్ & కొనసాగించండి.',
  roomNotFound: 'రూమ్ కనిపించలేదు — పంపినవారి స్క్రీన్ తెరిచి ఉందో లేదో చూడండి.',
  reconnectResume: 'మళ్ళీ కనెక్ట్ & కొనసాగించు',
  cancelReceiving: 'స్వీకరించడం రద్దు చేయండి',
  receivedHeading: 'స్వీకరించిన ఫైల్‌లు',
  saveAll: 'అన్నీ సేవ్ చేయండి',
  intactBadge: '100% సురక్షితం',
  hashMismatch: 'హ్యాష్ సరిపోలలేదు',
  openSave: 'తెరవండి / సేవ్',
  receiveMore: 'మరిన్ని స్వీకరించండి',
  writeError: 'ఫైల్ సేవ్ చేసేటప్పుడు లోపం.',
  couldNotOpen: 'ఫైల్ తెరవలేకపోయాము.',
  pointCamera: 'QR కోడ్ వైపు కెమెరా పెట్టండి',
  closeScanner: 'స్కానర్ మూసివేయి',
  startingCamera: 'కెమెరా మొదలవుతోంది…',
  cameraDenied: 'కెమెరా అనుమతి నిరాకరించబడింది — కోడ్ మాన్యువల్‌గా నమోదు చేయండి.',
  turnRelayUrl: 'TURN రిలే URL (ఐచ్ఛికం)',
  turnRelayUrlHint: 'కఠినమైన మొబైల్ నెట్‌వర్క్‌ల కోసం iceServers ఇచ్చే ఐచ్ఛిక JSON ఎండ్‌పాయింట్.',
  routeWifi: 'లోకల్ Wi-Fi',
  routeDirect: 'డైరెక్ట్ P2P',
  routeRelay: 'రిలే',
  takingLongerHint: 'సాధారణం కంటే ఎక్కువ సమయం పడుతోంది — పంపినవారి స్క్రీన్ తెరిచి ఉందో లేదో చూడండి',
  retryBtn: 'మళ్ళీ ప్రయత్నించండి',
  autoPauseSlow: 'నెమ్మదిస్తే ఆపు',
  autoPausedSlowNotice: 'ఆటో-ఆపు — వేగం 250 KB/s కంటే తక్కువగా ఉంది.',
  sendMoreFiles: 'మరిన్ని ఫైల్‌లను పంపండి',
};

export const TRANSLATIONS: Record<LangCode, Strings> = { en, hi, mr, bn, ta, te };

export function getSavedLanguage(): LangCode | null {
  try {
    const raw = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (raw && raw in TRANSLATIONS) {
      return raw as LangCode;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function saveLanguage(lang: LangCode): void {
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Ignore storage access errors
  }
}
