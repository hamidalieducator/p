import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {StartupPermissions} from './components/StartupPermissions';
import './index.css';
import './theme.css';

// Recover once when a deployment replaces a lazy-loaded versioned chunk.
// Do not clear caches containing local records or enter a reload loop.
window.addEventListener('vite:preloadError',event=>{
  if(!navigator.onLine||document.querySelector('.paksap-call-overlay,.paksap-call-mini,[data-group-call-active="true"]'))return;
  try{const last=Number(sessionStorage.getItem('paksap-chunk-reload')||0);if(Date.now()-last>120000){sessionStorage.setItem('paksap-chunk-reload',String(Date.now()));event.preventDefault();location.reload();}}catch{/* ErrorBoundary retains its manual reload control. */}
});

createRoot(document.getElementById('root')!).render(<><App /><StartupPermissions /></>);

// The release worker saves only public build files, including all lazy chunks.
// Native Android has a separate bundled shell. Loopback is a secure test origin.
if (/PAKSAPAndroid\//.test(navigator.userAgent)&&'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(registrations=>Promise.all(registrations.map(r=>r.unregister()))).catch(()=>{});
}
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext && !/PAKSAPAndroid\//.test(navigator.userAgent)) {
  navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).catch(()=>undefined);
  // Request durable browser storage where supported; users and browsers can
  // still explicitly remove local storage.
  void navigator.storage?.persist?.().catch(()=>false);
}
