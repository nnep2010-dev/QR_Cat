// Storage: Supabase (via its REST API – no packages needed).
// If SUPABASE_URL is not set, falls back to in-memory storage (local testing only).

const url = () => (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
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

async function listAll(path) {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const rows = await sb(`${path}&offset=${from}&limit=1000`);
    all.push(...rows);
    if (rows.length < 1000) return all;
  }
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
  async listLeads() { return listAll('expo_leads?select=*&order=created_at.asc'); },
  async getLead(id) { const r = await sb(`expo_leads?id=eq.${encodeURIComponent(id)}&select=*`); return r[0] || null; },
  async updateLead(id, patch) { await sb(`expo_leads?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: patch, prefer: 'return=minimal' }); },
  async deleteLead(id) { await sb(`expo_leads?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', prefer: 'return=minimal' }); },
  async listSessions() { return listAll('expo_sessions?select=*&order=started_at.asc'); },
  async addScan(device) { await sb('expo_scans', { method: 'POST', body: { device }, prefer: 'return=minimal' }); },
  async listScans() { return listAll('expo_scans?select=created_at,device&order=created_at.asc'); },
};

const mem = { sessions: {}, seen: new Set(), leads: [], scans: [] };
const memoryStore = {
  async getSession(phone) { return mem.sessions[phone] ? structuredClone(mem.sessions[phone]) : null; },
  async saveSession(s) { mem.sessions[s.phone] = { ...structuredClone(s), updated_at: new Date().toISOString() }; },
  async firstTime(id) { if (mem.seen.has(id)) return false; mem.seen.add(id); return true; },
  async addLead(l) { mem.leads.push({ id: mem.leads.length + 1, created_at: new Date().toISOString(), ...structuredClone(l) }); },
  async listLeads() { return mem.leads; },
  async getLead(id) { return mem.leads.find((l) => String(l.id) === String(id)) || null; },
  async updateLead(id, patch) { const l = mem.leads.find((x) => String(x.id) === String(id)); if (l) Object.assign(l, structuredClone(patch)); },
  async deleteLead(id) { mem.leads = mem.leads.filter((x) => String(x.id) !== String(id)); },
  async listSessions() { return Object.values(mem.sessions); },
  async addScan(device) { mem.scans.push({ created_at: new Date().toISOString(), device }); },
  async listScans() { return mem.scans; },
};

export const store = () => (url() ? supabaseStore : memoryStore);
