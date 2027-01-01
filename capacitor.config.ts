import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.docbeam.app',
  appName: 'DocBeam',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
