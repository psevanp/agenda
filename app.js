const SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events'
].join(' ');
const API = 'https://www.googleapis.com/calendar/v3';
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};
let calendars = [], events = [], days = 30, editing = null, loadId = 0;
let hidden = store.get('hidden', []);

/* ---------- Authentification (redirection, sans popup) ---------- */
function login() {
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  store.set('state', state);
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: 'token', scope: SCOPES, state
  }));
}
function readRedirect() {
  if (!location.hash) return;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  if (p.get('access_token') && p.get('state') === store.get('state')) {
    store.set('token', { value: p.get('access_token'), exp: Date.now() + (p.get('expires_in') - 60) * 1000 });
  }
  store.del('state');
}
const token = () => { const t = store.get('token'); return t && t.exp > Date.now() ? t.value : null; };
function showLogin(text) {
  $('msg').textContent = text || '';
  $('login').hidden = false;
  $('add').hidden = $('logout').hidden = $('more').hidden = true;
  $('list').replaceChildren(); $('chips').replaceChildren();
}

/* ---------- API ---------- */
async function api(path, { method = 'GET', query, body } = {}) {
  const t = token();
  if (!t) { closeSheet(); showLogin('Session expirée, reconnectez-vous.'); throw new Error('Session expirée'); }
  const url = API + path + (query ? '?' + new URLSearchParams(query) : '');
  const r = await fetch(url, {
    method,
    headers: { Authorization: 'Bearer ' + t, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body)
  });
  if (r.status === 401) { store.del('token'); closeSheet(); showLogin('Session expirée, reconnectez-vous.'); }
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error?.message || 'Erreur ' + r.status);
  }
  return r.status === 204 ? null : r.json();
}
async function all(path, query = {}) {
  let items = [], pageToken;
  do {
    const r = await api(path, { query: { ...query, ...(pageToken && { pageToken }) } });
    items = items.concat(r.items || []); pageToken = r.nextPageToken;
  } while (pageToken);
  return items;
}
const evPath = (cal, id) => `/calendars/${encodeURIComponent(cal)}/events` + (id ? '/' + encodeURIComponent(id) : '');
const writable = c => c.accessRole === 'owner' || c.accessRole === 'writer';

/* ---------- Dates ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const local = d => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const day = s => new Date(s + 'T00:00:00');
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOf = e => e.start.date ? day(e.start.date) : new Date(e.start.dateTime);
const endOf = e => e.end.date ? day(e.end.date) : new Date(e.end.dateTime);
const hm = d => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/* ---------- Chargement et affichage ---------- */
async function load() {
  if (!token()) return showLogin();
  const id = ++loadId;
  $('login').hidden = true; $('logout').hidden = false;
  $('msg').textContent = 'Chargement…';
  try {
    const cals = await all('/users/me/calendarList');
    const from = day(ymd(new Date())), to = addDays(from, days);
    const failed = [];
    const results = await Promise.all(cals.filter(c => !hidden.includes(c.id)).map(async c => {
      try {
        const items = await all(evPath(c.id), {
          timeMin: from.toISOString(), timeMax: to.toISOString(),
          singleEvents: true, orderBy: 'startTime', maxResults: 250
        });
        return items.filter(e => e.start).map(e => ({ ...e, cal: c }));
      } catch (err) { failed.push(c.summaryOverride || c.summary); return []; }
    }));
    if (id !== loadId || !token()) return;
    calendars = cals; events = results.flat();
    render(from, to);
    $('msg').textContent = failed.length ? 'Non chargé : ' + failed.join(', ') : events.length ? '' : 'Aucun événement.';
    $('add').hidden = !calendars.some(writable);
    $('more').hidden = false;
  } catch (err) { if (id === loadId) $('msg').textContent = err.message; }
}
function el(tag, text, cls) { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; }
function render(from, to) {
  $('chips').replaceChildren(...calendars.map(c => {
    const b = el('button', c.summaryOverride || c.summary, 'chip' + (hidden.includes(c.id) ? ' off' : ''));
    b.style.setProperty('--c', c.backgroundColor);
    b.onclick = () => {
      hidden = hidden.includes(c.id) ? hidden.filter(x => x !== c.id) : [...hidden, c.id];
      store.set('hidden', hidden); load();
    };
    return b;
  }));
  const byDay = {};
  for (const e of events) {
    // un événement sur plusieurs jours apparaît à chacun d'eux
    let d = day(ymd(new Date(Math.max(startOf(e), from))));
    do { (byDay[ymd(d)] ||= []).push(e); d = addDays(d, 1); } while (d < endOf(e) && d < to);
  }
  $('list').replaceChildren(...Object.keys(byDay).sort().flatMap(k => {
    const title = day(k).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    const rank = e => Math.max(startOf(e), day(k));
    return [el('h2', k === ymd(new Date()) ? "Aujourd'hui · " + title : title),
      ...byDay[k].sort((a, b) => rank(a) - rank(b)).map(e => {
        const b = el('button', '', 'ev');
        b.style.setProperty('--c', e.cal.backgroundColor);
        const when = e.start.date ? 'Jour' : ymd(startOf(e)) === k ? hm(startOf(e)) : 'Suite';
        const info = el('div');
        info.append(el('div', e.summary || '(sans titre)'),
          el('small', [e.start.date ? '' : 'fin ' + hm(endOf(e)), e.location, e.cal.summaryOverride || e.cal.summary].filter(Boolean).join(' · ')));
        b.append(el('time', when), info);
        b.onclick = () => openSheet(e);
        return b;
      })];
  }));
}

/* ---------- Formulaire ---------- */
function setInputs(allDay, s, e) {
  for (const [id, d] of [['fStart', s], ['fEnd', e]]) {
    $(id).type = allDay ? 'date' : 'datetime-local';
    $(id).value = allDay ? ymd(d) : local(d);
  }
}
function readForm() {
  return { title: $('fTitle').value.trim(), loc: $('fLoc').value, desc: $('fDesc').value,
    all: $('fAll').checked, start: $('fStart').value, end: $('fEnd').value };
}
let initial, lastStart;
function openSheet(ev) {
  editing = ev || null;
  const list = ev ? [ev.cal] : calendars.filter(writable);
  $('fCal').replaceChildren(...list.map(c => new Option(c.summaryOverride || c.summary, c.id)));
  const last = store.get('lastCal');
  if (!ev && list.some(c => c.id === last)) $('fCal').value = last;
  $('fCal').disabled = !!ev;
  $('fTitle').value = ev?.summary || ''; $('fLoc').value = ev?.location || ''; $('fDesc').value = ev?.description || '';
  $('fAll').checked = !!ev?.start.date;
  let s, e;
  if (ev) { s = startOf(ev); e = ev.end.date ? addDays(endOf(ev), -1) : endOf(ev); } // Google : fin "date" exclue
  else { s = new Date(); s.setHours(s.getHours() + 1, 0, 0, 0); e = new Date(+s + 3600000); }
  setInputs($('fAll').checked, s, e);
  lastStart = $('fStart').value;
  const ro = ev && !writable(ev.cal);
  for (const n of $('form').querySelectorAll('input,textarea')) n.disabled = !!ro;
  $('save').hidden = !!ro; $('del').hidden = !ev || !!ro;
  $('note').textContent = ro ? 'Agenda en lecture seule.' : ev?.recurringEventId ? 'Événement récurrent : seule cette occurrence sera modifiée.' : '';
  initial = readForm();
  $('sheet').hidden = false;
}
function closeSheet() { $('sheet').hidden = true; }
const parse = v => v.length === 10 ? day(v) : new Date(v);
$('fAll').onchange = () => {
  const s = parse($('fStart').value.slice(0, 10)), e = parse($('fEnd').value.slice(0, 10));
  if (!$('fAll').checked) { s.setHours(9); e.setHours(10); }
  setInputs($('fAll').checked, s, e); lastStart = $('fStart').value;
};
$('fStart').onchange = () => { // décale la fin en conservant la durée
  const v = $('fStart').value; if (!v) return;
  const end = new Date(+parse($('fEnd').value) + (parse(v) - parse(lastStart)));
  if (!isNaN(end)) $('fEnd').value = $('fAll').checked ? ymd(end) : local(end);
  lastStart = v;
};
$('form').onsubmit = async ev => {
  ev.preventDefault();
  const f = readForm(), s = parse(f.start), e = parse(f.end);
  if (!f.title) return alert('Titre obligatoire.');
  if (f.all ? e < s : e <= s) return alert('La fin doit être après le début.');
  // on n'envoie que ce qui a changé
  const body = {};
  if (!editing || f.title !== initial.title) body.summary = f.title;
  if (!editing || f.loc !== initial.loc) body.location = f.loc;
  if (!editing || f.desc !== initial.desc) body.description = f.desc;
  if (!editing || f.all !== initial.all || f.start !== initial.start || f.end !== initial.end) {
    body.start = f.all ? { date: f.start, dateTime: null } : { dateTime: s.toISOString(), date: null };
    body.end = f.all ? { date: ymd(addDays(e, 1)), dateTime: null } : { dateTime: e.toISOString(), date: null };
  }
  await write(() => editing
    ? api(evPath(editing.cal.id, editing.id), { method: 'PATCH', body })
    : api(evPath($('fCal').value), { method: 'POST', body }));
  store.set('lastCal', $('fCal').value);
};
$('del').onclick = () => {
  if (confirm('Supprimer définitivement cet événement ?'))
    write(() => api(evPath(editing.cal.id, editing.id), { method: 'DELETE' }));
};
async function write(action) {
  $('save').disabled = $('del').disabled = true;
  try { await action(); closeSheet(); load(); }
  catch (err) { alert(err.message); }
  finally { $('save').disabled = $('del').disabled = false; }
}

$('login').onclick = login;
$('logout').onclick = () => { store.del('token'); loadId++; closeSheet(); showLogin(); };
$('today').onclick = () => { days = 30; scrollTo(0, 0); load(); };
$('more').onclick = () => { days += 30; load(); };
$('add').onclick = () => openSheet();
$('cancel').onclick = closeSheet;
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('sheet').hidden) load(); });
readRedirect();
load();
