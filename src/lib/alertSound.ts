/** One context for every alert sound: a browser allows only a few, and each one that is left open keeps an audio thread. */
let alertAudio: AudioContext | null = null;

export function playAlertSound(): void {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const audio = alertAudio ?? (alertAudio = new Ctx());
    if (audio.state === 'suspended') void audio.resume();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, audio.currentTime);
    gain.gain.setValueAtTime(0.25, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.6);
    osc.start();
    osc.stop(audio.currentTime + 0.6);
  } catch {
    /* audio is blocked until the user has interacted with the page */
  }
}
