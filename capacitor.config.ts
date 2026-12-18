import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.paksap.app',
  appName: 'PAKSAP',
  webDir: 'dist',
  includePlugins: [],
  android: {
    allowMixedContent: false
  }
};

export default config;
