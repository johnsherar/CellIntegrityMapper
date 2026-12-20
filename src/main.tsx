import { render } from 'preact';
import { App } from './app';
import './styles.css';
import { isNativeApp } from './lib/platform';

render(<App />, document.getElementById('app')!);

// The service worker (src/service-worker.js, written to sw.js by the build) keeps the app
// so it opens without signal, and serves saved offline areas. The apps carry their own
// files and need none: a worker there would only keep serving an old build after updates.
if (import.meta.env.PROD && !isNativeApp() && 'serviceWorker' in navigator) {
  addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
