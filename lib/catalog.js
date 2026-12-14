// Builds the product groups, commodities and machine lists from the
// Commodity Process Library export (data/commodity-process-library.json).
// To update: in the library click "Export backup" and upload the file to the
// repo's data/ folder (same file name) – the bot uses it after the redeploy.
import fs from 'node:fs';
import FLOW from './flow.js';

const FILE = new URL('../data/commodity-process-library.json', import.meta.url);
const MACHINES_FILE = new URL('../data/machines.json', import.meta.url);
let cache = null;

function load() {
  if (cache) return cache;
  let data = { commodities: [], processes: [] };
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { console.log('LIBRARY NOT LOADED – using standard machine list', e.message); }
  const comms = (data.commodities || []).filter((c) => c && c.id && c.name);
  const procs = (data.processes || []).filter((p) => p && p.commodityId);
  // Machine catalog: from the export if it has one, otherwise data/machines.json
  let machines = Array.isArray(data.machines) ? data.machines : [];
  if (!machines.length) { try { machines = JSON.parse(fs.readFileSync(MACHINES_FILE, 'utf8')).machines || []; } catch (e) { machines = []; } }
  const catalog = new Map(machines.filter((m) => m && m.id && m.name).map((m) => [m.id, m]));
  cache = { comms, procs, catalog };
  return cache;
}

const norm = (s) => String(s || '').trim().toLowerCase();
export const nice = (s) => { const t = String(s || '').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

// ---------- groups ----------
function groupOf(c) {
  const name = norm(c.name), cat = norm(c.category);
  for (const g of FLOW.groups) if ((g.names || []).some((n) => norm(n) === name)) return g.key;
  for (const g of FLOW.groups) if ((g.categories || []).some((n) => norm(n) === cat)) return g.key;
  return FLOW.groups.find((g) => g.rest).key;
}

export function group(key) { return FLOW.groups.find((g) => g.key === key); }

export function commoditiesIn(key) {
  const first = ((group(key) || {}).first || []).map(norm);
  const rank = (c) => { const i = first.indexOf(norm(c.name)); return i === -1 ? 999 : i; };
  return load().comms.filter((c) => groupOf(c) === key).sort((a, b) => rank(a) - rank(b) || norm(a.name).localeCompare(norm(b.name)));
}

export function commodityById(id) { return load().comms.find((c) => c.id === id); }

// ---------- machines ----------
const SKIP = /ELEVATOR|ELVATOR|CONVEYOR|COVEYOR|STORAGE|\bBIN\b/;
export function machineName(title) {
  const t = String(title || '').toUpperCase();
  if (!t.trim() || SKIP.test(t)) return null;
  const D = /DESTONER|PPC/.test(t), A = /ASPIRATOR/.test(t), G = /GRADER/.test(t);
  if (/3\s*IN\s*1|\bADG\b|\bAGD\b/.test(t) || (A && G && D)) return '3-in-1 Cleaner';
  if (D && A) return 'Destoner with Aspirator';
  if (G && A) return 'Grader with Aspirator';
  if (D && G) return 'Destoner with Grader';
  if (D) return 'Destoner';
  if (/CLASSIFIER/.test(t)) return 'Grader (Classifier)';
  if (G) return 'Grader';
  if (A) return 'Aspirator';
  if (/SPIRAL/.test(t)) return 'Spiral Separator';
  if (/DRYER/.test(t)) return 'Dryer';
  return String(title).trim().toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const DESCR = {
  '3-in-1 Cleaner': 'Aspirator + Grader + Destoner in one machine',
  '3 in 1 (ADG)': 'Aspirator + Destoner + Grader in one machine',
  'New type 3 in 1 (AGD)': 'Aspirator + Grader + Destoner in one machine',
  'Elevator / Conveyor': 'Bucket elevator, belt, screw or pipe conveyor',
};

// Machines for a commodity (or the standard list when it has no processes yet).
export function machinesFor(commodityId) {
  const { procs, catalog } = load();
  const names = [];
  const lines = procs.filter((p) => p.commodityId === commodityId).sort((a, b) => (a.order || 0) - (b.order || 0));
  for (const p of lines) {
    for (const s of p.steps || []) {
      if (s.kind && s.kind !== 'machine') continue;
      let n = null;
      const m = s.machineId && catalog.get(s.machineId);
      if (m) {
        // Catalog name; conveyors and bought-out items (e.g. pulveriser) are not offered
        if (/convey/i.test(m.group || '') || m.boughtOut) continue;
        n = FLOW.machineNames === 'catalog' ? nice(m.name) : machineName(m.name);
      } else {
        n = machineName(s.title);
      }
      if (n && !names.includes(n)) names.push(n);
    }
  }
  const base = names.length ? names : [...FLOW.standardMachines];
  const hasDryer = base.some((x) => /dryer/i.test(x));
  for (const extra of FLOW.alwaysMachines) {
    if (extra === 'Dryer' && hasDryer) continue; // e.g. Paddy already has "Paddy dryer"
    if (!base.includes(extra)) base.push(extra);
  }
  return base.map((title) => ({ title, description: DESCR[title] }));
}

// Processes of a commodity, in library order, with simple machine names (conveyors / bought-out items left out)
export function processesFor(commodityId) {
  const { procs, catalog } = load();
  return procs.filter((p) => p.commodityId === commodityId).sort((a, b) => (a.order || 0) - (b.order || 0)).map((p) => {
    const steps = [];
    for (const s of p.steps || []) {
      if (s.kind && s.kind !== 'machine') continue;
      const m = s.machineId && catalog.get(s.machineId);
      if (m && (/convey/i.test(m.group || '') || m.boughtOut)) continue;
      const n = m ? (FLOW.machineNames === 'catalog' ? nice(m.name) : machineName(m.name)) : machineName(s.title);
      if (n && steps[steps.length - 1] !== n) steps.push(n);
    }
    return { name: p.name || '', steps };
  }).filter((p) => p.steps.length);
}

export function standardMachines() {
  const base = [...FLOW.standardMachines];
  for (const extra of FLOW.alwaysMachines) if (!base.includes(extra)) base.push(extra);
  return base.map((title) => ({ title, description: DESCR[title] }));
}
