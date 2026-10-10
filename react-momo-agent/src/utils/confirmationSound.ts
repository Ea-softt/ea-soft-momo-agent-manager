const alarmSettingKey = 'momo_input_alarms_enabled';

export function areAlarmsEnabled(): boolean {
  try { return localStorage.getItem(alarmSettingKey) !== 'false'; }
  catch { return true; }
}

export function setAlarmsEnabled(enabled: boolean): void {
  localStorage.setItem(alarmSettingKey, String(enabled));
}

export async function playConfirmationSound(kind: 'confirmation' | 'attention' = 'confirmation'): Promise<void> {
  if (!areAlarmsEnabled()) return;
  let context: AudioContext | undefined;
  try {
    const AudioContextClass = window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    context = new AudioContextClass();
    await context.resume();
    if (!areAlarmsEnabled()) { await context.close(); return; }
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = context.currentTime;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(kind === 'attention' ? 520 : 880, start);
    oscillator.frequency.setValueAtTime(kind === 'attention' ? 440 : 1174, start + 0.12);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.14, start + 0.02);
    gain.gain.setValueAtTime(0.14, start + 0.18);
    gain.gain.linearRampToValueAtTime(0, start + 0.3);
    oscillator.connect(gain);
    gain.connect(context.destination);
    const playingContext = context;
    oscillator.onended = () => { void playingContext.close().catch(() => {}); };
    oscillator.start(start);
    oscillator.stop(start + 0.32);
  } catch {
    // Phone entry still works when the device or browser cannot play audio.
    if (context) void context.close().catch(() => {});
  }
}
