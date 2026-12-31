import { defineStore } from 'pinia'
import { api, setToken, loadToken, clientPresence } from './api.js'

export const useAuth = defineStore('auth', {
  state: () => ({ user: null, token: loadToken(), ready: false }),
  actions: {
    async fetchMe() {
      if (!this.token) { this.ready = true; return }
      try {
        const { data } = await api.get('/api/auth/me')
        this.user = data.user
        clientPresence.start()
      } catch { this.logout() }
      this.ready = true
    },
    async login(nickname, password) {
      const { data } = await api.post('/api/auth/login', { nickname, password })
      this.token = data.token; this.user = data.user; setToken(data.token)
      clientPresence.start()
    },
    async register(payload) {
      const { data } = await api.post('/api/auth/register', payload)
      this.token = data.token; this.user = data.user; setToken(data.token)
      clientPresence.start()
    },
    async logout() {
      // best-effort: report offline BEFORE invalidating the session (otherwise the old token is rejected).
      try { await clientPresence.offline() } catch {}
      try {
        if (this.token) await api.post('/api/auth/logout')
      } catch { /* ignore - local logout still proceeds */ }
      this.user = null; this.token = null; setToken(null)
    }
  }
})
