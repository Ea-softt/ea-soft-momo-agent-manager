import { Capacitor, registerPlugin } from '@capacitor/core';
import type { DatabaseState, StatePersistence } from './database';

interface AgentDatabasePlugin {
  load(): Promise<{ state: DatabaseState | null }>;
  save(options: { state: DatabaseState }): Promise<void>;
}
const native = registerPlugin<AgentDatabasePlugin>('AgentDatabase');

export function createPersistence(): StatePersistence {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    return {
      migratesLegacy: true,
      load: async () => (await native.load()).state,
      save: state => native.save({ state })
    };
  }
  // Preserve existing browser/desktop/iOS storage; native SQLite is Android-only.
  return {
    load: async () => {
      const value = localStorage.getItem('easoft_momo_agent_data');
      return value ? JSON.parse(value) : null;
    },
    save: async state => { localStorage.setItem('easoft_momo_agent_data', JSON.stringify(state)); }
  };
}
