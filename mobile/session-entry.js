import { Preferences } from '@capacitor/preferences';

const isNative = () => Boolean(window.Capacitor?.isNativePlatform?.());

window.MeshwariSession = {
  async getToken() {
    if (!isNative()) return localStorage.getItem('mw_token') || '';
    try {
      const stored = await Preferences.get({ key: 'mw_token' });
      if (stored.value) {
        localStorage.setItem('mw_token', stored.value);
        return stored.value;
      }
      const legacy = localStorage.getItem('mw_token') || '';
      if (legacy) await Preferences.set({ key: 'mw_token', value: legacy });
      return legacy;
    } catch (_) {
      return localStorage.getItem('mw_token') || '';
    }
  },
  async setToken(value) {
    const token = String(value || '');
    if (token) localStorage.setItem('mw_token', token);
    else localStorage.removeItem('mw_token');
    if (isNative()) {
      try {
        if (token) await Preferences.set({ key: 'mw_token', value: token });
        else await Preferences.remove({ key: 'mw_token' });
      } catch (_) {
        // Keep the web storage fallback; the next launch can retry migration.
      }
    }
  },
  async removeToken() {
    localStorage.removeItem('mw_token');
    if (isNative()) {
      try { await Preferences.remove({ key: 'mw_token' }); } catch (_) {}
    }
  }
};
