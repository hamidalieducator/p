// Installation is always initiated by a user gesture and confirmed by the browser.
// Never request installation privileges or attempt to run a downloaded APK.
(() => {
  'use strict';
  let pendingPrompt = null;
  let installing = false;
  let installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const embedded = /PAKSAPAndroid\/|PAKSAPDesktop\//.test(navigator.userAgent);
  function button() { return document.getElementById('install-web-app'); }
  function status(message) {
    const target = document.getElementById('install-web-status');
    if (target) target.textContent = message;
  }
  function refresh() {
    const b = button();
    if (!b) return;
    b.disabled = embedded || installed || installing;
    b.textContent = installed || embedded ? 'PAKSAP is installed' :
      installing ? 'Waiting for confirmation…' : 'Install home-screen app';
  }
  window.addEventListener('beforeinstallprompt', (event) => {
    if (embedded || installed) return;
    event.preventDefault();
    pendingPrompt = event;
    refresh();
  });
  window.addEventListener('appinstalled', () => {
    pendingPrompt = null;
    installed = true;
    refresh();
    status('PAKSAP is installed. Open it from your home screen or app list.');
  });
  document.addEventListener('click', async (event) => {
    if (!(event.target instanceof Element)) return;
    const iosButton=event.target.closest('#install-ios-app');
    if(iosButton){
      const steps=document.getElementById('install-ios-steps');
      if(steps){steps.hidden=!steps.hidden;iosButton.setAttribute('aria-expanded',String(!steps.hidden));iosButton.textContent=steps.hidden?'Show iPhone installation steps':'Hide installation steps';}
      return;
    }
    if (!event.target.closest('#install-web-app')) return;
    if (embedded || installed || installing) return;
    if (!pendingPrompt) {
      const instructions = document.getElementById('install-web-fallback');
      if (instructions) instructions.hidden = false;
      status('Use your browser’s Install app or Add to Home screen option if the install dialog is unavailable.');
      return;
    }
    const prompt = pendingPrompt;
    pendingPrompt = null;
    installing = true;
    refresh();
    try {
      await prompt.prompt();
      const result = await prompt.userChoice;
      if (result.outcome === 'accepted') {
        // The user accepted the prompt; appinstalled is the completion signal.
        if (!installed) status('Installation requested. Follow the browser’s confirmation.');
      } else status('Installation cancelled. You can continue using PAKSAP in your browser.');
    } catch {
      status('The browser could not open its install dialog. Use its Install app or Add to Home screen option.');
      const instructions = document.getElementById('install-web-fallback');
      if (instructions) instructions.hidden = false;
    } finally {
      installing = false;
      refresh();
    }
  });
  function initialize() {
    // Use the same device preference as the messaging workspace.
    try {
      const theme=localStorage.getItem('paksap-theme')||'system';
      const light=theme==='light'||(theme==='system'&&window.matchMedia('(prefers-color-scheme: light)').matches);
      document.documentElement.dataset.paksapTheme=light?'light':'dark';
    } catch {/* The default blue palette remains readable. */}
    refresh();
    if (!embedded && 'serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, {once:true});
  else initialize();
})();
