/**
 * Installing the app: the browser's own install prompt where it offers one (Chrome, Edge,
 * Samsung Internet), and how to install it where it does not (Safari on iPhone and iPad).
 * The prompt is offered once, early, so this listens from the start. Inside the Android or
 * iOS app there is nothing to install.
 */
import { isNativeApp } from './platform';

type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

let offered: InstallPrompt | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());

if (typeof window !== 'undefined') {
  addEventListener('beforeinstallprompt', (e) => {
    offered = e as InstallPrompt;
    notify();
  });
  addEventListener('appinstalled', () => {
    offered = null;
    installed = true;
    notify();
  });
}

export type InstallState = 'app' | 'installed' | 'prompt' | 'ios' | 'menu' | 'unsupported';

/** How this browser can install the app, if at all. */
export function installState(): InstallState {
  if (isNativeApp()) return 'app';
  if (installed || matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone) return 'installed';
  if (!('serviceWorker' in navigator) || !isSecureContext) return 'unsupported';
  if (offered) return 'prompt';
  if (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  return 'menu';
}

/** Shows the browser's install prompt; true if the user accepted. */
export async function promptInstall(): Promise<boolean> {
  const e = offered;
  if (!e) return false;
  offered = null;
  await e.prompt();
  const choice = await e.userChoice;
  notify();
  return choice.outcome === 'accepted';
}

export function onInstallChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
