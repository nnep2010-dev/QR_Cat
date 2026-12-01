// Storage: Supabase (via its REST API – no packages needed).
// If SUPABASE_URL is not set, falls back to in-memory storage (local testing only).

const url = () => (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const key = () => process.env.SUPABASE_SERVICE_ROLE_KEY || '';

async function sb(path, { method = 'GET', body, prefer } = {}) {
  // New Supabase secret keys (sb_secret_…) go only in the apikey header; legacy JWT keys also need Authorization.
  const headers = { apikey: key(), 'Content-Type': 'application/json' };
  if (!key().startsWith('sb_')) headers.Authorization = `Bearer ${key()}`;
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${url()}/rest/v1/${path}`, { method, headers, body: body && JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase ${method} ${path} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const supabaseStore = {
  async getSession(phone) {
    const rows = await sb(`expo_sessions?phone=eq.${encodeURIComponent(phone)}&select=*`);
    return rows[0] || null;
  },
  async saveSession(s) {
    await sb('expo_sessions?on_conflict=phone', {
      method: 'POST',
      body: { ...s, updated_at: new Date().toISOString() },
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  },
  // true the first time a message id is seen (Meta sometimes delivers twice)
  async firstTime(id) {
    const rows = await sb('expo_seen_messages?on_conflict=id', {
      method: 'POST',
      body: { id },
      prefer: 'resolution=ignore-duplicates,return=representation',
    });
    return Array.isArray(rows) && rows.length > 0;
  },
  async addLead(lead) {
    await sb('expo_leads', { method: 'POST', body: lead, prefer: 'return=minimal' });
  },
  async listLeads() {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const rows = await sb(`expo_leads?select=*&order=created_at.asc&offset=${from}&limit=1000`);
      all.push(...rows);
      if (rows.length < 1000) return all;
    }
  },
};

const mem = { sessions: {}, seen: new Set(), leads: [] };
const memoryStore = {
  async getSession(phone) { return mem.sessions[phone] ? structuredClone(mem.sessions[phone]) : null; },
  async saveSession(s) { mem.sessions[s.phone] = { ...structuredClone(s), updated_at: new Date().toISOString() }; },
  async firstTime(id) { if (mem.seen.has(id)) return false; mem.seen.add(id); return true; },
  async addLead(l) { mem.leads.push({ created_at: new Date().toISOString(), ...l }); },
  async listLeads() { return mem.leads; },
};

export const store = () => (url() ? supabaseStore : memoryStore);
