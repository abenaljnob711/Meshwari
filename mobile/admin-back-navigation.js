import { App } from '@capacitor/app';

App.addListener('backButton', () => {
  if (typeof window.mwAdminHandleBack === 'function') {
    window.mwAdminHandleBack();
    return;
  }
  if (window.confirm('هل تريد الخروج؟')) App.exitApp();
});

window.addEventListener('meshwari-admin-confirm-exit', () => {
  App.exitApp();
});
