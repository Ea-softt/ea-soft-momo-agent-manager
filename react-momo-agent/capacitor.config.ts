import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.easoft.momoagent',
  appName: 'MoMo Agent Manager',
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  }
};

export default config;
