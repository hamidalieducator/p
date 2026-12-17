import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Recover once when a deployment replaces a lazy-loaded versioned chunk.
// Do not clear caches containing local records or enter a reload loop.
window.addEventListener('vite:preloadError',event=>{
  if(!navigator.onLine)return;
  try{const last=Number(sessionStorage.getItem('paksap-chunk-reload')||0);if(Date.now()-last>120000){sessionStorage.setItem('paksap-chunk-reload',String(Date.now()));event.preventDefault();location.reload();}}catch{/* ErrorBoundary retains its manual reload control. */}
});

createRoot(document.getElementById('root')!).render(<App />);

// Installability without caching user data or authenticated traffic.
if (/PAKSAPAndroid\/3/.test(navigator.userAgent)&&'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(registrations=>Promise.all(registrations.map(r=>r.unregister()))).catch(()=>{});
}
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol === 'https:' && !/PAKSAPAndroid\/3/.test(navigator.userAgent)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
