{
// ───────── 小工具 ─────────
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const shift = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const shiftMonth = (s, n) => { const d = parseYmd(s); return ymd(new Date(d.getFullYear(), d.getMonth() + n, 1)); };
const WK = '日一二三四五六';
const short = s => { const d = parseYmd(s); return `${d.getMonth() + 1}/${d.getDate()}（${WK[d.getDay()]}）`; };
const toMin = t => t ? (+t.slice(0, 2)) * 60 + (+t.slice(3, 5)) : null;
const fromMin = m => pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const todayStr = () => ymd(new Date());
const okColor = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c : '#0b5d63';
const narrow = () => matchMedia('(max-width:899px)').matches;
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

// ───────── 資料模型 ─────────
// 每筆一個文件。kind：task（待辦）、event（行程）、project（專案／清單）。
// task/event：{title, notes, projectId, date:'YYYY-MM-DD'|null, start:'HH:MM'|null, end, done, doneAt,
//   source:'quick'|'manual'|'google'|'project', ext:{googleId,…}, createdAt, updatedAt}
// 大項（沒有 parentId 的 task）split:true＝底下分成「可以先做／後做」；子工作 later:true＝放在「後做」。只在 App 裡用，不寫進 Google。
// project：{name, color, order, source:'local'|'google', ext:{googleListId}}
// 之後接專案管理系統或其他行事曆，就是多幾個 source 不同的專案。
const PALETTE = ['#1f7a78', '#d9776a', '#3d8b5a', '#4a8fcf', '#a35bc2', '#e07b39', '#5a6fd6', '#c2557a'];
const DEFAULT_PROJECTS = [{ id: 'p-todo', kind: 'project', name: '要做的事情', color: '#1f7a78', order: 0, source: 'local' }];

const S = {
  items: new Map(ls.get('cal.items', []).map(x => [x.id, x])),
  view: todayStr(), mode: 'month', drawer: null, base: null, extra: 1,
  hidden: new Set(ls.get('cal.hiddenP', [])),
  closed: new Set(ls.get('cal.closedP', [])),
  defProj: ls.get('cal.defP', 'p-todo'),
  col: null, sync: 'starting', dragging: false
};

const projects = () => {
  const byId = new Map(DEFAULT_PROJECTS.map(p => [p.id, p]));
  for (const x of S.items.values()) if (x.kind === 'project' && !x.deleted && !x.removed) byId.set(x.id, x);
  return [...byId.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
};
const projOf = id => projects().find(p => p.id === id) || projects()[0];
const tasks = () => [...S.items.values()].filter(x => (x.kind === 'task' || x.kind === 'event') && !S.hidden.has(projOf(x.projectId).id));
const kidsOf = id => [...S.items.values()].filter(x => x.parentId === id && (x.kind === 'task' || x.kind === 'event'));
const canSplit = it => it.kind === 'task' && !it.parentId;
const parentOf = it => it.parentId ? S.items.get(it.parentId) : null;

// ───────── 登入 Google（不經過 Claude）─────────
// CLIENT_ID 是這個 App 在 Google Cloud「my-calendar」專案的身分，不是密碼，可以公開。
const CLIENT_ID = window.CAL_CONFIG?.clientId || '';
const SCOPES = 'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/drive.appdata';
// 記事本的照片要放在雲端硬碟看得到的資料夾：只能碰 App 自己建立的檔案，看不到其他檔案。第一次用記事本時才問
const FILES_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH = { token: ls.get('g.tok', null), exp: ls.get('g.exp', 0), scope: ls.get('g.scope', '') };
const authOk = () => !!AUTH.token && Date.now() < AUTH.exp;
function authFromHash() {
  if (!location.hash || !/access_token=|error=/.test(location.hash)) return;
  const p = new URLSearchParams(location.hash.slice(1));
  const st = sessionStorage.getItem('g.state');
  history.replaceState(null, '', location.pathname + location.search);
  const asked = sessionStorage.getItem('g.files') === '1'; sessionStorage.removeItem('g.files');
  if (p.get('state') !== st) { ls.set('g.silentFail', Date.now()); return; }
  sessionStorage.removeItem('g.state');
  if (p.get('access_token')) {
    AUTH.token = p.get('access_token'); AUTH.exp = Date.now() + (Math.max(60, +p.get('expires_in') || 3600) - 120) * 1000;
    ls.set('g.tok', AUTH.token); ls.set('g.exp', AUTH.exp); ls.set('g.everIn', true);
    AUTH.scope = p.get('scope') ?? (asked ? FILES_SCOPE : ''); ls.set('g.scope', AUTH.scope); ls.set('g.files', AUTH.scope.includes(FILES_SCOPE));
  } else if (p.get('error')) ls.set('g.silentFail', Date.now());
}
function signIn(silent, files) {
  if (!CLIENT_ID) { toast('還沒設定 Google 登入'); return; }
  noteFlush(); saveLocal();
  files = files || ls.get('g.files', false);
  const st = uid(); sessionStorage.setItem('g.state', st); sessionStorage.setItem('g.files', files ? '1' : '');
  const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: location.origin + location.pathname, response_type: 'token', scope: SCOPES + (files ? ' ' + FILES_SCOPE : ''), state: st, include_granted_scopes: 'true' });
  if (silent) q.set('prompt', 'none');
  // 同一個瀏覽器登了好幾個 Google 帳號時，指定上次用的那個，安靜登入才不會失敗
  if (ls.get('g.hint', '')) q.set('login_hint', ls.get('g.hint', ''));
  location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
}
// 正在輸入或開著編輯視窗：這時不要自動換頁，免得打到一半的字不見
function isTyping() {
  const a = document.activeElement;
  return !$('edit').hidden || !$('settings').hidden || !$('noteEd').hidden || !$('phView').hidden || !!N.zip || !!$('qa') || !!$('cap').value.trim() || (/^(INPUT|TEXTAREA)$/.test(a?.tagName) && !!a.value);
}
function needSignIn() {
  if (!navigator.onLine) { setSync('offline'); return; } // 沒網路時不要跳去登入頁
  AUTH.token = null; ls.set('g.tok', null);
  // 之前登入過、最近十分鐘沒有安靜登入失敗過、也沒有正在打字 → 自動安靜重新登入（通常一秒內回來）
  if (ls.get('g.everIn', false) && Date.now() - ls.get('g.silentFail', 0) > 10 * 60000 && !isTyping()) { signIn(true); return; }
  setSync('login');
}
class GErr extends Error { constructor(m, status) { super(m); this.status = status; this.code = status === 404 || status === 410 ? 'tool_error' : 'http_' + status; } }
async function gapi(url, opt = {}) {
  if (!authOk()) { needSignIn(); throw new GErr('not_signed_in', 401); }
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), ...opt, headers: { Authorization: 'Bearer ' + AUTH.token, ...(opt.body && typeof opt.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(opt.headers || {}) } });
  if (r.status === 401) { needSignIn(); throw new GErr('not_signed_in', 401); }
  if (!r.ok) { let m = r.status + ''; try { m = (await r.json())?.error?.message || m; } catch {} throw new GErr(m, r.status); }
  if (r.status === 204) return null;
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

// ───────── 同步：資料存在你自己的 Google 雲端硬碟（App 專用的隱藏資料夾），本機先存一份 ─────────
// 只存 App 自己的事項和專案；從 Google 日曆讀來的行程每台裝置各自讀，不重複存。
const DRV = 'https://www.googleapis.com/drive/v3/files', UPL = 'https://www.googleapis.com/upload/drive/v3/files', FILE = 'calendar-data.json';
const D = { fileId: ls.get('d.file', null), busy: false, again: false, last: 0 };
S.tomb = new Map(ls.get('cal.tomb', []));
const inDrive = x => !(x.source === 'gcal' && x.kind !== 'project');
const needsOwn = x => x.source === 'gcal' && (x.kind === 'task' || (x.kind === 'event' && (!!x.done || !!x.parentId)));
function saveLocal() { ls.set('cal.items', [...S.items.values()]); ls.set('cal.tomb', [...S.tomb]); }
let slT;
const saveLocalSoon = () => { clearTimeout(slT); slT = setTimeout(saveLocal, 300); };
let dT;
function driveSoon() { clearTimeout(dT); dT = setTimeout(driveSync, 1500); }
const G_FIELDS = ['title', 'date', 'endDate', 'start', 'end', 'done', 'notes', 'projectId', 'parentId'];
const gPushable = x => (x.kind === 'task' || x.kind === 'event') && x.source !== 'google';
function put(item, quiet, fromG) {
  const prev = S.items.get(item.id);
  // Google 行程一旦改成待辦、打勾或掛到大項底下，Google 記不住這些，就改由 App 自己保存，才會同步到其他裝置
  if (item.source === 'gcal' && item.kind !== 'project' && (needsOwn(item) || (prev && inDrive(prev)))) item.source = 'manual';
  if (!fromG && gPushable(item) && (!prev || G_FIELDS.some(f => (prev[f] ?? null) !== (item[f] ?? null)))) { item.gNeed = true; gSoon(); }
  if (item.kind === 'note') noteTouch(item.id);
  if (item.kind === 'project' && prev && prev.name !== item.name) { const n = notes().find(x => x.projectId === item.id); if (n) noteTouch(n.id); } // 專案改名，雲端硬碟的資料夾也改
  item.updatedAt = Date.now();
  S.items.set(item.id, item); S.tomb.delete(item.id);
  if (inDrive(item)) { S.dirty = true; driveSoon(); }
  if (!quiet) { saveLocal(); render(); }
  setSync();
}
function del(id, fromG) {
  const old = S.items.get(id);
  if (!fromG && old?.ext?.gcalId) { const q = ls.get('cal.gDel', []); q.push({ id: old.ext.gcalId, cal: old.ext.gcalCal || null }); ls.set('cal.gDel', q); gSoon(); }
  S.items.delete(id);
  if (old && inDrive(old)) { S.tomb.set(id, Date.now()); if (old.ext?.gcalId) S.tomb.set(gceId(old.ext.gcalId), Date.now()); S.dirty = true; driveSoon(); }
  saveLocal(); render(); setSync();
}
// 專案顯示／隱藏、要讀哪些 Google 日曆、預設專案：也跟著同步，每台裝置看到的才會一樣。
// 第一次由電腦建立；手機在那之前先用自己的設定，之後以同步的為準。
const PREF = 'cfg-view';
const PHONE = /iPhone|iPad|Android/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
function savePrefs() {
  ls.set('cal.hiddenP', [...S.hidden]); ls.set('cal.defP', S.defProj); ls.set('cal.gOff', [...G.off]); ls.set('cal.gTarget', G.target);
  if (PHONE && !S.items.has(PREF)) return;
  put({ id: PREF, kind: 'settings', hidden: [...S.hidden], defProj: S.defProj, off: [...G.off], target: G.target }, true, true);
  saveLocal();
}
function applyPrefs() {
  const c = S.items.get(PREF); if (!c) return;
  const offWas = [...G.off].sort().join();
  S.hidden = new Set(c.hidden || []); S.defProj = c.defProj || 'p-todo'; G.off = new Set(c.off || []); G.target = c.target || 'primary';
  ls.set('cal.hiddenP', [...S.hidden]); ls.set('cal.defP', S.defProj); ls.set('cal.gOff', [...G.off]); ls.set('cal.gTarget', G.target); ls.set('cal.gOffSet', true);
  if ([...G.off].sort().join() !== offWas) {
    for (const [id, x] of S.items) if (x.source === 'gcal' && x.kind !== 'project' && G.off.has(x.ext?.gcalCal)) S.items.delete(id);
    G.pulled.clear(); gPullSoon();
  }
}
// 行程以 App 為主：Google 原有的行程搬進來一次，之後只抄一份過去，不再讀回來。搬過哪些日曆記在這筆，跟著同步
const OWN = 'cfg-own';
const ownCals = () => S.items.get(OWN)?.cals || null;
// 跟別人共用的日曆（live）：搬進來以後，還是會收對方在 Google 新增、修改、刪除的行程
const liveCals = () => S.items.get(OWN)?.live || [];
// 已經搬進來的日曆：這台以前從 Google 讀來的暫存就不要了，以同步的為準
function dropPulled() {
  const cs = new Set(ownCals() || []); let n = 0;
  if (cs.size) for (const [id, x] of S.items) if (x.source === 'gcal' && x.kind !== 'project' && cs.has(x.ext?.gcalCal)) { S.items.delete(id); n++; }
  return n;
}
// App 自己的事項備份到 Google 後，另一台可能先從 Google 讀到備份、才收到本尊：把重複的那筆拿掉
function dropCopies() {
  const own = new Set([...S.items.values()].filter(x => x.source !== 'gcal' && x.ext?.gcalId).map(x => x.ext.gcalId));
  for (const [id, x] of S.items) if (x.source === 'gcal' && x.kind !== 'project' && own.has(x.ext?.gcalId)) S.items.delete(id);
}
async function driveSync() {
  if (!authOk()) { if (ls.get('g.everIn', false)) needSignIn(); return; }
  if (D.busy) { D.again = true; return; }
  D.busy = true; D.again = false; setSync('connecting');
  try {
    // 每次打開都確認一次：萬一雲端有兩份檔案，所有裝置都用最早那份，不會各存各的
    if (!D.fileId || !D.checked) {
      const r = await gapi(`${DRV}?spaces=appDataFolder&orderBy=createdTime&fields=files(id)&q=${encodeURIComponent(`name='${FILE}' and trashed=false`)}`);
      D.fileId = r?.files?.[0]?.id || null; ls.set('d.file', D.fileId); D.checked = true;
    }
    let remote = { items: {}, tomb: {} };
    if (D.fileId) {
      try { remote = (await gapi(`${DRV}/${D.fileId}?alt=media`)) || remote; }
      catch (e) { if (e.status !== 404) throw e; D.fileId = null; ls.set('d.file', null); }
    }
    const ri = remote.items || {}, rt = remote.tomb || {};
    // 合併：同一筆取最後修改的；刪除紀錄比修改新就刪掉
    const tomb = new Map(Object.entries(rt));
    for (const [id, t] of S.tomb) tomb.set(id, Math.max(t, tomb.get(id) || 0));
    const cut = Date.now() - 90 * 864e5;
    for (const [id, t] of tomb) if (t < cut) tomb.delete(id);
    const merged = new Map();
    for (const x of S.items.values()) if (!inDrive(x)) merged.set(x.id, x);
    const ids = new Set([...Object.keys(ri), ...[...S.items.values()].filter(inDrive).map(x => x.id)]);
    let changedHere = false, changedThere = false;
    for (const id of ids) {
      const loc = S.items.get(id), a = loc && inDrive(loc) ? loc : undefined, b = ri[id]; // 從 Google 讀來的那份不算，以雲端存的為準
      const pick = !a ? { ...b, gNeed: false } : !b ? a : (b.updatedAt || 0) > (a.updatedAt || 0) ? { ...b, gNeed: false } : a;
      if ((tomb.get(id) || 0) >= (pick.updatedAt || 0)) { if (a) changedHere = true; if (b) changedThere = true; continue; }
      merged.set(id, pick);
      if (pick !== a) changedHere = true;
      if (!b || (b.updatedAt || 0) !== (pick.updatedAt || 0)) changedThere = true;
    }
    if (tomb.size !== Object.keys(rt).length) changedThere = true;
    if (changedHere) { S.items = merged; applyPrefs(); dropCopies(); dropPulled(); }
    S.tomb = tomb;
    if (!S.items.has(PREF) && !PHONE) { savePrefs(); changedThere = true; }
    saveLocal();
    if (changedThere || !D.fileId) {
      const out = { v: 1, at: Date.now(), items: {}, tomb: Object.fromEntries(tomb) };
      for (const x of S.items.values()) if (inDrive(x)) { const { gNeed, ...rest } = x; out.items[x.id] = rest; }
      const body = JSON.stringify(out);
      if (D.fileId) await gapi(`${UPL}/${D.fileId}?uploadType=media`, { method: 'PATCH', body });
      else {
        const bd = 'b' + uid(), meta = JSON.stringify({ name: FILE, parents: ['appDataFolder'] });
        const r = await gapi(`${UPL}?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + bd },
          body: `--${bd}\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--${bd}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${bd}--` });
        D.fileId = r?.id || null; ls.set('d.file', D.fileId);
      }
    }
    S.dirty = false; D.last = Date.now(); S.sync = 'cloud';
    if (changedHere) render();
  } catch (e) {
    console.warn('同步失敗', e);
    if (e.status !== 401) S.sync = 'err';
  } finally {
    D.busy = false; setSync();
    if (D.again || S.dirty) driveSoon();
  }
}
function setSync(m) {
  if (m) S.sync = m;
  const t = { starting: '準備中', connecting: '同步中', local: '只存在這台裝置', login: '按這裡登入 Google', err: '同步出問題，稍後重試', offline: '沒有網路，連上後會同步', cloud: S.dirty ? '同步中' : '已同步' + (D.last ? ' ' + new Date(D.last).toTimeString().slice(0, 5) : '') + (S.gBad ? `・${S.gBad} 項沒寫進 Google` : '') }[S.sync] || '';
  const el = $('sync');
  el.textContent = t;
  el.className = 'st ' + (S.sync === 'cloud' && S.gBad ? 'warn' : S.sync === 'cloud' && !S.dirty ? 'ok' : /err|local|login|offline/.test(S.sync) ? 'warn' : '');
  el.style.cursor = S.sync === 'login' ? 'pointer' : '';
  $('syncBar').hidden = !(S.sync === 'login' && ls.get('g.everIn', false));
}
$('sync').addEventListener('click', () => { if (S.sync === 'login' || S.sync === 'err') authOk() ? driveSync() : signIn(false); });
$('syncBar').addEventListener('click', () => signIn(false));
// 回到 App 或網路恢復時：登入過期就重新登入，不然馬上同步一次
function wake() {
  if (document.visibilityState !== 'visible' || !ls.get('g.everIn', false)) return;
  if (!authOk()) needSignIn(); else if (Date.now() - D.last > 15000) driveSync();
}
async function initCloud() {
  authFromHash();
  addEventListener('online', wake); document.addEventListener('visibilitychange', wake);
  setInterval(() => { if (document.visibilityState === 'visible') driveSync(); }, 60000);
  if (!authOk()) { if (ls.get('g.everIn', false)) needSignIn(); else { setSync('login'); showWelcome(); } return; }
  await driveSync();
}
function showWelcome() {
  if ($('welcome')) return;
  const d = document.createElement('div');
  d.id = 'welcome'; d.className = 'sheet';
  d.innerHTML = `<div role="dialog" aria-modal="true"><h3 class="serif">我的行事曆</h3>
    <p class="note">用你的 Google 帳號登入，就會讀寫你的 Google 日曆。待辦和專案會存在你自己的 Google 雲端硬碟（App 專用的隱藏位置），手機和電腦自動同步。</p>
    <div class="acts"><button class="btn pri" id="wIn">用 Google 登入</button><button class="btn" id="wLater">先不要</button></div></div>`;
  document.body.append(d);
  $('wIn').onclick = () => signIn(false);
  $('wLater').onclick = () => d.remove();
}

// ───────── 畫面元件 ─────────
const byTime = (a, b) => (a.done - b.done) || (toMin(a.start) ?? -1) - (toMin(b.start) ?? -1) || (a.createdAt || 0) - (b.createdAt || 0);
function card(it, opts = {}) {
  const p = projOf(it.projectId);
  const meta = [];
  if (it.start) meta.push(`<span class="num">${esc(it.start)}${it.end ? '–' + esc(it.end) : ''}</span>`);
  if (opts.showDate && it.date) meta.push(`<span class="num">${esc(short(it.date))}</span>`);
  if (opts.showProj !== false) meta.push(`<span>${esc(p.name)}</span>`);
  const ks = kidsOf(it.id);
  if (ks.length) meta.push(`<span class="num">子工作 ${ks.filter(k => k.done).length}/${ks.length}</span>`);
  if (opts.showParent !== false && parentOf(it) && !opts.inKids) meta.unshift(`<span>${esc(parentOf(it).title)} ›</span>`);
  if (it.notes && !/^「.+」的子工作$/.test(it.notes)) meta.push('<span>有備註</span>');
  const nest = opts.nest && it.kind !== 'event' ? ` data-drop="k" data-k="${esc(it.id)}"` : '';
  return `<div class="card drag${it.done ? ' done' : ''}"${nest} data-id="${esc(it.id)}" style="--c:${okColor(p.color)}">
    ${it.kind === 'event' ? '<span class="ev"></span>' : `<button class="chk" data-act="toggle" aria-label="${it.done ? '標成未完成' : '完成'}"></button>`}
    <div class="b"><div class="t">${esc(it.title)}</div>${meta.length ? `<div class="m">${meta.join('')}</div>` : ''}</div>${opts.split && canSplit(it) && (ks.length || it.split) ? `<button class="spl" data-split aria-pressed="${!!it.split}" aria-label="${it.split ? '拿掉分隔條' : '加分隔條'}：${esc(it.title)}" title="${it.split ? '拿掉分隔條' : '加分隔條，分成「可以先做」和「後做」'}"><svg viewBox="0 0 24 24"><path d="M3 12h18M7 6h10M7 18h10"/></svg></button>` : ''}</div>`;
}
const TASK_COLOR = '#ffe17a';  // 月曆上的待辦不分專案一個顏色；行程用專案顏色
function line(it, o = {}) {
  const p = projOf(it.projectId);
  const ev = it.kind === 'event';
  return `<div class="it drag${o.late ? ' late' : ''}${o.past ? ' pastbar' : ''}${ev ? ' event' : ' tk'}${it.done ? ' done' : ''}${o.span ? ' span' : ''}${it.start && !o.span ? ' timed' : ''}${o.l ? ' cl' : ''}${o.r ? ' cr' : ''}" data-id="${esc(it.id)}" style="${o.style || ''}--c:${ev ? okColor(p.color) : TASK_COLOR}" title="${esc((parentOf(it) ? parentOf(it).title + ' › ' : '') + it.title + (it.start ? '  ' + it.start + (it.end ? '–' + it.end : '') : '') + '　' + p.name)}">
    ${ev ? '' : `<button class="chk" data-act="toggle" aria-label="${it.done ? '標成未完成' : '完成'}"></button>`}
    ${o.late ? `<span class="lt" title="未完成，原本排在 ${esc(short(it.date))}">${esc(short(it.date).replace(/（.）/, ''))}</span>` : ''}${it.start && !o.late ? `<span class="tm">${esc(it.start)}</span>` : ''}<span class="t">${parentOf(it) ? `<span class="par">${esc(parentOf(it).title)} ›</span> ` : ''}${esc(it.title)}</span>${o.r ? '' : '<span class="rsz" title="拖曳改天數" aria-hidden="true"></span>'}</div>`;
}

function render() {
  if (S.dragging) return;
  const b = document.body;
  b.dataset.mode = S.mode; b.dataset.drawer = narrow() && S.drawer || '';
  $('mMonth').setAttribute('aria-selected', S.mode === 'month');
  $('mDay').setAttribute('aria-selected', S.mode === 'day');
  $('monthView').hidden = S.mode !== 'month';
  $('dayView').hidden = S.mode !== 'day';
  const all = tasks();
  fillCapProj();
  renderInbox(all); renderDayPane(all); renderNotes();
  if (S.mode === 'month') renderMonth(all); else renderDay(all);
}

// 每天要做：每天自動重來，不上日曆
const routines = () => [...S.items.values()].filter(x => x.kind === 'routine').sort((a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0));
function renderDaily() {
  if (document.activeElement?.classList.contains('rin')) return;
  const td = todayStr(), rs = routines(), left = rs.filter(r => r.doneOn !== td).length;
  $('daily').innerHTML = `<h4><span class="dt">每天要做</span><span class="n num">${rs.length ? (left ? `還有 ${left} 項` : '今天都做完了') : ''}</span></h4>
    <div class="rlist">${rs.map(r => `<div class="rt${r.doneOn === td ? ' done' : ''}" data-rt="${esc(r.id)}">
      <button class="chk" data-rtick aria-label="${r.doneOn === td ? '標成今天還沒做' : '今天做好了'}：${esc(r.title)}"></button>
      <span class="t" title="點一下改名字">${esc(r.title)}</span>
      <button class="rtb${r.remind ? ' on' : ''}" data-rtime title="每天幾點提醒" aria-label="${r.remind ? `每天 ${esc(r.remind)} 提醒，點一下修改` : '設定每天幾點提醒'}">${r.remind ? esc(r.remind) : '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2M5 4L2 7M19 4l3 3"/></svg>'}</button>
      <input type="time" class="rtm" value="${esc(r.remind || '')}" tabindex="-1" aria-hidden="true">
      <button class="px" data-rdel aria-label="不再每天提醒：${esc(r.title)}" title="不再每天提醒"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`).join('')}</div>
    <form class="padd" id="rAdd" autocomplete="off"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg><input placeholder="新增每天要做的事" aria-label="新增每天要做的事" enterkeyhint="done"></form>`;
  $('daily').classList.toggle('left', left > 0);
  document.body.classList.toggle('rLeft', left > 0);
}
// 大項的順序：沒調過的，新的在上面；拖過的記在 rank
const rankOf = x => x.rank ?? -(x.createdAt || 0);
function renderInbox(all) {
  renderDaily();
  const undated = all.filter(x => !x.date && !x.done);
  $('inboxCount').textContent = undated.length || '';
  const def = projOf(S.defProj).id;
  $('projList').innerHTML = projects().filter(p => !S.hidden.has(p.id)).map(p => {
    const inP = all.filter(x => projOf(x.projectId).id === p.id && (x.parentId && S.items.get(x.parentId) ? !S.items.get(x.parentId).done : !x.done));  // 打勾的細項留著（劃掉），等大項打勾才一起收起來
    const ids = new Set(inP.map(x => x.id));
    const kidsU = id => inP.filter(x => x.parentId === id).sort((a, b) => (a.date || '9') < (b.date || '9') ? -1 : (a.date || '9') > (b.date || '9') ? 1 : (a.createdAt || 0) - (b.createdAt || 0));
    const tops = inP.filter(x => !x.parentId || !ids.has(x.parentId)).filter(x => !x.date || kidsU(x.id).length)
      .sort((a, b) => rankOf(a) - rankOf(b));
    const n = inP.filter(x => !x.date && !x.done).length;
    const body = tops.map(x => `<div class="grp" data-g="${esc(x.id)}">${(() => {
      const ks = kidsU(x.id);
      const kc = k => card(k, { showProj: false, inKids: true, showDate: true });
      const head = card(x, { showProj: false, showDate: true, nest: true, split: true });
      if (x.split && canSplit(x)) return head + `<div class="kids split">${[false, true].map(l => {
        const g = ks.filter(k => !!k.later === l), left = g.filter(k => !k.done).length;
        return `<div class="sec${l ? ' later' : ''}" data-drop="s" data-k="${esc(x.id)}" data-later="${l ? 1 : ''}"><div class="dvd"><span>${l ? '後做' : '可以先做'}</span>${left ? `<span class="num">${left}</span>` : ''}</div>${g.map(kc).join('') || '<div class="empty">把子工作拖到這裡</div>'}</div>`;
      }).join('')}</div>`;
      return head + (ks.length ? `<div class="kids">${ks.map(kc).join('')}</div>` : '');
    })()}</div>`).join('');
    return `<div class="proj${S.closed.has(p.id) ? ' closed' : ''}${p.id === def ? ' def' : ''}" style="--c:${okColor(p.color)}">
      <h4 data-tog="${esc(p.id)}" data-drop="p" data-p="${esc(p.id)}"><svg class="car" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg><i></i><span class="pn">${esc(p.name)}</span><span class="n num">${n || ''}</span>${p.id === 'p-todo' ? '' : `<button class="px" data-pdel="${esc(p.id)}" aria-label="隱藏專案「${esc(p.name)}」" title="專案做完了，隱藏起來"><svg viewBox="0 0 24 24"><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 20L20 4"/></svg></button>`}</h4>
      <form class="padd" data-padd="${esc(p.id)}" data-drop="p" data-p="${esc(p.id)}" autocomplete="off"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg><input placeholder="新增到「${esc(p.name)}」" aria-label="新增到${esc(p.name)}" enterkeyhint="done"></form>
      <div class="zone" data-drop="p" data-p="${esc(p.id)}">${body || '<div class="empty">沒有待辦</div>'}</div>
</div>`;
  }).join('');
}

function setTitleMonth(ds) {
  const v = parseYmd(ds);
  $('hTitle').innerHTML = `${v.getMonth() + 1}月<small>${v.getFullYear()}</small>`;
}
function renderMonth(all) {
  if (!S.base) S.base = S.view.slice(0, 8) + '01';
  const mob = narrow();
  const v = parseYmd(S.base), y = v.getFullYear(), mo = v.getMonth();
  const endD = new Date(y, mo + 1 + S.extra, 0);
  setTitleMonth(S.view);
  const td = todayStr();
  const byDate = new Map();
  for (const x of all) if (x.date) {
    let d = x.date;
    for (let i = 0; i < 62; i++) { if (!byDate.has(d)) byDate.set(d, []); byDate.get(d).push(x); if (!x.endDate || d >= x.endDate) break; d = shift(d, 1); }
  }
  for (const l of byDate.values()) l.sort(byTime);
  // 過了日期還沒打勾的待辦：每天出現在「今天」那格（同一筆，不另存），原日期那項留著
  const late = all.filter(x => x.kind !== 'event' && !x.done && x.date && (x.endDate || x.date) < td).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const lateHtml = late.map(x => line(x, { late: true })).join('');
  {
    $('wkHead').innerHTML = [...WK].map((w, i) => `<div class="${i === 0 || i === 6 ? 'we' : ''}">週${w}</div>`).join('');
    const first = new Date(y, mo, 1);
    const start = new Date(y, mo, 1 - first.getDay());
    const weeks = Math.ceil((Math.round((endD - start) / 864e5) + 1) / 7);
    let h = '';
    const multi = all.filter(x => x.date && x.endDate && x.endDate > x.date);
    for (let w = 0; w < weeks; w++) {
      const days = [...Array(7)].map((_, k) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + k));
      const ws = ymd(days[0]), we = ymd(days[6]);
      // 跨天事項：切成這一週的片段，排進不重疊的列
      const segs = multi.filter(x => x.date <= we && x.endDate >= ws).map(x => {
        const a = x.date < ws ? ws : x.date, b = x.endDate > we ? we : x.endDate;
        const c0 = Math.round((parseYmd(a) - days[0]) / 864e5), c1 = Math.round((parseYmd(b) - days[0]) / 864e5);
        return { x, c0, c1, l: x.date < ws, r: x.endDate > we };
      }).sort((p, q) => p.c0 - q.c0 || (q.c1 - q.c0) - (p.c1 - p.c0));
      const lanes = [];
      for (const g of segs) { let i = lanes.findIndex(end => end < g.c0); if (i < 0) { i = lanes.length; lanes.push(-1); } lanes[i] = g.c1; g.lane = i; }
      let cells = '', heads = '', lists = '';
      days.forEach((d, k) => {
        const ds = ymd(d);
        const cls = ['cell', d.getMonth() % 2 && 'alt', ds === td && 'today', ds < td && 'past', (d.getDay() === 0 || d.getDay() === 6) && 'we', mob && S.drawer === 'day' && ds === S.sel && 'pick'].filter(Boolean).join(' ');
        cells += `<div class="${cls}" data-col="${k}" style="grid-column:${k + 1};grid-row:1/-1"></div>`;
        heads += `<div class="dn${ds === td ? ' td' : ''}${ds < td ? ' past' : ''}${d.getDate() === 1 ? ' m1' : ''}" data-goday="${ds}" style="grid-column:${k + 1};grid-row:1">${d.getDate() === 1 ? `<span class="ml">${d.getMonth() + 1}月</span>` : ''}<span class="num">${d.getDate()}</span></div>`;
        const list = (byDate.get(ds) || []).filter(x => !(x.endDate && x.endDate > x.date));
        lists += `<div class="dl${ds < td ? ' past' : ''}" style="grid-column:${k + 1};grid-row:${lanes.length + 2}">${ds === td ? lateHtml : ''}${list.map(x => line(x)).join('')}</div>`;
      });
      const bars = segs.map(g => line(g.x, { span: true, past: (g.x.endDate || g.x.date) < td, l: g.l, r: g.r, style: `grid-column:${g.c0 + 1}/${g.c1 + 2};grid-row:${g.lane + 2};` })).join('');
      h += `<div class="week" data-drop="w" data-ws="${ws}" style="grid-template-rows:auto ${'auto '.repeat(lanes.length)}1fr">${cells}${heads}${bars}${lists}</div>`;
    }
    $('grid').innerHTML = h;
  }
}
// 手機：點某一天，從右邊滑出那天的全部事項
function renderDayPane(all) {
  const ds = S.sel; if (!ds) return;
  const td = todayStr(), list = all.filter(x => x.date && x.date <= ds && (x.endDate || x.date) >= ds).sort(byTime);
  const late = ds === td ? all.filter(x => x.kind !== 'event' && !x.done && x.date && (x.endDate || x.date) < td).sort((a, b) => a.date < b.date ? -1 : 1) : [];
  $('dpTitle').textContent = short(ds);
  $('dpSub').textContent = list.length ? list.length + ' 項' : '沒有事項';
  $('dpList').dataset.d = ds;
  $('dpList').innerHTML = (late.length ? `<div class="cap2 late">逾期未完成</div>${late.map(x => card(x, { showDate: true })).join('')}<div class="cap2">這一天</div>` : '')
    + (list.map(x => card(x)).join('') || '<div class="empty">這天還沒有事項</div>');
}
// 手機右側滑出的面板：'inbox' 收件匣、'notes' 記事本、'day' 當天事項、null 收起
function setDrawer(d) {
  if (S.drawer === d) return;
  S.drawer = d; document.body.classList.remove('dwAway');
  if (d) { const p = $({ day: 'dayPane', notes: 'notesPane' }[d] || 'inboxPane'); p.scrollTop = 0; } else document.activeElement?.blur?.();
  render();
}

function renderDay(all) {
  const v = S.view, td = todayStr(), d = parseYmd(v);
  $('hTitle').innerHTML = `${d.getMonth() + 1}月${d.getDate()}日<small>週${WK[d.getDay()]}</small>`;
  const day = all.filter(x => x.date && x.date <= v && (x.endDate || x.date) >= v);
  const doneN = day.filter(x => x.done).length;
  const rel = v === td ? '今天' : v === shift(td, 1) ? '明天' : v === shift(td, -1) ? '昨天' : '';
  $('dTitle').textContent = rel || `${d.getFullYear()} 年`;
  $('dSub').textContent = `共 ${day.length} 項${doneN ? `，完成 ${doneN}` : ''}`;
  const late = v === td ? all.filter(x => x.date && x.date < td && !x.done && x.kind !== 'event').sort((a, b) => a.date < b.date ? -1 : 1) : [];
  $('lateWrap').hidden = !late.length;
  $('lateZone').innerHTML = late.map(x => card(x, { showDate: true })).join('');
  const allday = day.filter(x => !x.start).sort(byTime);
  $('allZone').innerHTML = allday.length ? allday.map(x => card(x)).join('') : '<div class="empty">沒有未排時間的事項</div>';
  const timed = day.filter(x => x.start).sort(byTime);
  const hs = timed.map(x => Math.floor(toMin(x.start) / 60));
  const h0 = Math.min(6, ...hs), h1 = Math.max(23, ...hs);
  const now = new Date(), nh = now.getHours();
  let html = '';
  for (let h = h0; h <= h1; h++) {
    const list = timed.filter(x => Math.floor(toMin(x.start) / 60) === h);
    const nowLine = v === td && h === nh ? `<div class="now" style="top:${(now.getMinutes() / 60 * 100).toFixed(1)}%"></div>` : '';
    const past = v < td || (v === td && h < nh);
    html += `<div class="hr${past ? ' past' : ''}"><div class="hl num">${pad(h)}:00</div><div class="slot" data-drop="h" data-h="${h}">${nowLine}${list.map(x => card(x)).join('')}</div></div>`;
  }
  $('tl').innerHTML = html;
}

// ───────── 快速新增（#專案 指定專案） ─────────
const cap = $('cap');
function parseInput(v, now, force) {
  let proj = null;
  const m = v.match(/[#＃](\S+)/);
  if (m) {
    const q = m[1].toLowerCase();
    proj = projects().find(p => p.name.toLowerCase() === q) || projects().find(p => p.name.toLowerCase().startsWith(q)) || (q.length > 1 && projMatch(q)[0]) || null;
    if (proj) v = v.replace(m[0], ' ');
  }
  const p = parseQuick(v, now);
  return { ...p, proj: proj || (force && projects().find(x => x.id === force)) || projOf(capProj()) };
}
const capProj = () => $('capProj')?.value || S.defProj;
// 沒隱藏的專案裡，名稱含有這幾個字的；開頭就符合的排前面
function projMatch(q) {
  q = q.toLowerCase();
  const at = p => p.name.toLowerCase().indexOf(q);
  return projects().filter(p => !S.hidden.has(p.id) && at(p) >= 0).sort((a, b) => (at(a) > 0) - (at(b) > 0));
}
const projOptions = () => projMatch('').map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
function fillCapProj() {
  const sel = $('capProj'); if (!sel) return;
  const cur = sel.value || S.defProj;
  sel.innerHTML = projOptions();
  sel.value = projects().some(p => p.id === cur && !S.hidden.has(p.id)) ? cur : projOf(S.defProj).id;
}
function preview() {
  const v = cap.value.trim();
  const pv = $('pv');
  if (!v) { pv.innerHTML = '<span class="hint">沒寫日期就放進收件匣的「' + esc(projOf(capProj()).name) + '」，之後再拖到日期上。</span>'; return; }
  const p = parseInput(v);
  pv.innerHTML = [
    `<span class="p" style="--c:${okColor(p.proj.color)}">${esc(p.proj.name)}</span>`,
    `<span class="num">${p.date ? esc(short(p.date)) : '未排日期'}${p.start ? ' ' + esc(p.start) + (p.end ? '–' + esc(p.end) : '') : ''}</span>`,
    `<span>${esc(p.title)}</span>`
  ].join('');
}
// 開頭說「日曆」→ 日曆事項；開頭說「待辦」→ 待辦；都沒說：有時間是日曆事項，沒時間是待辦
function kindOf(p) {
  const t = String(p.title || '');
  const m = t.match(/^\s*(待辦事項|代辦事項|日曆|日歷|行事曆|行程|待辦|代辦)[\s:：，,。]*/);
  if (m) {
    p.title = t.slice(m[0].length).trim() || t;
    return /待辦|代辦/.test(m[1]) ? 'task' : 'event';
  }
  return p.start ? 'event' : 'task';
}
function addQuick(inp = cap, force) {
  const v = inp.value.trim();
  if (!v) return;
  const p = parseInput(v, undefined, force);
  const it = {
    id: uid(), kind: kindOf(p), title: p.title, notes: '',
    projectId: p.proj.id, date: p.date, start: p.start, end: p.end,
    done: false, doneAt: null, source: 'quick', ext: null, createdAt: Date.now()
  };
  put(it);
  inp.value = '';
  if (inp === cap && capBack) { $('capProj').value = capBack; capBack = null; }
  preview();
  if (force) { const f = document.querySelector(`[data-padd="${CSS.escape(force)}"] input`); f?.focus(); } else cap.focus();
  toast(p.date ? `已排到 ${short(p.date)}${p.start ? ' ' + p.start : ''}` : `已放進「${p.proj.name}」`, '復原', () => del(it.id));
}
$('capForm').addEventListener('submit', e => { e.preventDefault(); addQuick(); });
$('reloadBtn').addEventListener('click', () => { $('reloadBtn').classList.add('spin'); saveLocal(); setTimeout(() => location.reload(), 150); });
$('daily').addEventListener('submit', e => {
  if (e.target.id !== 'rAdd') return;
  e.preventDefault();
  const inp = e.target.querySelector('input'), v = inp.value.trim(); if (!v) return;
  const r = { id: 'r-' + uid(), kind: 'routine', title: v, order: Date.now(), doneOn: null, createdAt: Date.now() };
  put(r); toast(`每天提醒「${v}」`, '復原', () => del(r.id));
  $('rAdd')?.querySelector('input')?.focus();
});
$('daily').addEventListener('change', e => {
  if (!e.target.classList.contains('rtm')) return;
  const r = S.items.get(e.target.closest('[data-rt]')?.dataset.rt); if (!r) return;
  const prev = { ...r }, v = e.target.value || null;
  put({ ...r, remind: v }); askNotify();
  toast(v ? `每天 ${v} 提醒「${r.title}」` : `「${r.title}」不提醒`, '復原', () => put(prev));
});
// 提醒：時間到了還沒打勾 → 跳通知（App 開著才會跳）
function askNotify() { if ('Notification' in window && Notification.permission === 'default' && routines().some(r => r.remind)) Notification.requestPermission().catch(() => {}); }
document.addEventListener('click', askNotify, { once: true });
function checkRemind() {
  const td = todayStr(), now = new Date(), hm = pad(now.getHours()) + ':' + pad(now.getMinutes());
  const sent = ls.get('cal.rSent', {});
  for (const r of routines()) {
    if (!r.remind || r.doneOn === td || sent[r.id] === td || hm < r.remind) continue;
    sent[r.id] = td; ls.set('cal.rSent', sent);
    toast(`⏰ ${r.title}`, '做好了', () => put({ ...S.items.get(r.id), doneOn: todayStr() }));
    try { if (Notification.permission === 'granted') { const n = new Notification('每天要做', { body: r.title, tag: r.id, requireInteraction: true }); n.onclick = () => { focus(); n.close(); }; } } catch {}
  }
}
setInterval(checkRemind, 30000); setTimeout(checkRemind, 3000);
// 2026-12-21 Eden：三項合成一項，每天 16:30 提醒
if (!ls.get('cal.rMerge1', false)) {
  setTimeout(() => {
    for (const id of ['r-mat', 'r-up']) if (S.items.has(id)) del(id);
    const r = S.items.get('r-ask') || { id: 'r-ask', kind: 'routine', order: 0, doneOn: null, createdAt: Date.now() };
    put({ ...r, title: '要施工照片／申請下料／上傳施工照片', remind: '16:30' });
    ls.set('cal.rMerge1', true);
  }, 0);
}
// 第一次：放進 Eden 每天的三件事（固定 id，兩台裝置不會重複）
if (!ls.get('cal.rSeed', false)) {
  [['r-ask', '要施工照片／申請下料／上傳施工照片']].forEach(([id, title], i) => {
    if (!S.items.has(id) && !S.tomb.has(id)) put({ id, kind: 'routine', title, order: i, remind: '16:30', doneOn: null, createdAt: Date.now() }, true);
  });
  ls.set('cal.rSeed', true); saveLocal();
}
// 過了午夜自動換新的一天
{ let day = todayStr(); setInterval(() => { if (todayStr() !== day) { day = todayStr(); render(); } }, 60000); }
$('capProj').addEventListener('change', () => { capBack = null; preview(); cap.focus(); });

// ───────── 打 # 跳出專案清單（上方快速新增、點日期的新增視窗） ─────────
let capBack = null; // 上方用 # 選的專案只管這一筆，加入後換回原本的
let tag = null;     // { inp, from, to, list, i }
function tagUpdate(inp) {
  const to = inp.selectionStart ?? inp.value.length;
  const m = inp.value.slice(0, to).match(/[#＃]([^\s#＃]*)$/);
  const list = m ? projMatch(m[1]) : [];
  if (!list.length) return tagClose();
  tag = { inp, from: to - m[0].length, to, list, i: 0 };
  let box = $('tagBox');
  if (!box) { box = document.createElement('div'); box.id = 'tagBox'; box.setAttribute('role', 'listbox'); box.setAttribute('aria-label', '選專案'); }
  if (inp === cap) $('capForm').append(box); else inp.after(box);
  box.innerHTML = list.map((p, i) => `<div role="option" id="tag${i}" data-i="${i}" style="--c:${okColor(p.color)}">${esc(p.name)}</div>`).join('');
  box.scrollTop = 0;
  tagMark(); placeQA();
}
function tagMark() {
  $('tagBox').querySelectorAll('[data-i]').forEach(o => o.setAttribute('aria-selected', String(+o.dataset.i === tag.i)));
  $('tag' + tag.i).scrollIntoView({ block: 'nearest' });
}
function tagClose() { tag = null; $('tagBox')?.remove(); }
function tagPick(i) {
  const { inp, from, to, list } = tag, sel = $(inp === cap ? 'capProj' : 'qaProj');
  tagClose();
  if (inp === cap) capBack ??= sel.value;
  sel.value = list[i].id;
  inp.value = inp.value.slice(0, from) + inp.value.slice(to);
  inp.focus(); inp.setSelectionRange(from, from);
  inp.dispatchEvent(new Event('input', { bubbles: true }));
}
const tagInput = t => t === cap || t.id === 'qaIn';
document.addEventListener('input', e => { if (tagInput(e.target)) tagUpdate(e.target); });
document.addEventListener('keydown', e => {
  if (!tag || e.target !== tag.inp || e.isComposing) return;
  const n = tag.list.length;
  if (e.key === 'ArrowDown') { tag.i = (tag.i + 1) % n; tagMark(); }
  else if (e.key === 'ArrowUp') { tag.i = (tag.i + n - 1) % n; tagMark(); }
  else if (e.key === 'Enter' || e.key === 'Tab') tagPick(tag.i);
  else if (e.key === 'Escape') tagClose();
  else return;
  e.preventDefault(); e.stopPropagation();
}, true);
// 按清單時不讓輸入框失去焦點，手機鍵盤才不會收起來
document.addEventListener('mousedown', e => { if (e.target.closest('#tagBox')) e.preventDefault(); });
document.addEventListener('click', e => {
  const o = e.target.closest('#tagBox [data-i]');
  if (o && tag) { e.stopPropagation(); tagPick(+o.dataset.i); }
}, true);
// 新增視窗裡的清單不在失焦時收：一收版面會跳，正要按的「加入」就按不到
document.addEventListener('focusout', e => { if (tag && e.target === cap) tagClose(); });
$('projList').addEventListener('submit', e => {
  const f = e.target.closest('[data-padd]'); if (!f) return;
  e.preventDefault(); addQuick(f.querySelector('input'), f.dataset.padd);
});
// 把一個專案的事項全部搬到另一個專案（例如待辦清單併進同名工地的 Google 日曆），舊的隱藏（可復原）
function mergeProject(from, to, quiet) {
  const a = projects().find(x => x.id === from), b = projects().find(x => x.id === to); if (!a || !b || from === to) return 0;
  const moved = [...S.items.values()].filter(x => x.kind !== 'project' && x.projectId === from && !(x.source === 'gcal')).map(x => ({ ...x }));
  moved.forEach(x => put({ ...x, projectId: to }, true));
  const wasHidden = S.hidden.has(from);
  S.hidden.add(from); savePrefs(); saveLocal(); render();
  if (!quiet) toast(`「${a.name}」的 ${moved.length} 項併進「${b.name}」`, '復原', () => {
    moved.forEach(x => put(x, true)); if (!wasHidden) S.hidden.delete(from); savePrefs(); saveLocal(); render();
  });
  return moved.length;
}
// 刪除專案（可復原）。Google 日曆的專案：只從 App 移除、停止同步，不動 Google；其他裝置也不會再長回來
function deleteProject(id, mode) {
  const p = projects().find(x => x.id === id); if (!p || id === 'p-todo') return;
  const pc = { ...p };
  const own = [...S.items.values()].filter(x => x.kind !== 'project' && x.projectId === id && x.source !== 'gcal').map(x => ({ ...x }));
  // 筆記和照片是紀錄，不跟著待辦刪掉，一律移到「要做的事情」
  own.forEach(x => { if (mode === 'move' || x.kind === 'note') put({ ...x, projectId: 'p-todo' }, true); else del(x.id, p.source === 'gcal'); });
  const nt = own.filter(x => x.kind === 'note').length, td = own.length - nt;
  if (p.source === 'gcal') {
    put({ ...p, removed: true }, true);
    for (const x of [...S.items.values()]) if (x.source === 'gcal' && x.ext?.gcalCal === p.ext?.gcalCalId) del(x.id, true);
  } else del(id);
  if (S.defProj === id) { S.defProj = 'p-todo'; savePrefs(); }
  saveLocal(); render(); if (!$('settings').hidden) renderSettings();
  toast(`已刪除「${p.name}」${td ? (mode === 'move' ? `，${td} 項移到「要做的事情」` : `和 ${td} 項待辦`) : ''}${nt ? `，${nt} 則筆記移到「要做的事情」` : ''}`, '復原', () => {
    put({ ...pc, removed: false }, true); own.forEach(x => put(x, true)); saveLocal(); render();
    if (!$('settings').hidden) renderSettings(); if (p.source === 'gcal') { G.pulled.clear(); gPullSoon(); }
  });
}
// 專案做完了：隱藏起來（設定裡可再打開），可復原
function delProject(id) {
  const p = projects().find(x => x.id === id); if (!p || id === 'p-todo') return;
  S.hidden.add(id); savePrefs(); render();
  toast(`已隱藏「${p.name}」，設定裡可再打開`, '復原', () => { S.hidden.delete(id); savePrefs(); render(); });
}
cap.addEventListener('input', preview);
addEventListener('keydown', e => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if ((e.key === '/' && !typing) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); cap.focus(); cap.select(); }
  if (e.key === 'Escape') { closeSheet('edit'); closeSheet('settings'); setDrawer(null); }
  if (!typing && $('edit').hidden && $('settings').hidden) {
    if (e.key === 'ArrowLeft') $('prev').click();
    if (e.key === 'ArrowRight') $('next').click();
  }
});

// ───────── 提示 ─────────
let toastT;
function toast(msg, act, fn) {
  $('toastMsg').textContent = msg;
  const b = $('toastAct');
  b.hidden = !act; b.textContent = act || '';
  b.onclick = () => { $('toast').hidden = true; fn && fn(); };
  $('toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, act ? 8000 : 5000);
}


// ───────── 點日曆空白處直接新增 ─────────
let qa = null;
function slotClick(e) {
  if (e.target.closest('button,input,select,textarea,a,.dn,[data-goday],#qa,.sheet,header,aside')) return;
  let date = null, start = null;
  const wk = e.target.closest('.week');
  if (wk) { const r = wk.getBoundingClientRect(); date = shift(wk.dataset.ws, Math.max(0, Math.min(6, Math.floor((e.clientX - r.left) / r.width * 7)))); }
  const sl = e.target.closest('.slot');
  if (sl) { date = S.view; const r = sl.getBoundingClientRect(); start = pad(sl.dataset.h) + ':' + (e.clientY > r.top + r.height / 2 ? '30' : '00'); }
  if (e.target.closest('#allZone')) date = S.view;
  if (!date) return;
  openQA(date, start, e.clientX, e.clientY);
}
function openQA(date, start, x, y, endDate) {
  closeQA();
  qa = { date, start };
  selMark(date, endDate || date);
  const box = document.createElement('div');
  box.id = 'qa';
  box.innerHTML = `<div class="qh">${start ? esc(short(date)) + ' ' + esc(start) + ' ' : ''}新增</div>
    <label class="qj"><span>專案</span><select id="qaProj">${projOptions()}</select></label>
    ${start ? '' : `<div class="qd"><input type="date" id="qaD1" value="${esc(date)}"><span>到</span><input type="date" id="qaD2" value="${esc(endDate || date)}"></div>`}
    <input id="qaIn" placeholder="${start ? '例如：跟廠商開會' : '例如：下午三點 量尺寸，打 # 選專案'}" autocomplete="off">
    <div class="qp" id="qaPv"></div>
    <div class="acts"><button class="btn pri" id="qaGo">加入</button><button class="btn" id="qaX">取消</button></div>`;
  document.body.append(box);
  const w = Math.min(320, innerWidth - 24);
  box.style.width = w + 'px';
  box.style.left = Math.max(12, Math.min(x - 20, innerWidth - w - 12)) + 'px';
  qa.y = y + 8; placeQA();
  $('qaProj').value = projMatch('').some(p => p.id === capProj()) ? capProj() : projMatch('')[0]?.id;
  const inp = $('qaIn');
  const pv = () => {
    const v = inp.value.trim(); if (!v) { $('qaPv').textContent = ''; return; }
    const p = parseInput(v, undefined, $('qaProj').value);
    const [d1, d2] = qaRange();
    $('qaPv').textContent = `${p.proj.name}・${short(d1)}${d2 > d1 ? '–' + short(d2) : ''}${(p.start || start) ? ' ' + (p.start || start) + (p.end ? '–' + p.end : '') : ''}・${p.title}`;
  };
  inp.addEventListener('input', pv);
  $('qaProj').addEventListener('change', () => {
    if (tag) { inp.value = inp.value.slice(0, tag.from) + inp.value.slice(tag.to); tagClose(); } // 改用上方選，打到一半的 # 就拿掉
    pv(); inp.focus(); });
  for (const id of ['qaD1', 'qaD2']) $(id)?.addEventListener('change', () => {
    const a = $('qaD1'), b = $('qaD2');
    if (id === 'qaD1' && b.value < a.value) b.value = a.value;
    if (id === 'qaD2' && b.value < a.value) a.value = b.value;
    selMark(a.value, b.value); pv();
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); qaSave(); } if (e.key === 'Escape') closeQA(); });
  $('qaGo').onclick = qaSave; $('qaX').onclick = closeQA;
  inp.focus();
}
// 視窗整個留在看得到的範圍內（手機鍵盤打開時也是）
function placeQA() {
  const box = $('qa'); if (!box || !qa) return;
  const vv = window.visualViewport, top = vv?.offsetTop || 0, h = vv?.height || innerHeight;
  box.style.top = Math.max(top + 12, Math.min(qa.y, top + h - box.offsetHeight - 12)) + 'px';
}
window.visualViewport?.addEventListener('resize', placeQA);
function qaRange() {
  const a = $('qaD1')?.value || qa?.date, b = $('qaD2')?.value || a;
  return b > a ? [a, b] : [a, a];
}
function qaSave() {
  const v = $('qaIn')?.value.trim(); if (!v || !qa) return closeQA();
  const p = parseInput(v, undefined, $('qaProj').value);
  const st = p.start || qa.start;
  const [d1, d2] = qaRange(), multi = d2 > d1;
  const k = kindOf(p);
  const it = { id: uid(), kind: multi ? (k === 'task' && /^\s*(待辦|代辦)/.test(v) ? 'task' : 'event') : (k === 'task' && /^\s*(待辦|代辦)/.test(v)) ? 'task' : st ? 'event' : k, title: p.title, notes: '', projectId: p.proj.id, date: d1, endDate: multi ? d2 : null, start: multi ? null : st, end: multi ? null : p.end,
    done: false, doneAt: null, source: 'manual', ext: null, createdAt: Date.now() };
  put(it); closeQA();
  toast(`已加到 ${short(it.date)}${multi ? '–' + short(d2) : ''}${st && !multi ? ' ' + st : ''}`, '復原', () => del(it.id));
}
function closeQA() { if (tag && tag.inp !== cap) tagClose(); $('qa')?.remove(); qa = null; selMark(); }
// 月曆格子標示選取範圍
function selMark(a, b) {
  document.querySelectorAll('.week .cell.sel').forEach(c => c.classList.remove('sel'));
  if (!a) return;
  if (b < a) [a, b] = [b, a];
  document.querySelectorAll('.week').forEach(w => w.querySelectorAll('.cell[data-col]').forEach(c => {
    const d = shift(w.dataset.ws, +c.dataset.col); if (d >= a && d <= b) c.classList.add('sel');
  }));
}
// 桌機：在月曆空白處按住拖過好幾天 → 新增跨日事項
function cellDate(x, y) {
  const el = document.elementFromPoint(x, y); const wk = el?.closest?.('.week'); if (!wk) return null;
  const r = wk.getBoundingClientRect(); return shift(wk.dataset.ws, Math.max(0, Math.min(6, Math.floor((x - r.left) / r.width * 7))));
}
let rsel = null;
document.addEventListener('mousedown', e => {
  if (e.button !== 0 || !e.target.closest('.week') || e.target.closest('.drag,.it,button,input,.dn,[data-goday],#qa')) return;
  const d = cellDate(e.clientX, e.clientY); if (d) { rsel = { a: d, b: d, moved: false }; e.preventDefault(); }
});
document.addEventListener('mousemove', e => {
  if (!rsel) return;
  const d = cellDate(e.clientX, e.clientY);
  if (d && d !== rsel.b) { rsel.b = d; rsel.moved = true; selMark(rsel.a, rsel.b); }
});
document.addEventListener('mouseup', e => {
  if (!rsel) return;
  const r = rsel; rsel = null;
  if (r.moved && r.a !== r.b) { justDragged = true; const [a, b] = r.a < r.b ? [r.a, r.b] : [r.b, r.a]; openQA(a, null, e.clientX, e.clientY, b); }
  else selMark();
});
document.addEventListener('pointerdown', e => { if (qa && !e.target.closest('#qa')) closeQA(); }, true);

// ───────── 點擊：完成、編輯、切換 ─────────
let justDragged = false, clickT = 0;
// 大項底下的分隔條。拿掉時子工作的先做／後做記號留著，再加回來還是原本的分法
function setSplit(id, on) {
  const it = S.items.get(id); if (!it) return;
  put({ ...it, split: on });
  toast(on ? `「${it.title}」分成「可以先做」和「後做」` : `「${it.title}」的分隔條拿掉了`, '復原', () => { const c = S.items.get(id); if (c) put({ ...c, split: !on }); });
}
function toggleDone(id) {
  const it = S.items.get(id); if (!it) return;
  const was = { ...it };
  const kids = !it.done ? kidsOf(it.id).filter(k => !k.done).map(k => ({ ...k })) : [];
  put({ ...it, done: !it.done, doneAt: it.done ? null : Date.now() });
  kids.forEach(k => put({ ...k, done: true, doneAt: Date.now() }));
  toast(it.done ? `「${it.title}」改回未完成` : kids.length ? `完成了（含 ${kids.length} 個子工作）` : '完成了', '復原', () => { put(was); kids.forEach(k => put(k)); });
}
document.addEventListener('click', e => {
  if (justDragged) { justDragged = false; e.preventDefault(); return; }
  const rt = e.target.closest('[data-rt]');
  if (rt) {
    const r = S.items.get(rt.dataset.rt); if (!r) return;
    const prev = { ...r };
    if (e.target.closest('[data-rdel]')) {
      del(r.id); toast(`「${r.title}」不再每天提醒`, '復原', () => put(prev));
    } else if (e.target.closest('[data-rtime]')) {
      const tm = rt.querySelector('.rtm');
      try { tm.showPicker(); } catch { tm.focus(); }
    } else if (e.target.closest('.t') && !e.target.closest('input')) {
      const t = rt.querySelector('.t');
      t.innerHTML = `<input class="rin" value="${esc(r.title)}" aria-label="改名字" enterkeyhint="done">`;
      const inp = t.querySelector('input'); inp.focus(); inp.select();
      let gone = false;
      const finish = ok => {
        if (gone) return; gone = true;
        const v = inp.value.trim(); inp.blur();
        if (ok && v && v !== r.title) { put({ ...r, title: v }); toast(`改成「${v}」`, '復原', () => put(prev)); }
        else renderDaily();
      };
      inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } if (ev.key === 'Escape') { ev.stopPropagation(); finish(false); } });
      inp.addEventListener('blur', () => finish(true));
    } else if (e.target.closest('[data-rtick]')) {
      const done = r.doneOn === todayStr();
      put({ ...r, doneOn: done ? null : todayStr() });
      toast(done ? `「${r.title}」標成還沒做` : `「${r.title}」今天做好了`, '復原', () => put(prev));
    }
    return;
  }
  const pdel = e.target.closest('[data-pdel]');
  if (pdel) { delProject(pdel.dataset.pdel); return; }
  const tog = e.target.closest('[data-tog]');
  if (tog) { const id = tog.dataset.tog; S.closed.has(id) ? S.closed.delete(id) : S.closed.add(id); ls.set('cal.closedP', [...S.closed]); render(); return; }
  const wkM = narrow() && e.target.closest('#grid .week');
  if (wkM) { const d = cellDate(e.clientX, e.clientY); if (d) { S.sel = d; setDrawer('day'); } return; }
  const gd = e.target.closest('[data-goday]');
  if (gd) { S.view = gd.dataset.goday; S.mode = 'day'; render(); scrollTo(0, 0); return; }
  const c = e.target.closest('.drag');
  if (!c) { slotClick(e); return; }
  const it = S.items.get(c.dataset.id);
  if (!it) return;
  // 月曆格子：點一下待辦＝打勾（可復原），連點兩下＝編輯
  if (c.closest('.week') && it.kind !== 'event') {
    clearTimeout(clickT);
    if (e.detail >= 2) { openEdit(it.id); return; }
    clickT = setTimeout(() => toggleDone(it.id), 260);
    return;
  }
  if (e.target.closest('[data-split]')) { setSplit(it.id, !it.split); return; }
  if (e.target.closest('[data-act=toggle]')) {
    toggleDone(it.id);
    return;
  }
  openEdit(it.id);
});

let editing = null;
function openEdit(id, restore) {
  const it = S.items.get(id);
  if (!it) return;
  editing = id;
  const f = restore || it;
  $('eTitle').value = f.title || '';
  $(f.kind === 'event' ? 'eKindEvent' : 'eKindTask').checked = true;
  $('eDate').value = f.date || '';
  $('eEndDate').value = f.endDate && f.endDate > (f.date || '') ? f.endDate : '';
  $('eStart').value = f.start || '';
  $('eEnd').value = f.end || '';
  $('eProj').innerHTML = projects().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('eProj').value = projOf(f.projectId).id;
  $('eNotes').value = f.notes || '';
  $('eLater').value = f.later ? '1' : '';
  $('eSplit').checked = !!f.split;
  fillParent(f.projectId, f.parentId);
  renderKids();
  $('edit').hidden = false;
  $('eDone').textContent = it.done ? '改回未完成' : (it.kind === 'event' ? '標成完成' : '完成（打勾）');
  $('eDone').hidden = it.kind === 'event' && !it.done;
  if (!restore && !narrow()) $('eTitle').focus();
}
function fillParent(projectId, parentId) {
  const pid = projOf(projectId).id;
  const opts = tasks().filter(x => x.id !== editing && !x.parentId && x.kind === 'task' && !x.done && projOf(x.projectId).id === pid && !kidsOf(editing).some(k => k.id === x.id));
  $('eParent').innerHTML = '<option value="">（沒有，這是大項）</option>' + opts.map(x => `<option value="${esc(x.id)}">${esc(x.title)}</option>`).join('');
  $('eParent').value = opts.some(x => x.id === parentId) ? parentId : '';
  $('eParentWrap').hidden = !opts.length && !parentId;
  fillLater();
}
// 有上層工作：選先做／後做（上層有分隔條才出現）；自己是大項：勾選要不要分隔條
function fillLater() {
  const par = S.items.get($('eParent').value);
  $('eLaterWrap').hidden = !par?.split;
  $('eSplitWrap').hidden = !!par || !$('eKindTask').checked;
}
function renderKids() {
  const it = S.items.get(editing);
  const ks = it ? kidsOf(it.id).sort((a, b) => (it.split ? !!a.later - !!b.later : 0) || byTime(a, b)) : [];
  $('eKidsWrap').hidden = !!it?.parentId;
  $('eKids').innerHTML = ks.map(k => `<div class="kid${k.done ? ' done' : ''}" data-kid="${esc(k.id)}" style="--c:${okColor(projOf(k.projectId).color)}"><button class="chk" data-kidtog aria-label="完成"></button><span>${esc(k.title)}</span>${it.split && k.later ? '<small>後做</small>' : ''}${k.date ? `<small class="num">${esc(short(k.date))}</small>` : ''}</div>`).join('');
}
$('eProj').addEventListener('change', e => fillParent(e.target.value, $('eParent').value));
$('eParent').addEventListener('change', () => { $('eLater').value = ''; fillLater(); });
for (const id of ['eKindTask', 'eKindEvent']) $(id).addEventListener('change', fillLater);
$('eKids').addEventListener('click', e => {
  const row = e.target.closest('[data-kid]'); if (!row) return;
  const k = S.items.get(row.dataset.kid); if (!k) return;
  if (e.target.closest('[data-kidtog]')) { put({ ...k, done: !k.done, doneAt: k.done ? null : Date.now() }); renderKids(); toast(k.done ? '改回未完成' : '完成了', '復原', () => { put(k); if (editing) renderKids(); }); }
  else { const back = editing; closeSheet('edit'); openEdit(k.id); }
});
function addKid() {
  const it = S.items.get(editing); const v = $('eKidNew').value.trim();
  if (!it || !v) return;
  const p = parseQuick(v);
  put({ id: uid(), kind: 'task', title: p.title, notes: '', projectId: projOf(it.projectId).id, parentId: it.id, date: p.date, start: p.start, end: p.end, done: false, doneAt: null, source: 'manual', ext: null, createdAt: Date.now() });
  $('eKidNew').value = ''; renderKids(); $('eKidNew').focus();
}
$('eKidAdd').onclick = addKid;
$('eKidNew').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addKid(); } });
function editValues() {
  return {
    parentId: $('eParent').value || null, later: $('eLater').value === '1', split: $('eSplit').checked,
    title: $('eTitle').value.trim(), kind: $('eKindEvent').checked ? 'event' : 'task',
    date: $('eDate').value || null, endDate: $('eEndDate').value || null, start: $('eStart').value || null, end: $('eEnd').value || null,
    projectId: $('eProj').value, notes: $('eNotes').value
  };
}
function closeSheet(id) { $(id).hidden = true; if (id === 'edit') editing = null; }
$('eSave').onclick = () => {
  const it = S.items.get(editing); if (!it) return closeSheet('edit');
  const v = editValues();
  if (!v.title) v.title = it.title;
  if (!v.date) { v.start = null; v.end = null; v.endDate = null; }
  if (v.endDate && v.endDate <= v.date) v.endDate = null;
  if (!v.start) v.end = null;
  if (v.start && v.end && toMin(v.end) <= toMin(v.start)) v.end = null;
  const was = { ...it }, kidsWas = v.projectId !== it.projectId ? kidsOf(it.id).map(k => ({ ...k })) : [];
  put({ ...it, ...v });
  kidsWas.forEach(k => put({ ...k, projectId: v.projectId }));
  closeSheet('edit');
  toast('已儲存', '復原', () => { put(was); kidsWas.forEach(k => put(k)); });
};
$('eToday').onclick = () => { const it = S.items.get(editing); if (it) put({ ...it, ...editValues(), date: todayStr() }); closeSheet('edit'); };
$('eInbox').onclick = () => { const it = S.items.get(editing); if (it) put({ ...it, ...editValues(), date: null, start: null, end: null }); closeSheet('edit'); };
$('eDel').onclick = () => {
  const it = S.items.get(editing); if (!it) return;
  const kids = kidsOf(it.id).map(k => ({ ...k }));
  closeSheet('edit'); del(it.id); kids.forEach(k => del(k.id));
  toast(kids.length ? `已刪除（含 ${kids.length} 個子工作）` : '已刪除', '復原', () => { put({ ...it }); kids.forEach(k => put(k)); });
};
$('eDone').onclick = () => {
  const it = S.items.get(editing); if (!it) return closeSheet('edit');
  const was = { ...it }, kids = !it.done ? kidsOf(it.id).filter(k => !k.done).map(k => ({ ...k })) : [];
  put({ ...it, done: !it.done, doneAt: it.done ? null : Date.now() });
  kids.forEach(k => put({ ...k, done: true, doneAt: Date.now() }));
  closeSheet('edit');
  toast(it.done ? `「${it.title}」改回未完成` : kids.length ? `完成了（含 ${kids.length} 個子工作）` : '完成了', '復原', () => { put(was); kids.forEach(k => put(k)); });
};
$('eClose').onclick = () => closeSheet('edit');
$('edit').addEventListener('click', e => { if (e.target === $('edit')) closeSheet('edit'); });

// ───────── 手機右側面板：開關 ─────────
$('scrim').onclick = () => setDrawer(null);
$('dpClose').onclick = $('ibClose').onclick = () => setDrawer(null);
$('dpAdd').onclick = e => { e.stopPropagation(); openQA(S.sel, null, 40, 90); };
for (const id of ['inboxPane', 'dayPane', 'notesPane']) {
  let t0 = null;
  $(id).addEventListener('touchstart', e => { t0 = narrow() && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
  $(id).addEventListener('touchend', e => {
    if (!t0 || S.dragging) { t0 = null; return; }
    const t = e.changedTouches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y; t0 = null;
    if (dx > 70 && dx > Math.abs(dy) * 2) setDrawer(null); // 往右滑＝收起來
  }, { passive: true });
}

// ───────── 導覽 ─────────
function step(n) {
  if (S.mode === 'month') { S.base = shiftMonth(S.view, n); S.view = S.base; S.extra = 1; }
  else S.view = shift(S.view, n);
  render(); scrollTo(0, 0); gPullSoon();
}
// 月覽往下捲：接著顯示下個月，標題跟著換
let scT = 0;
addEventListener('scroll', () => {
  if (S.mode !== 'month' || scT || S.dragging) return;
  scT = requestAnimationFrame(() => {
    scT = 0;
    const hb = document.querySelector('header').getBoundingClientRect().bottom + 30;
    const els = document.querySelectorAll('.week');
    for (const el of els) {
      if (el.getBoundingClientRect().bottom > hb) {
        const ds = shift(el.dataset.ws, 3);
        const m = ds.slice(0, 8) + '01';
        if (S.view.slice(0, 7) !== m.slice(0, 7)) { S.view = m; setTitleMonth(m); gPullSoon(); }
        break;
      }
    }
    const docH = document.documentElement.scrollHeight;
    if (innerHeight + scrollY > docH - 900 && S.extra < 24) { S.extra++; render(); gPullSoon(); }
  });
}, { passive: true });
let swp = null;
$('grid').addEventListener('touchstart', e => { if (narrow() && e.touches.length === 1) swp = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
$('grid').addEventListener('touchend', e => {
  if (!swp || S.dragging) { swp = null; return; }
  const t = e.changedTouches[0], dx = t.clientX - swp.x, dy = t.clientY - swp.y; swp = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
}, { passive: true });
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('goToday').onclick = () => { S.drawer = null; S.view = todayStr(); S.base = S.view.slice(0, 8) + '01'; S.extra = 1; render(); scrollTo(0, 0); scrollToToday(); };
$('mMonth').onclick = () => { S.mode = 'month'; S.base = S.view.slice(0, 8) + '01'; S.extra = 1; render(); scrollTo(0, 0); };
$('mDay').onclick = () => { S.mode = 'day'; if (S.view.slice(0, 7) !== todayStr().slice(0, 7)) S.view = S.view; render(); };
$('moveLate').onclick = () => {
  const td = todayStr();
  const was = tasks().filter(x => x.date && x.date < td && !x.done && x.kind !== 'event').map(x => ({ ...x }));
  was.forEach(x => put({ ...x, date: td }));
  toast('逾期事項都移到今天了', '復原', () => was.forEach(x => put(x)));
};
function scrollToToday() {
  if (S.mode === 'month' && narrow()) [...document.querySelectorAll('.week')].find(w => w.dataset.ws <= todayStr() && shift(w.dataset.ws, 6) >= todayStr())?.scrollIntoView({ block: 'nearest' });
  else if (S.mode === 'day') document.querySelector('.now')?.closest('.hr')?.scrollIntoView({ block: 'center' });
}
let lastDay = todayStr();
setInterval(() => { const t = todayStr(); if (t !== lastDay) { if (S.view === lastDay) S.view = t; lastDay = t; } render(); }, 60000);

// ───────── 拖曳：滑鼠直接拖；手機按住 0.3 秒再拖 ─────────
let drag = null, press = null, raf = 0;
function beginDrag(el, x, y) {
  const r = el.getBoundingClientRect();
  const g = el.cloneNode(true);
  g.classList.add('ghost'); g.style.width = Math.max(r.width, 160) + 'px';
  if (g.classList.contains('it')) g.style.background = 'var(--surface)';
  document.body.append(g);
  el.classList.add('lifting');
  drag = { id: el.dataset.id, g, el, dx: Math.min(x - r.left, 40), dy: y - r.top, x, y, x0: x, target: null };
  // 手機：縮小、浮在手指上方，才看得到要放到哪一天
  if (narrow()) { g.style.width = '170px'; drag.dy = g.offsetHeight + 16; }
  S.dragging = true;
  document.body.classList.add('dragging');
  try { navigator.vibrate?.(12); } catch {}
  moveDrag(x, y);
  raf = requestAnimationFrame(autoScroll);
}
function clearOver() { document.querySelectorAll('.ins-a,.ins-b').forEach(el => el.classList.remove('ins-a', 'ins-b')); document.querySelectorAll('.over').forEach(el => { el.classList.remove('over', 'half-a', 'half-b'); el.querySelector('.drophint')?.remove(); }); }
// 收件匣裡拖到兩個大項之間：顯示一條線，放開就排到那裡。回傳 true＝已處理；false＝照舊（放進那個大項底下）
function insertAt(el, y) {
  const it = S.items.get(drag.id), zone = el.closest('.zone'), grps = [...zone.querySelectorAll(':scope > .grp')];
  if (!it || !grps.length) return false;
  const nestable = !kidsOf(it.id).length;
  if (el.dataset.drop === 's' && nestable) return false; // 子工作放進「可以先做／後做」
  const i = grps.findIndex(g => y <= g.getBoundingClientRect().bottom), g = grps[i < 0 ? grps.length - 1 : i];
  if (g.dataset.g === it.id) return true; // 還在自己身上：放開不動
  const r = g.getBoundingClientRect(), kids = !!g.querySelector(':scope > .kids');
  let after = y > r.top + r.height / 2;
  if (el.dataset.drop === 'k' && nestable) {
    const c = el.getBoundingClientRect(), f = (y - c.top) / c.height;
    if (f > .28 && (f < .72 || kids)) return false; // 卡片中間：變成它的子工作
    after = f >= .72;
  } else if (it.parentId === g.dataset.g && y <= r.bottom) return true; // 還在自己的大項裡
  const nx = after ? g.nextElementSibling : g;
  g.classList.add(after ? 'ins-a' : 'ins-b');
  if (nx?.dataset.g === it.id || (after ? nx : g.previousElementSibling)?.dataset.g === it.id) return true; // 本來就在這裡
  drag.target = { type: 'p', p: zone.dataset.p, ord: true, before: nx?.dataset.g || null, ids: grps.map(q => q.dataset.g).filter(q => q !== it.id), own: !!drag.el.closest('#projList') };
  return true;
}
// 排到 before 前面（null＝最後）。兩個號碼之間塞不下時，整個專案重新編號
function placeRank(n, t) {
  const L = t.ids.map(q => S.items.get(q)).filter(Boolean), i = t.before ? L.findIndex(q => q.id === t.before) : L.length;
  const a = L[i - 1] && rankOf(L[i - 1]), b = L[i] && rankOf(L[i]);
  n.rank = a == null ? (b ?? 0) - 1000 : b == null ? a + 1000 : (a + b) / 2;
  if (a != null && b != null && !(n.rank > a && n.rank < b)) {
    const base = rankOf(L[0]); L.splice(i, 0, n);
    const moved = L.filter(q => q !== n).map(q => ({ ...q }));
    L.forEach((q, k) => { if (q === n) n.rank = base + k * 1000; else put({ ...q, rank: base + k * 1000 }, true); });
    return moved;
  }
  return [];
}
function moveDrag(x, y) {
  drag.x = x; drag.y = y;
  if (narrow() && S.drawer && drag.x0 - x > 40) document.body.classList.add('dwAway'); // 往左拖出來：面板讓開，露出月曆
  drag.g.style.transform = `translate(${x - drag.dx}px,${y - drag.dy}px)`;
  const el = document.elementFromPoint(x, y)?.closest('[data-drop]');
  clearOver(); drag.target = null;
  if (!el) return;
  if (el.closest('.zone') && insertAt(el, y)) return;
  el.classList.add('over');
  const k = el.dataset.drop;
  if (k === 'h') {
    const r = el.getBoundingClientRect();
    const half = y > r.top + r.height / 2 ? 30 : 0;
    el.classList.add(half ? 'half-b' : 'half-a');
    const hint = document.createElement('span');
    hint.className = 'drophint num'; hint.textContent = pad(el.dataset.h) + ':' + pad(half);
    el.append(hint);
    drag.target = { type: 'h', h: +el.dataset.h, m: half };
  } else if (k === 'd') drag.target = { type: 'd', d: el.dataset.d };
  else if (k === 'w') {
    const r = el.getBoundingClientRect(), col = Math.max(0, Math.min(6, Math.floor((x - r.left) / r.width * 7)));
    el.classList.remove('over');
    el.querySelector(`.cell[data-col="${col}"]`)?.classList.add('over');
    drag.target = { type: 'd', d: shift(el.dataset.ws, col) };
  }
  else if (k === 'p') drag.target = { type: 'p', p: el.dataset.p };
  else if (k === 's') drag.target = { type: 's', k: el.dataset.k, later: !!el.dataset.later };
  else if (k === 'k') { if (el.dataset.k === drag.id) { el.classList.remove('over'); drag.target = null; const z = el.parentElement.closest('[data-drop]'); if (z) { z.classList.add('over'); drag.target = { type: 'p', p: z.dataset.p }; } } else drag.target = { type: 'k', k: el.dataset.k }; }
  else drag.target = { type: k };
}
function autoScroll() {
  if (!drag) return;
  const top = narrow() ? 200 : 180, H = innerHeight;
  let dy = 0;
  if (drag.y < top) dy = -Math.ceil((top - drag.y) / 6);
  else if (drag.y > H - 70) dy = Math.ceil((drag.y - (H - 70)) / 6);
  if (dy) {
    const open = narrow() && S.drawer && !document.body.classList.contains('dwAway');
    const pane = $(open && S.drawer === 'day' ? 'dayPane' : 'inboxPane'), r = pane.getBoundingClientRect();
    const inPane = (!narrow() || open) && drag.x >= r.left && drag.x <= r.right;
    (inPane ? pane : document.scrollingElement).scrollBy(0, dy);
    moveDrag(drag.x, drag.y);
  }
  raf = requestAnimationFrame(autoScroll);
}
function endDrag(cancel) {
  if (!drag) return;
  cancelAnimationFrame(raf);
  const { id, target, g, el } = drag;
  g.remove(); el.classList.remove('lifting'); clearOver();
  document.body.classList.remove('dragging');
  drag = null; S.dragging = false;
  if (document.body.classList.contains('dwAway')) { document.body.classList.remove('dwAway'); if (!cancel && target) S.drawer = null; }
  justDragged = true; setTimeout(() => { justDragged = false; }, 400);
  if (!cancel && target) applyDrop(id, target); else render();
}
function applyDrop(id, t) {
  const it = S.items.get(id);
  if (!it) return render();
  const was = { ...it }, n = { ...it };
  if (t.type === 'h') {
    const s = t.h * 60 + t.m;
    const dur = it.start && it.end ? toMin(it.end) - toMin(it.start) : (it.kind === 'event' ? 60 : 0);
    n.date = S.view; n.start = fromMin(s); n.end = dur > 0 ? fromMin(Math.min(s + dur, 23 * 60 + 59)) : null;
  } else if (t.type === 'd') { if (n.endDate) n.endDate = shift(n.endDate, Math.round((parseYmd(t.d) - parseYmd(n.date)) / 864e5)); n.date = t.d; }
  else if (t.type === 'allday') { n.date = S.view; n.start = n.end = null; }
  else if (t.type === 'p' && t.ord && t.own && !it.parentId && projOf(it.projectId).id === t.p) {
    // 同一個專案裡調整順序：日期和其他都不動
    const others = placeRank(n, t); put(n);
    toast('已調整順序', '復原', () => { others.forEach(q => put(q, true)); put(was); }); return;
  }
  else if (t.type === 'p') {
    if (t.ord) placeRank(n, t); else n.rank = null;
    if (n.projectId === t.p) { if (!n.parentId) n.date = n.start = n.end = n.endDate = null; n.parentId = null; }
    else {
      // 換專案：日期留著，子工作一起搬
      n.parentId = null; n.projectId = t.p;
      const kids = kidsOf(id).map(k => ({ ...k }));
      if (kids.length) {
        put(n, true); kids.forEach(k => put({ ...k, projectId: t.p }, true)); saveLocal(); render();
        toast(`移到「${projOf(t.p).name}」（含 ${kids.length} 項子工作）`, '復原', () => { put(was, true); kids.forEach(k => put(k, true)); saveLocal(); render(); });
        return;
      }
    }
  }
  else if (t.type === 's' && it.parentId === t.k) {
    // 同一個大項裡換邊：日期不動
    if (!!it.later === t.later) return render();
    put({ ...it, later: t.later }); toast(`移到「${t.later ? '後做' : '可以先做'}」`, '復原', () => put(was)); return;
  }
  else if (t.type === 'k' || t.type === 's') {
    const par = S.items.get(t.k);
    if (!par || par.id === id || kidsOf(id).length || par.parentId) return render();
    n.parentId = par.id; n.projectId = par.projectId; n.later = t.type === 's' ? t.later : it.parentId === par.id && !!it.later; n.date = n.start = n.end = null;
    put(n); toast(`放到「${par.title}」底下${t.type === 's' ? `的「${t.later ? '後做' : '可以先做'}」` : ''}`, '復原', () => put(was)); return;
  }
  else return render();
  if (!t.ord && n.date === was.date && n.start === was.start && n.projectId === was.projectId && n.parentId === was.parentId && n.endDate === was.endDate) return render();
  put(n);
  toast(n.projectId !== was.projectId || !n.date ? `移到「${projOf(n.projectId).name}」` : `移到 ${short(n.date)}${n.start ? ' ' + n.start : ''}`, '復原', () => put(was));
}
document.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  const c = e.target.closest('.drag');
  if (!c || e.target.closest('button,.rsz')) return;
  press = { c, x: e.clientX, y: e.clientY };
});
// 桌機月曆：拖行程右邊邊緣，拉長／縮短天數（可復原）
let rz = null;
document.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  const h = e.target.closest('.week .rsz'); if (!h) return;
  const it = S.items.get(h.closest('[data-id]')?.dataset.id); if (!it || !it.date) return;
  e.preventDefault(); e.stopPropagation();
  rz = { it: { ...it }, b: it.endDate || it.date };
  document.body.classList.add('resizing'); selMark(it.date, rz.b);
}, true);
document.addEventListener('pointermove', e => {
  if (!rz) return;
  let d = cellDate(e.clientX, e.clientY); if (!d) return;
  if (d < rz.it.date) d = rz.it.date;
  if (d !== rz.b) { rz.b = d; selMark(rz.it.date, d); }
}, true);
document.addEventListener('pointerup', e => {
  if (!rz) return;
  const { it, b } = rz; rz = null;
  document.body.classList.remove('resizing'); selMark();
  justDragged = true; setTimeout(() => { justDragged = false; }, 400);
  const end = b > it.date ? b : null;
  if ((it.endDate || null) === end) return;
  put({ ...it, endDate: end });
  toast(end ? `改成 ${short(it.date)}–${short(end)}` : `改成只有 ${short(it.date)} 一天`, '復原', () => put(it));
}, true);
document.addEventListener('pointermove', e => {
  if (e.pointerType !== 'mouse') return;
  if (drag) { moveDrag(e.clientX, e.clientY); return; }
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) { beginDrag(press.c, e.clientX, e.clientY); press = null; }
});
document.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') return; press = null; if (drag) endDrag(false); });
let lp = null;
document.addEventListener('touchstart', e => {
  if (e.touches.length !== 1) return;
  const c = e.target.closest('.drag');
  if (!c || e.target.closest('button')) return;
  const t = e.touches[0];
  lp = { c, x: t.clientX, y: t.clientY, timer: setTimeout(() => { if (lp) beginDrag(lp.c, lp.x, lp.y); }, 300) };
}, { passive: true });
document.addEventListener('touchmove', e => {
  const t = e.touches[0];
  if (drag) { e.preventDefault(); moveDrag(t.clientX, t.clientY); return; }
  if (lp && Math.hypot(t.clientX - lp.x, t.clientY - lp.y) > 10) { clearTimeout(lp.timer); lp = null; }
}, { passive: false });
document.addEventListener('touchend', e => {
  if (lp) { clearTimeout(lp.timer); lp = null; }
  if (drag) { e.preventDefault(); endDrag(false); }
});
document.addEventListener('touchcancel', () => { if (lp) { clearTimeout(lp.timer); lp = null; } if (drag) endDrag(true); });
document.addEventListener('contextmenu', e => { if (e.target.closest('.drag') && (drag || lp)) e.preventDefault(); });

// ───────── 專案 ─────────
function newProject(name) {
  const n = projects().length;
  const p = { id: 'p-' + uid(), kind: 'project', name: name || '新專案', color: PALETTE[n % PALETTE.length], order: n, source: 'local' };
  put(p);
  return p;
}
function renderSettings() {
  $('projEdit').innerHTML = projects().map((p, i, all) => `<div class="prow" data-proj="${esc(p.id)}">
    <span class="pord"><button class="ib2" data-pmove="-1" aria-label="「${esc(p.name)}」往上" ${i === 0 ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg></button><button class="ib2" data-pmove="1" aria-label="「${esc(p.name)}」往下" ${i === all.length - 1 ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button></span>
    <input type="color" value="${okColor(p.color)}" aria-label="顏色">
    <label class="pname" data-v="${esc(p.name)}"><textarea rows="1" aria-label="專案名稱（可直接修改）" title="點一下就能改名" enterkeyhint="done">${esc(p.name)}</textarea><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></label>
    <label class="pshow"><input type="checkbox" ${S.hidden.has(p.id) ? '' : 'checked'}> 顯示</label>
    ${p.id === 'p-todo' ? '' : `<select class="pmerge" aria-label="把「${esc(p.name)}」併入別的專案"><option value="">併入…</option>${projects().filter(q => q.id !== p.id).map(q => `<option value="${esc(q.id)}">${esc(q.name)}</option>`).join('')}</select>`}
    ${p.id === 'p-todo' ? '<span class="pdx" title="預設專案不能刪"></span>' : `<button class="pdx" data-pdelete aria-label="刪除專案「${esc(p.name)}」" title="刪除專案"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>`}
    <div class="pask" hidden></div></div>`).join('');
  $('defProj').innerHTML = projects().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('defProj').value = projOf(S.defProj).id;
  renderDesk(); renderG();
  $('mailMsg').textContent = mailMsg || (mailUrl() ? '已設定' : '還沒設定'); $('mailIn').placeholder = mailUrl() ? '已設定，要更換再貼新的' : '貼上收件網址';
}
const saveProj = (id, patch) => { const p = projects().find(x => x.id === id); if (p) put({ ...p, ...patch }); };
$('projEdit').addEventListener('click', e => {
  const row = e.target.closest('[data-proj]');
  if (e.target.closest('[data-pdelete]')) {
    const id = row.dataset.proj, p = projects().find(x => x.id === id); if (!p) return;
    const n = [...S.items.values()].filter(x => x.kind !== 'project' && x.kind !== 'note' && x.projectId === id && x.source !== 'gcal').length;
    const nn = notes().filter(x => x.projectId === id).length;
    const ask = row.querySelector('.pask'); ask.hidden = false;
    ask.innerHTML = `<span>刪除「${esc(p.name)}」？${p.source === 'gcal' ? '（只從 App 移除，Google 上的日曆和行程不會動）' : ''}${nn ? `（${nn} 則筆記會移到「要做的事情」）` : ''}</span>` +
      (n ? `<button class="btn" data-pdo="move">${n} 項待辦移到「要做的事情」</button><button class="btn danger" data-pdo="all">連 ${n} 項待辦一起刪</button>` : `<button class="btn danger" data-pdo="all">刪除</button>`) +
      `<button class="btn" data-pdo="no">取消</button>`;
    return;
  }
  const act = e.target.closest('[data-pdo]');
  if (act) { const m = act.dataset.pdo; if (m !== 'no') deleteProject(row.dataset.proj, m); else renderSettings(); return; }
  const b = e.target.closest('[data-pmove]'); if (!b) return;
  const id = b.closest('[data-proj]').dataset.proj, dir = +b.dataset.pmove;
  const list = projects(), i = list.findIndex(p => p.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  const before = list.map(p => ({ ...p }));
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((p, k) => { if (p.order !== k) put({ ...p, order: k }, true); });
  saveLocal(); render(); renderSettings();
  document.querySelector(`#projEdit [data-proj="${CSS.escape(id)}"] [data-pmove="${dir}"]`)?.focus();
  toast('已調整專案順序', '復原', () => { before.forEach(p => put(p, true)); saveLocal(); render(); if (!$('settings').hidden) renderSettings(); });
});
$('projEdit').addEventListener('change', e => {
  const row = e.target.closest('[data-proj]'); if (!row) return;
  const id = row.dataset.proj;
  if (e.target.classList.contains('pmerge')) { if (e.target.value) mergeProject(id, e.target.value); renderSettings(); return; }
  if (e.target.type === 'color') saveProj(id, { color: e.target.value });
  else if (e.target.type === 'textarea') { const n = e.target.value.replace(/\s+/g, ' ').trim(); if (n) saveProj(id, { name: n }); }
  else if (e.target.type === 'checkbox') { e.target.checked ? S.hidden.delete(id) : S.hidden.add(id); savePrefs(); render(); }
});
// 專案名稱的欄位跟著字數長高，名字永遠整個看得到；按 Enter 就是改好了
$('projEdit').addEventListener('input', e => { if (e.target.matches('.pname textarea')) e.target.parentElement.dataset.v = e.target.value; });
$('projEdit').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.target.matches('.pname textarea')) { e.preventDefault(); e.target.blur(); } });
$('addProj2').onclick = () => {
  newProject(); renderSettings();
  const inputs = $('projEdit').querySelectorAll('.pname textarea');
  inputs[inputs.length - 1]?.select();
};
$('addProj').onclick = () => { renderSettings(); $('settings').hidden = false; $('addProj2').click(); };
$('defProj').addEventListener('change', e => { S.defProj = e.target.value; savePrefs(); preview(); render(); });
$('setBtn').onclick = () => { renderSettings(); $('settings').hidden = false; };
$('sClose').onclick = () => closeSheet('settings');
$('settings').addEventListener('click', e => { if (e.target === $('settings')) closeSheet('settings'); });

// ───────── 匯入 Google Tasks（Google 匯出的 Tasks.json） ─────────
function importGoogle(data) {
    const lists = Array.isArray(data.items) ? data.items : Array.isArray(data) ? data : [];
    if (!lists.length) throw new Error('找不到清單');
    const existing = new Map();
    for (const x of S.items.values()) if (x.ext?.googleId) existing.set(x.ext.googleId, x);
    const cutoff = Date.now() - 60 * 864e5;
    let added = 0, updated = 0, skipped = 0, newLists = 0;
    for (const L of lists) {
      const name = String(L.title || '未命名清單').slice(0, 60);
      let p = projects().find(x => x.ext?.googleListId && x.ext.googleListId === L.id) || projects().find(x => x.name === name);
      if (!p && (name === 'My Tasks' || name === '我的工作' || name === '我的任務')) p = projOf('p-todo');
      if (!p) { p = newProject(name); p.source = 'google'; p.ext = { googleListId: L.id || null }; put(p, true); newLists++; }
      for (const t of (L.items || [])) {
        if (!t || !t.title || t.deleted) { skipped++; continue; }
        const done = t.status === 'completed';
        if (done && Date.parse(t.completed || t.updated || 0) < cutoff) { skipped++; continue; }
        const date = typeof t.due === 'string' ? t.due.slice(0, 10) : null;
        let start = null, end = null;
        const sch = Array.isArray(t.scheduled_time) ? t.scheduled_time[0] : null;
        if (sch?.start) { const sd = new Date(sch.start); if (!isNaN(sd)) { start = pad(sd.getHours()) + ':' + pad(sd.getMinutes()); } }
        if (sch?.end) { const ed = new Date(sch.end); if (!isNaN(ed)) end = pad(ed.getHours()) + ':' + pad(ed.getMinutes()); }
        if (start === '00:00' && (!end || end === '00:00')) { start = end = null; }
        const gid = t.id || (L.id + ':' + t.title + ':' + (t.due || ''));
        const old = existing.get(gid);
        const base = {
          kind: 'task', title: String(t.title).slice(0, 500), notes: String(t.notes || '').slice(0, 5000),
          projectId: p.id, date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : null, start, end,
          done, doneAt: done ? Date.parse(t.completed || t.updated) || Date.now() : null, source: 'google', ext: { googleId: gid, googleListId: L.id || null }
        };
        if (old) { put({ ...old, ...base, projectId: old.projectId, date: old.date ?? base.date, start: old.start ?? base.start, end: old.end ?? base.end }, true); updated++; }
        else { put({ id: 'g-' + uid(), ...base, createdAt: Date.parse(t.updated) || Date.now() }, true); added++; }
      }
    }
    saveLocal(); migrate(); render();
    return `新增 ${added} 項、更新 ${updated} 項${newLists ? `、建立 ${newLists} 個專案` : ''}${skipped ? `（略過 ${skipped} 項兩個月前已完成或空白的）` : ''}。`;
}
$('gImport').addEventListener('change', async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  const msg = $('gMsg');
  try {
    const r = importGoogle(JSON.parse(await f.text()));
    renderSettings(); msg.textContent = r;
    toast('Google Tasks 匯入完成');
  } catch (err) {
    console.warn(err);
    msg.textContent = '讀不懂這個檔案，請選 Google 匯出裡的 Tasks.json。';
  }
});

// ───────── Windows 桌面 App：安裝、全域快捷鍵 ─────────
const KEY = 'Alt+Shift+N';
let desk = null, keyState = null, keyOn = false, instState = null;
function drawIcon() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#0b5d63'; x.beginPath(); x.roundRect(8, 8, 240, 240, 56); x.fill();
  x.fillStyle = '#fbfbfa'; x.beginPath(); x.roundRect(56, 60, 144, 140, 16); x.fill();
  x.fillStyle = '#c8461a'; x.beginPath(); x.roundRect(56, 60, 144, 34, [16, 16, 0, 0]); x.fill();
  x.fillStyle = '#17181b'; x.font = '600 78px Inter, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(String(new Date().getDate()), 128, 152);
  return c.toDataURL('image/png');
}
async function regKey() {
  try {
    keyOn = await desk.globalShortcut.register(KEY, () => { desk.window.show().catch(() => {}); setTimeout(() => { cap.focus(); cap.select(); }, 60); });
  } catch (e) { console.warn(e); keyOn = false; }
  keyState = await desk.permissions.state('shortcuts').catch(() => keyState);
  renderDesk();
}
function renderDesk() {
  const box = $('deskBox');
  if (desk?.globalShortcut) {
    box.innerHTML = keyOn
      ? `電腦 App 已安裝。在任何畫面按 <b>${KEY}</b> 就會叫出輸入框（App 要開著，縮小也行）。`
      : keyState === 'denied' ? `全域快捷鍵被關掉了。<button class="sm" id="keyManage">打開權限設定</button>`
      : `電腦 App 已安裝。<button class="sm" id="keyOn">啟用全域快捷鍵 ${KEY}</button>`;
  } else if (instState === 'available' || instState === 'installed') {
    box.innerHTML = instState === 'installed' && desk?.install?.open
      ? `這台電腦已經裝好 App。<button class="sm" id="instOpen">打開 App</button>`
      : `Windows：裝成電腦 App 後有自己的視窗和圖示，還能用 <b>${KEY}</b> 在任何畫面快速新增。<button class="sm" id="inst">安裝成電腦 App</button>`;
  } else box.textContent = 'Windows：用 Edge 或 Chrome 打開這個網址，按網址列右邊的「安裝」圖示，就會變成電腦上的 App。';
  $('keyOn') && ($('keyOn').onclick = regKey);
  $('keyManage') && ($('keyManage').onclick = () => desk.permissions.manage().then(regKey).catch(() => {}));
  $('inst') && ($('inst').onclick = () => desk.install.request().then(s => { if (s === 'installed') instState = 'installed'; renderDesk(); }).catch(() => {}));
  $('instOpen') && ($('instOpen').onclick = () => desk.install.open().catch(() => {}));
}
async function initDesktop() {
  renderDesk(); return;
  desk = await c.use('desktop'); if (!desk) return;
  if (desk.app?.dock) desk.app.dock.setIcon(drawIcon()).catch(() => {});
  if (desk.globalShortcut && desk.permissions) {
    keyState = await desk.permissions.state('shortcuts').catch(() => null);
    if (keyState === 'granted') await regKey();
  } else if (desk.install) instState = await desk.install.state().catch(() => null);
  renderDesk();
}

// ───────── 語音輸入 ─────────
let dict = null, listening = false;
async function initDictation() {
  return;
  dict = await c.use('dictation'); if (!dict) return;
  $('mic').hidden = false;
  let base = '';
  dict.onPartial(({ text }) => { cap.value = (base + ' ' + text).trim(); preview(); });
  dict.onFinal(({ text }) => { base = (base + ' ' + text).trim(); cap.value = base; preview(); });
  dict.onState(({ state }) => { listening = state === 'listening'; $('mic').classList.toggle('on', listening); if (listening) base = cap.value.trim(); });
}
$('mic').onclick = () => {
  if (!dict) return;
  if (listening) { dict.stop().catch(() => {}); return; }
  dict.start().catch(e => { if (String(e?.code || e?.message || e).includes('not_granted')) $('mic').hidden = true; });
};


// ───────── Google 行事曆雙向同步（透過你的 Google Calendar 連接器） ─────────
const G = { mcp: null, cals: ls.get('cal.gCals', []), off: new Set(ls.get('cal.gOff', [])), target: ls.get('cal.gTarget', 'primary'), msg: '', busy: false, pulled: new Map(), ready: false };
// 直接呼叫 Google Calendar API；回傳的格式跟之前的連接器一樣，所以下面的同步程式不用改
const CAL = 'https://www.googleapis.com/calendar/v3';
const off = () => { const m = -new Date().getTimezoneOffset(), a = Math.abs(m); return (m >= 0 ? '+' : '-') + pad(Math.floor(a / 60)) + ':' + pad(a % 60); };
const rfc = t => /[zZ]|[+-]\d\d:\d\d$/.test(t) ? t : t + off();
const cid = c => encodeURIComponent(c || 'primary');
function evBody(i) {
  const b = {};
  if (i.summary != null) b.summary = i.summary;
  if (i.description != null) b.description = i.description;
  if (i.startTime) {
    if (i.allDay) { b.start = { date: i.startTime.slice(0, 10) }; b.end = { date: (i.endTime || i.startTime).slice(0, 10) }; }
    else { b.start = { dateTime: rfc(i.startTime) }; b.end = { dateTime: rfc(i.endTime || i.startTime) }; }
  }
  return b;
}
async function gcall(tool, i = {}) {
  if (tool === 'list_calendars') {
    const r = await gapi(`${CAL}/users/me/calendarList?maxResults=250`);
    const pr = (r?.items || []).find(c => c.primary && /@/.test(c.id)); if (pr) ls.set('g.hint', pr.id);
    return { calendars: (r?.items || []).map(c => ({ id: c.primary ? c.id : c.id, summary: c.summaryOverride || c.summary || c.id, primary: !!c.primary, ro: !/^(owner|writer)$/.test(c.accessRole || 'owner') })) };
  }
  if (tool === 'list_events') {
    const q = new URLSearchParams({ singleEvents: 'true', maxResults: String(Math.min(i.pageSize || 250, 2500)) });
    if (i.startTime) q.set('timeMin', rfc(i.startTime));
    if (i.endTime) q.set('timeMax', rfc(i.endTime));
    if (i.orderBy) q.set('orderBy', i.orderBy);
    if (i.pageToken) q.set('pageToken', i.pageToken);
    if (i.fullText) q.set('q', i.fullText);
    const r = await gapi(`${CAL}/calendars/${cid(i.calendarId)}/events?${q}`);
    return { events: r?.items || [], nextPageToken: r?.nextPageToken || null };
  }
  if (tool === 'create_event') return await gapi(`${CAL}/calendars/${cid(i.calendarId)}/events?sendUpdates=none`, { method: 'POST', body: JSON.stringify(evBody(i)) });
  if (tool === 'update_event') {
    // PATCH 只會蓋掉有給的欄位：整天改成有時間（或反過來）時要把舊的那種清掉，不然 Google 會說時間不對
    const b = evBody(i);
    for (const t of [b.start, b.end]) if (t) { if (t.date) t.dateTime = null; else t.date = null; }
    return await gapi(`${CAL}/calendars/${cid(i.calendarId)}/events/${encodeURIComponent(i.eventId)}?sendUpdates=none`, { method: 'PATCH', body: JSON.stringify(b) });
  }
  if (tool === 'delete_event') {
    try { return await gapi(`${CAL}/calendars/${cid(i.calendarId)}/events/${encodeURIComponent(i.eventId)}?sendUpdates=none`, { method: 'DELETE' }); }
    catch (e) { if (e.status === 404 || e.status === 410) return null; throw e; }
  }
  throw new Error('unknown ' + tool);
}

const errText = e => (e && (e.code || e.message)) || String(e);
let gT, gpT;
function gSoon() { clearTimeout(gT); gT = setTimeout(gPush, 1500); }
function gPullSoon() { clearTimeout(gpT); gpT = setTimeout(() => gPull(false), 800); }
function setG(m) { G.msg = m; if (!$('settings').hidden) renderG(); }
function monthRange() {
  const v = parseYmd(S.mode === 'month' && S.base ? S.base : S.view), first = new Date(v.getFullYear(), v.getMonth(), 1);
  const a = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay() - 7);
  const b = new Date(first.getFullYear(), first.getMonth() + 1 + (S.mode === 'month' ? S.extra : 0), 14);
  return [ymd(a), ymd(b)];
}
function evDate(x) {
  if (x.start?.date) {
    const s = x.start.date, e = x.end?.date ? shift(x.end.date, -1) : s;
    return { date: s, endDate: e > s ? e : null, start: null, end: null };
  }
  const sd = new Date(x.start?.dateTime), ed = new Date(x.end?.dateTime || x.start?.dateTime);
  if (isNaN(sd)) return null;
  const s = ymd(sd), e = ymd(new Date(Math.max(sd.getTime(), ed.getTime() - 1)));
  return { date: s, endDate: e > s ? e : null, start: pad(sd.getHours()) + ':' + pad(sd.getMinutes()), end: e === s && !isNaN(ed) ? pad(ed.getHours()) + ':' + pad(ed.getMinutes()) : null };
}
const gceId = id => 'gce-' + String(id).replace(/[^A-Za-z0-9_\-.~:@+]/g, '').slice(0, 150);
const hashId = t => { let h = 5381; for (const ch of String(t)) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0; return h.toString(36); };
const calRemoved = cid => [...S.items.values()].some(x => x.kind === 'project' && x.removed && x.ext?.gcalCalId === cid);
function calProject(c, i) {
  let p = projects().find(x => x.ext?.gcalCalId === c.id);
  if (!p) {
    const name = String(c.summary || '日曆').replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '').trim().slice(0, 40) || '日曆';
    p = { id: 'gc-' + hashId(c.id), kind: 'project', name, color: c.id === 'primary' || /@gmail\.com$/.test(c.id) ? '#4a8fcf' : PALETTE[(projects().length) % PALETTE.length], order: 100 + i, source: 'gcal', ext: { gcalCalId: c.id } };
    put(p, true, true);
  }
  return p;
}
// Google「收件匣」日曆＝手機捷徑「記一下」的中轉信箱：讀進來、解析、刪掉
const isInboxCal = c => /^\s*(收件匣|收件夾|記一下)\s*$/.test(c.summary || '');
let inboxBusy = false;
async function gInbox() {
  const c = G.cals.find(isInboxCal);
  if (!G.mcp || !c || inboxBusy) return;
  inboxBusy = true;
  try {
    const done = new Set(ls.get('cal.gInDone', []));
    const r = await gcall('list_events', { calendarId: c.id, startTime: shift(todayStr(), -60) + 'T00:00:00', endTime: shift(todayStr(), 3) + 'T00:00:00', pageSize: 250 });
    let n = 0, last = null;
    for (const ev of (r?.events || [])) {
      if (!ev?.id || ev.status === 'cancelled') continue;
      if (!done.has(ev.id)) {
        const text = String(ev.summary || '').trim();
        if (text) {
          const d = evDate(ev)?.date || todayStr();
          const now = d === todayStr() ? new Date() : new Date(d + 'T12:00:00');
          const p = parseInput(text, now);
          const it = { id: uid(), kind: kindOf(p), title: p.title || text, notes: String(ev.description || '').replace(/<[^>]+>/g, ' ').trim().slice(0, 3000),
            projectId: p.proj.id, date: p.date, start: p.start, end: p.end, done: false, doneAt: null, source: 'quick', ext: null, createdAt: Date.now() };
          put(it); n++; last = it;
        }
        done.add(ev.id); ls.set('cal.gInDone', [...done].slice(-300));
      }
      try { await gcall('delete_event', { eventId: ev.id, calendarId: c.id, notificationLevel: 'NONE' }); } catch (e) { console.warn('收件匣刪除失敗', e); }
    }
    if (n) { saveLocal(); render(); toast(n === 1 ? `從手機記下：${last.title}（${last.date ? '排到 ' + short(last.date) + (last.start ? ' ' + last.start : '') : '放進「' + projOf(last.projectId).name + '」'}）` : `從手機收進 ${n} 件事`, '看一下', () => { if (last.date) { S.view = last.date; S.mode = 'month'; S.base = last.date.slice(0, 8) + '01'; render(); } }); gPush(); }
  } catch (e) { console.warn('讀取收件匣失敗', e); }
  finally { inboxBusy = false; }
}
// 「記一下」和 LINE 的收件箱：Eden 自己的記事程式先保管訊息，App 直接去收，不經過 Google 日曆。
// 網址裡有密碼，只存在同步資料裡，不寫在程式裡
const MAIL = 'cfg-mail';
const mailUrl = () => S.items.get(MAIL)?.url || '';
const mailOk = u => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec\?key=[\w-]{16,}$/.test(u);
let mailBusy = false, mailMsg = '';
async function mailCall(a, extra = '') {
  const r = await fetch(mailUrl() + '&a=' + a + extra, { signal: AbortSignal.timeout(30000), cache: 'no-store' });
  const j = await r.json(); if (!j?.ok) throw new Error(j?.error || '收件箱沒有回應'); return j;
}
async function mailCheck() {
  if (mailBusy || !mailUrl() || !authOk() || !navigator.onLine) return;
  mailBusy = true;
  try {
    const got = (await mailCall('list')).items || [], ids = []; let n = 0, last = null;
    for (const m of got) {
      if (!m?.id) continue;
      // 編號固定：兩台同時收到也只會變成同一筆
      const id = 'cap-' + String(m.id).replace(/[^\w-]/g, ''); ids.push(m.id);
      const text = String(m.text || '').trim();
      if (!text || S.items.has(id) || S.tomb.has(id)) continue;
      const [first, ...rest] = text.split('\n'), p = parseInput(first.trim(), new Date(+m.at || Date.now()));
      last = { id, kind: kindOf(p), title: p.title || first.trim(), notes: rest.join('\n').trim().slice(0, 3000), projectId: p.proj.id, date: p.date, start: p.start, end: p.end,
        done: false, doneAt: null, source: 'quick', ext: null, createdAt: +m.at || Date.now() };
      put(last); n++;
    }
    if (n) toast(n === 1 ? `從手機記下：${last.title}（${last.date ? '排到 ' + short(last.date) + (last.start ? ' ' + last.start : '') : '放進「' + projOf(last.projectId).name + '」'}）` : `從手機收進 ${n} 件事`, '看一下', () => { if (last.date) { S.view = last.date; S.mode = 'month'; S.base = last.date.slice(0, 8) + '01'; render(); } });
    // 存到雲端之後才請收件箱刪掉；還沒存好就留著，下次再說
    if (ids.length) {
      if (S.dirty) await driveSync();
      if (!S.dirty && !D.busy && S.sync === 'cloud') await mailCall('ack', '&ids=' + encodeURIComponent(ids.join(',')));
    }
    mailMsg = '已連上，' + new Date().toTimeString().slice(0, 5) + ' 收過';
  } catch (e) { console.warn('收件箱讀取失敗', e.message); mailMsg = '連不上收件箱，稍後再試'; }
  finally { mailBusy = false; if (!$('settings').hidden) $('mailMsg').textContent = mailMsg; }
}
$('mailSave').addEventListener('click', () => {
  const u = $('mailIn').value.trim();
  if (u && !mailOk(u)) { $('mailMsg').textContent = '這個網址不對，請整串複製（開頭是 https://script.google.com，裡面有 key=）'; return; }
  const was = S.items.get(MAIL);
  put({ id: MAIL, kind: 'settings', url: u }, true, true); saveLocal(); $('mailIn').value = '';
  mailMsg = u ? '已儲存，正在試收…' : '已停用'; $('mailMsg').textContent = mailMsg;
  toast(u ? '收件網址已儲存' : '收件箱已停用', '復原', () => { put({ id: MAIL, kind: 'settings', url: was?.url || '' }, true, true); saveLocal(); });
  mailCheck();
});
async function gPull(force) {
  if (!G.mcp || G.busy) return;
  const [a, b] = monthRange();
  const key = a + b;
  if (G.cals.length) gInbox();
  if (!force && Date.now() - (G.pulled.get(key) || 0) < 45000) return;
  G.busy = true; setG('正在讀取 Google 行事曆…');
  try {
    if (!G.cals.length || force) {
      const r = await gcall('list_calendars', { pageSize: 250 });
      G.cals = (r?.calendars || []).map(c => ({ id: c.id, summary: c.summary || c.id, primary: /@gmail\.com$|^primary$/.test(c.id), ro: !!c.ro }));
      if (!ls.get('cal.gOffSet', false)) { G.cals.filter(c => /辦公日曆/.test(c.summary)).forEach(c => G.off.add(c.id)); ls.set('cal.gOff', [...G.off]); ls.set('cal.gOffSet', true); }
      ls.set('cal.gCals', G.cals);
    }
    const byG = new Map();
    for (const x of S.items.values()) if (x.ext?.gcalId) byG.set(x.ext.gcalId, x);
    let n = 0;
    const bad = [];
    for (const [i, c] of G.cals.entries()) {
     try {
      if (G.off.has(c.id) || isInboxCal(c) || calRemoved(c.id) || (ownCals() && !c.ro && !(liveCals().includes(c.id) && ownCals().includes(c.id)))) continue;
      if (ownCals() && !c.ro) { n += await gLive(c, a, b); continue; }
      const proj = calProject(c, i);
      const seen = new Set();
      let token = null, pages = 0;
      do {
        const r = await gcall('list_events', { calendarId: c.id, startTime: a + 'T00:00:00', endTime: b + 'T00:00:00', pageSize: 250, orderBy: 'startTime', ...(token ? { pageToken: token } : {}) });
        for (const ev of (r?.events || [])) {
          if (!ev?.id || ev.status === 'cancelled') continue;
          seen.add(ev.id);
          const d = evDate(ev); if (!d) continue;
          const was = byG.get(ev.id), old = was && (S.items.get(was.id) || was);
          if (old && old.source !== 'gcal') continue; // 這是 App 自己備份上去的，不重複
          if (old?.gNeed) continue; // 本機還有沒推上去的修改
          const nx = { ...(old || { id: gceId(ev.id), createdAt: Date.now() }),
            kind: 'event', title: String(ev.summary || '（無標題）').slice(0, 300), notes: String(ev.description || '').replace(/<[^>]+>/g, ' ').slice(0, 3000),
            projectId: proj.id, ...d, done: false, source: 'gcal', ext: { gcalId: ev.id, gcalCal: c.id } };
          if (!old || G_FIELDS.some(f => (old[f] ?? null) !== (nx[f] ?? null))) { put(nx, true, true); n++; }
        }
        token = r?.nextPageToken || null;
      } while (token && ++pages < 5);
      for (const x of [...S.items.values()]) {
        if (x.source === 'gcal' && x.ext?.gcalCal === c.id && !x.gNeed && x.date >= a && x.date < b && !seen.has(x.ext.gcalId)) { del(x.id, true); n++; }
      }
     } catch (e) { if (e.status === 401) throw e; console.warn('讀不到日曆', c.summary, e); bad.push(c.summary); } // 一個日曆讀不到，其他的照讀
    }
    if (!bad.length) G.pulled.set(key, Date.now());
    dropCopies();
    saveLocal(); render();
    setTimeout(gInbox, 0);
    setG(`已同步，${new Date().toTimeString().slice(0, 5)} 更新${n ? `（${n} 項有變動）` : ''}${bad.length ? `；這些日曆讀不到，稍後再試：${bad.join('、')}` : ''}`);
  } catch (e) {
    console.warn('讀取 Google 行事曆失敗', e);
    setG(e.status === 401 ? '需要重新登入 Google。' : '讀取 Google 行事曆失敗：' + errText(e));
  } finally { G.busy = false; }
}
// 把 Google 日曆原有的行程全部搬進 App（每個日曆只搬一次）。第一次由電腦做：電腦上有修改的以電腦為準
let importing = false;
async function gImport() {
  if (!G.mcp || importing || (PHONE && !ownCals())) return;
  const had = ownCals(), todo = G.cals.filter(c => !c.ro && !isInboxCal(c) && !G.off.has(c.id) && !calRemoved(c.id) && !(had || []).includes(c.id));
  if (!todo.length) return;
  importing = true; setG('正在把 Google 的行程搬進 App…');
  try {
    const got = [];
    // 先全部讀完才動手，讀到一半失敗就整個下次再來
    for (const c of todo) {
      let token = null;
      do {
        const r = await gcall('list_events', { calendarId: c.id, startTime: '2000-01-01T00:00:00', endTime: shift(todayStr(), 730) + 'T00:00:00', pageSize: 2500, orderBy: 'startTime', ...(token ? { pageToken: token } : {}) });
        for (const ev of r?.events || []) got.push([c, ev]);
        token = r?.nextPageToken || null;
      } while (token);
    }
    const byG = new Map();
    for (const x of S.items.values()) if (x.ext?.gcalId) byG.set(x.ext.gcalId, x);
    const dead = new Set(ls.get('cal.gDel', []).map(q => q.id)), add = [];
    for (const [c, ev] of got) {
      if (!ev?.id || ev.status === 'cancelled' || dead.has(ev.id)) continue;
      const old = byG.get(ev.id);
      if (old && old.source !== 'gcal') continue; // 本來就是 App 的
      const d = evDate(ev); if (!d) continue;
      const base = { id: old?.id || gceId(ev.id), kind: 'event', done: false, createdAt: old?.createdAt || Date.now() };
      add.push(old?.gNeed ? { ...old, source: 'manual' } : { ...base, title: String(ev.summary || '（無標題）').slice(0, 300), notes: String(ev.description || '').replace(/<[^>]+>/g, ' ').slice(0, 3000),
        projectId: calProject(c, G.cals.indexOf(c)).id, ...d, source: 'manual', ext: { gcalId: ev.id, gcalCal: c.id, gUp: ev.updated || null } });
    }
    const now = Date.now(), keep = new Set(add.map(x => x.id));
    for (const x of S.items.values()) if (x.source === 'gcal' && x.kind !== 'project' && x.gNeed && !keep.has(x.id) && todo.some(c => c.id === x.ext?.gcalCal)) add.push({ ...x, source: 'manual' });
    // 存不下就不要搬，免得只存到一半
    const next = new Map(S.items); for (const x of add) next.set(x.id, { ...x, updatedAt: now });
    // 有別人在裡面新增過行程的日曆，就當作共用
    const me = ls.get('g.hint', ''), shared = todo.filter(c => !c.primary && got.some(([k, ev]) => k.id === c.id && ev.creator?.email && ev.creator.email !== me)).map(c => c.id);
    next.set(OWN, { id: OWN, kind: 'settings', cals: [...(had || []), ...todo.map(c => c.id)], live: [...liveCals(), ...shared], updatedAt: now });
    try { localStorage.setItem('cal.items', JSON.stringify([...next.values()])); }
    catch { saveLocal(); setG('行程太多，這台存不下，沒有搬。原本的都還在。'); return; }
    S.items = next; dropPulled(); S.dirty = true; saveLocal(); render(); driveSoon();
    setG(`已把 ${add.length} 項 Google 行程搬進 App`);
    toast(`已把 Google 的 ${add.length} 項行程搬進 App，之後手機和電腦直接同步`);
  } catch (e) { console.warn('搬 Google 行程失敗', e); setG('搬 Google 行程沒有完成，稍後會再試：' + errText(e)); }
  finally { importing = false; }
}
// 共用日曆：把 Google 那邊的變動收進 App 自己的資料。只在 Google 上真的改過（updated 變了）才套用，不會蓋掉 App 還沒抄過去的修改
const liveMiss = new Map();
async function gLive(c, a, b) {
  const evs = []; let token = null;
  do {
    const r = await gcall('list_events', { calendarId: c.id, startTime: a + 'T00:00:00', endTime: b + 'T00:00:00', pageSize: 2500, orderBy: 'startTime', ...(token ? { pageToken: token } : {}) });
    evs.push(...(r?.events || [])); token = r?.nextPageToken || null;
  } while (token);
  const byG = new Map(); let n = 0;
  for (const x of S.items.values()) if (x.ext?.gcalId && (!byG.has(x.ext.gcalId) || !x.id.startsWith('gce-'))) byG.set(x.ext.gcalId, x);
  // 同一個 Google 行程有兩筆時，留 App 自己新增的那筆
  for (const x of [...S.items.values()]) if (x.id.startsWith('gce-') && x.ext?.gcalId && byG.get(x.ext.gcalId).id !== x.id) { S.items.delete(x.id); S.tomb.set(x.id, Date.now()); S.dirty = true; driveSoon(); n++; }
  const dead = new Set(ls.get('cal.gDel', []).map(q => q.id)), seen = new Set();
  for (const ev of evs) {
    if (!ev?.id || ev.status === 'cancelled') continue;
    seen.add(ev.id); liveMiss.delete(ev.id);
    const old = byG.get(ev.id), d = evDate(ev); if (!d || dead.has(ev.id)) continue;
    const f = { title: String(ev.summary || '（無標題）').slice(0, 300), notes: String(ev.description || '').replace(/<[^>]+>/g, ' ').slice(0, 3000), ...d };
    if (!old) {
      // 剛建立的可能是另一台抄過去的，等同步完再看；在 App 刪掉的不再長回來
      if (S.tomb.has(gceId(ev.id)) || Date.now() - Date.parse(ev.created || 0) < 3 * 60000) continue;
      put({ id: gceId(ev.id), kind: 'event', done: false, createdAt: Date.now(), ...f, projectId: calProject(c, G.cals.indexOf(c)).id, source: 'manual', ext: { gcalId: ev.id, gcalCal: c.id, gUp: ev.updated || null } }, true, true); n++;
    } else if (!old.gNeed && old.kind === 'event' && !old.parentId && ev.updated && old.ext.gUp !== ev.updated) {
      const known = !!old.ext.gUp && Date.parse(ev.updated) > Date.parse(old.ext.gUp), diff = known && Object.keys(f).some(k => (old[k] || null) !== (f[k] || null));
      if (!diff && known) continue;
      const at = old.updatedAt || 0;
      if (!known && old.ext.gUp) continue;
      put({ ...old, ...(diff ? f : {}), ext: { ...old.ext, gUp: ev.updated } }, true, true);
      if (diff) n++; else S.items.get(old.id).updatedAt = at + 1;
    }
  }
  // Google 上不見的：直接問那一筆，而且隔幾分鐘、同步過後還是沒有，才當作對方刪掉
  for (const x of [...S.items.values()]) {
    const g = x.ext?.gcalId;
    if (!g || x.source === 'gcal' || x.ext.gcalCal !== c.id || !x.ext.gUp || x.gNeed || x.kind !== 'event' || !(x.date >= a && x.date < b) || seen.has(g)) continue;
    let gone = false;
    try { gone = (await gapi(`${CAL}/calendars/${cid(c.id)}/events/${encodeURIComponent(g)}`))?.status === 'cancelled'; }
    catch (e) { if (e.status !== 404 && e.status !== 410) throw e; gone = true; }
    const cur = S.items.get(x.id);
    if (!gone || cur?.ext?.gcalId !== g || cur.gNeed) { liveMiss.delete(g); continue; }
    const t = liveMiss.get(g);
    if (!t) liveMiss.set(g, Date.now()); else if (Date.now() - t > 3 * 60000 && D.last > t) { liveMiss.delete(g); del(x.id, true); n++; }
  }
  return n;
}
function gTimes(x) {
  if (!x.start) return { allDay: true, startTime: x.date + 'T00:00:00', endTime: shift(x.endDate || x.date, 1) + 'T00:00:00' };
  const s = toMin(x.start), e = x.end ? toMin(x.end) : s + (x.kind === 'event' ? 60 : 30);
  const ed = x.endDate || x.date;
  return { startTime: `${x.date}T${x.start}:00`, endTime: (e > s || ed > x.date) ? `${ed}T${fromMin(Math.min(e, 1439))}:00` : `${x.date}T${fromMin(Math.min(s + 30, 1439))}:00` };
}
let pushing = false;
async function gPush() {
  if (!G.mcp || pushing) return;
  pushing = true;
  // 一筆寫不進去，只跳過那一筆、下次再試，不要擋住後面的；登入過期或沒網路才整個停下來
  const bad = [];
  const skip = (e, what) => { if (e.status === 401 || !e.status) throw e; console.warn('這筆寫不進 Google', what, e); bad.push(errText(e) + ' ' + (e.message || '')); };
  try {
    for (const d of ls.get('cal.gDel', [])) {
      try { await gcall('delete_event', { eventId: d.id, ...(d.cal ? { calendarId: d.cal } : {}), notificationLevel: 'NONE' }); }
      catch (e) { if (!/tool_error/.test(errText(e))) { skip(e, d.id); continue; } }
      ls.set('cal.gDel', ls.get('cal.gDel', []).filter(q => q.id !== d.id));
    }
    for (const x of [...S.items.values()].filter(y => y.gNeed)) try {
      const cur = S.items.get(x.id); if (!cur || !cur.gNeed) continue;
      const ext = { ...(cur.ext || {}) };
      const pj = projOf(cur.projectId);
      const cal = pj.ext?.gcalCalId || (G.target !== 'primary' ? G.target : null);
      if (!cur.date || !gPushable(cur)) {
        if (ext.gcalId) { try { await gcall('delete_event', { eventId: ext.gcalId, ...(ext.gcalCal ? { calendarId: ext.gcalCal } : {}), notificationLevel: 'NONE' }); } catch (e) { if (!/tool_error/.test(errText(e))) throw e; } delete ext.gcalId; delete ext.gcalCal; }
        put({ ...cur, gNeed: false, ext }, true, true); continue;
      }
      if (ext.gcalId && (ext.gcalCal || null) !== (cal || null)) {
        try { await gcall('delete_event', { eventId: ext.gcalId, ...(ext.gcalCal ? { calendarId: ext.gcalCal } : {}), notificationLevel: 'NONE' }); } catch (e) { if (!/tool_error/.test(errText(e))) throw e; }
        delete ext.gcalId;
      }
      const par = parentOf(cur);
      const summary = (cur.kind !== 'event' && cur.done ? '✓ ' : '') + (par ? par.title + '・' : '') + cur.title;
      const body = { summary, ...gTimes(cur), ...(cal ? { calendarId: cal } : {}), notificationLevel: 'NONE' };
      if (cur.notes) body.description = cur.notes;
      let id = ext.gcalId, up = null;
      if (id) {
        try { up = (await gcall('update_event', { eventId: id, ...body, allDay: !cur.start }))?.updated || null; }
        catch (e) { if (!/tool_error/.test(errText(e))) throw e; id = null; }
      }
      if (!id) {
        const r = await gcall('create_event', body);
        id = r?.id || r?.event?.id || r?.eventId || null; up = r?.updated || null;
        if (!id) { // 回傳格式不同時，用標題和日期找回剛建立的那筆
          const f = await gcall('list_events', { ...(cal ? { calendarId: cal } : {}), fullText: summary, startTime: cur.date + 'T00:00:00', endTime: shift(cur.endDate || cur.date, 1) + 'T00:00:00', pageSize: 20 });
          id = (f?.events || []).filter(ev => ev.summary === summary).map(ev => ev.id).pop() || null;
        }
      }
      const after = S.items.get(x.id);
      if (after) {
        // 抄寫完只多記 Google 的編號，時間只加一點點：不能蓋過另一台剛剛的修改
        put({ ...after, gNeed: after.updatedAt > cur.updatedAt ? after.gNeed : false, ext: { ...(after.ext || {}), gcalId: id, gcalCal: cal, gUp: up || after.ext?.gUp || null } }, true, true);
        S.items.get(x.id).updatedAt = (after.updatedAt || 0) + 1;
      }
    } catch (e) { skip(e, x.title); }
    S.gBad = bad.length;
    if (bad.length) setG(`有 ${bad.length} 項寫不進 Google 行事曆，稍後再試：${bad[0]}`);
    saveLocal(); render(); setSync();
  } catch (e) {
    console.warn('寫入 Google 行事曆失敗', e);
    setG('備份到 Google 行事曆失敗，稍後再試：' + errText(e));
  } finally { pushing = false; }
}
function renderG() {
  const box = $('gBox'); if (!box) return;
  if (!G.mcp) { box.innerHTML = '<div class="note">還沒登入 Google。<button class="sm" id="gLogin">用 Google 登入</button></div>'; $('gLogin').onclick = () => signIn(false); return; }
  box.innerHTML = `<div class="gstat">${esc(G.msg || '尚未同步')}</div>
    <div class="glist">${G.cals.filter(c => !isInboxCal(c) && !(ownCals() || []).includes(c.id)).map(c => `<label><input type="checkbox" data-gcal="${esc(c.id)}" ${G.off.has(c.id) ? '' : 'checked'}> ${esc(c.summary)}</label>`).join('')}</div>
    ${(ownCals() || []).length ? `<p class="tip" style="margin-top:10px">跟別人共用的日曆請打勾，會繼續收對方在 Google 新增或修改的行程：</p>
    <div class="glist">${G.cals.filter(c => ownCals().includes(c.id)).map(c => `<label><input type="checkbox" data-glive="${esc(c.id)}" ${liveCals().includes(c.id) ? 'checked' : ''}> ${esc(c.summary)}</label>`).join('')}</div>` : ''}
    <div class="fld" style="margin-top:10px"><span>在這裡新增的事項，備份到哪個 Google 日曆</span><select id="gTarget"><option value="primary">主要日曆</option>${G.cals.filter(c => !/holiday|辦公日曆/.test(c.id + c.summary) && !isInboxCal(c)).map(c => `<option value="${esc(c.id)}">${esc(c.summary)}</option>`).join('')}</select></div>
    <div class="acts"><button class="btn pri" id="gNow">立即同步</button></div>`;
  $('gTarget').value = G.target;
}
document.addEventListener('change', e => {
  const c = e.target.closest?.('[data-gcal]');
  if (c) {
    const id = c.dataset.gcal;
    if (c.checked) G.off.delete(id);
    else { G.off.add(id); for (const x of [...S.items.values()]) if (x.source === 'gcal' && x.ext?.gcalCal === id) del(x.id, true); }
    savePrefs(); G.pulled.clear(); gPullSoon(); if (c.checked && ownCals()) gImport();
  }
  const lv = e.target.closest?.('[data-glive]');
  if (lv) {
    const o = S.items.get(OWN), l = new Set(liveCals()); lv.checked ? l.add(lv.dataset.glive) : l.delete(lv.dataset.glive);
    put({ ...o, live: [...l] }, true, true); saveLocal(); G.pulled.clear(); gPullSoon();
  }
  if (e.target.id === 'gTarget') { G.target = e.target.value; savePrefs(); }
});
document.addEventListener('click', e => { if (e.target.id === 'gNow') { G.pulled.clear(); gPull(true).then(gPush).then(gImport); } });
async function initGoogle() {
  if (!authOk()) { renderG(); return; }
  G.mcp = true;
  if (!ls.get('cal.gBackfill', false)) {
    const from = shift(todayStr(), -7);
    for (const x of [...S.items.values()]) if (gPushable(x) && x.source !== 'gcal' && x.date && x.date >= from && !x.ext?.gcalId) put({ ...x, gNeed: true }, true, true);
    ls.set('cal.gBackfill', true); saveLocal();
  }
  mailCheck(); setInterval(() => { if (document.visibilityState === 'visible') mailCheck(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') mailCheck(); });
  await gPull(true); await gPush(); await gImport();
  setInterval(() => { if (document.visibilityState === 'visible') { gPull(false).then(gPush).then(gImport); } }, 2 * 60000);
  setInterval(() => { if (document.visibilityState === 'visible' && G.cals.length) gInbox(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { gPull(false); gPush(); } });
}

// ───────── 舊資料：第一版的 calendarId 轉成專案 ─────────
function migrate() {
  const all = [...S.items.values()];
  let n = 0;
  for (const x of all) if (needsOwn(x)) { put({ ...x }, true, true); n++; } // 以前只存在這台的，補上去同步
  for (const x of all) {
    if ((x.kind === 'task' || x.kind === 'event') && !x.projectId) { put({ ...x, projectId: 'p-todo' }, true); n++; }
    const m = !x.parentId && typeof x.notes === 'string' && x.notes.match(/^「(.+)」的子工作$/);
    if (m) {
      const par = all.find(y => y.id !== x.id && y.title === m[1] && !y.parentId && y.projectId === x.projectId && (y.kind === 'task'));
      if (par) { const pre = m[1] + '・'; put({ ...x, parentId: par.id, notes: '', title: x.title.startsWith(pre) ? x.title.slice(pre.length) : x.title }, true); n++; }
    }
  }
  if (n) { saveLocal(); render(); }
}

// ───────── 記事本：文字＋照片，依專案分類 ─────────
// 筆記（kind note）和照片紀錄（kind photo）跟待辦一起同步；照片本身和一份文字檔放在雲端硬碟看得到的資料夾：
//   我的行事曆記事本／專案名稱／2026-01-31 標題.txt、2026-01-31 標題 143205.jpg
// 照片不進手機相簿。還沒上傳完的先暫存在這台（IndexedDB），上傳成功就刪掉。
const NOTE_ROOT = '我的行事曆記事本', PH_MAX = 2048;
const N = { ed: null, dirty: false, q: '', html: '', full: new Map(), thumb: new Map(), mem: new Map(), pend: new Set(), dirs: new Map(), root: ls.get('n.root', null),
  busy: false, again: false, err: '', closed: new Set(ls.get('n.closed', [])), showHidden: false, view: null, shot: null, load: [], loading: 0, zip: null, quota: ls.get('n.quota', null) };
const hasFiles = () => AUTH.scope.includes(FILES_SCOPE);
const notes = () => [...S.items.values()].filter(x => x.kind === 'note');
const photosOf = id => [...S.items.values()].filter(x => x.kind === 'photo' && x.noteId === id).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
const noteHead = n => (n.title || '').trim() || (n.text || '').trim().split('\n')[0].slice(0, 40);

// 這台裝置的暫存區：blob＝等待上傳的照片、thumb＝小縮圖
const idb = new Promise(res => {
  try {
    const r = indexedDB.open('cal-notes', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('blob'); r.result.createObjectStore('thumb'); };
    r.onsuccess = () => res(r.result); r.onerror = () => res(null);
  } catch { res(null); }
});
async function idbDo(store, mode, fn) {
  const db = await idb; if (!db) throw new Error('no idb');
  return new Promise((ok, no) => { const t = db.transaction(store, mode), r = fn(t.objectStore(store)); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); });
}
const idbGet = (s, k) => idbDo(s, 'readonly', o => o.get(k)).catch(() => undefined);
const idbDel = (s, k) => idbDo(s, 'readwrite', o => o.delete(k)).catch(() => {});
const toBlob = v => v ? new Blob([v], { type: 'image/jpeg' }) : null;

// 縮小照片：長邊 2048，字和尺寸仍看得清楚；檔案約為原檔的十分之一
async function shrink(src, max, q) {
  const url = URL.createObjectURL(src);
  try {
    const im = new Image(); im.src = url; await im.decode();
    const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    if (!b) throw new Error('toBlob');
    return b;
  } finally { URL.revokeObjectURL(url); }
}
async function keepThumb(id, blob) {
  const t = await shrink(blob, 360, .72);
  N.thumb.set(id, URL.createObjectURL(t));
  t.arrayBuffer().then(b => idbDo('thumb', 'readwrite', o => o.put(b, id))).catch(() => {});
}
function keepFull(id, blob) {
  if (!N.full.has(id)) N.full.set(id, URL.createObjectURL(blob));
  for (const k of [...N.full.keys()].slice(0, -12)) { if (k === N.view) continue; URL.revokeObjectURL(N.full.get(k)); N.full.delete(k); }
  return N.full.get(id);
}
async function addPhotos(noteId, files) {
  let ok = 0, bad = 0, at = Math.max(Date.now(), ...photosOf(noteId).map(p => (p.createdAt || 0) + 1000)); // 一次選好幾張時每張差一秒，檔名才不會重複
  for (const f of files) {
    try {
      const b = await shrink(f, PH_MAX, .85), id = 'ph-' + uid(), buf = await b.arrayBuffer();
      try { await idbDo('blob', 'readwrite', o => o.put(buf, id)); }
      catch (e) { console.warn('暫存失敗，先放記憶體', e); N.mem.set(id, b); }
      N.pend.add(id);
      await keepThumb(id, b);
      put({ id, kind: 'photo', noteId, fileId: null, createdAt: at }, true);
      ok++; at += 1000;
    } catch (e) { console.warn('照片讀不進來', e); bad++; }
  }
  if (ok) { const n = S.items.get(noteId); if (n) put({ ...n }, true); saveLocal(); }
  if (bad) toast(`${bad} 張照片讀不進來，請換成 JPG 或 PNG`);
  renderNotes(); nSoon(100);
}

// ── 上傳到雲端硬碟 ──
const nQueue = () => ls.get('n.q', []);
function noteTouch(id) { const q = nQueue(); if (!q.includes(id)) { q.push(id); ls.set('n.q', q); } nSoon(); }
function driveTrash(x) { ls.set('n.del', [...ls.get('n.del', []), { ...x, at: Date.now() }]); nSoon(11000); }
let nT = 0, nAt = 0;
function nSoon(ms = 3000) {
  const at = Date.now() + ms;
  if (nT && nAt <= at && ms > 3000) return; // 已經排了更早的一次，那次結束會再排
  clearTimeout(nT); nAt = at; nT = setTimeout(() => { nT = 0; nWork(); }, ms);
}
const qs = v => String(v).replace(/[\\']/g, '\\$&');
const prop = (k, v) => `appProperties has { key='${k}' and value='${qs(v)}' }`;
const dFind = async q => (await gapi(`${DRV}?${new URLSearchParams({ q: q + ' and trashed=false', fields: 'files(id,name,parents,appProperties)', orderBy: 'createdTime', pageSize: '1000' })}`))?.files || [];
const dPatch = (id, meta, qy = '') => gapi(`${DRV}/${id}?fields=id${qy}`, { method: 'PATCH', body: JSON.stringify(meta) });
function dUpload(fileId, meta, blob, type) {
  const bd = 'b' + uid();
  const body = new Blob([`--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${bd}\r\nContent-Type: ${type}\r\n\r\n`, blob, `\r\n--${bd}--`]);
  return gapi(`${UPL}${fileId ? '/' + fileId : ''}?uploadType=multipart&fields=id`, { method: fileId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + bd }, body, signal: AbortSignal.timeout(180000) });
}
const clean = s => String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const FOLDER = 'application/vnd.google-apps.folder';
async function noteRoot() {
  if (N.dirs.has('')) return N.dirs.get('').id;
  const f = (await dFind(`${prop('calRoot', '1')} and mimeType='${FOLDER}'`))[0]
    || await gapi(`${DRV}?fields=id`, { method: 'POST', body: JSON.stringify({ name: NOTE_ROOT, mimeType: FOLDER, appProperties: { calRoot: '1' } }) });
  N.dirs.set('', { id: f.id }); N.root = f.id; ls.set('n.root', f.id);
  return f.id;
}
async function projFolder(pid) {
  const p = projOf(pid), name = clean(p.name) || '未命名';
  let d = N.dirs.get(p.id);
  if (!d) {
    const root = await noteRoot();
    d = (await dFind(`${prop('calProj', p.id)} and mimeType='${FOLDER}'`))[0];
    if (!d) d = { ...(await gapi(`${DRV}?fields=id`, { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER, parents: [root], appProperties: { calProj: p.id } }) })), name };
    N.dirs.set(p.id, d);
  }
  if (d.name !== name) { await dPatch(d.id, { name }); d.name = name; }
  return d.id;
}
const noteBase = n => ymd(new Date(n.createdAt || Date.now())) + ' ' + (clean(noteHead(n)) || '筆記');
const photoName = (n, ph) => { const d = new Date(ph.createdAt); return `${noteBase(n)} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.jpg`; };
function noteText(n, photos) {
  const at = new Date(n.createdAt || Date.now());
  return '\uFEFF' + [(n.title || '').trim(), `專案：${projOf(n.projectId).name}`, `日期：${ymd(at)} ${pad(at.getHours())}:${pad(at.getMinutes())}`, photos ? `照片：${photos} 張` : '', '', n.text || ''].filter((x, i) => x || i > 3).join('\r\n').replace(/\r?\n/g, '\r\n');
}
async function uploadPhoto(id) {
  const ph = S.items.get(id), n = ph && S.items.get(ph.noteId);
  if (!ph || !n || ph.fileId) { if (ph?.fileId || Date.now() - (S.tomb.get(id) || Date.now()) > 20000) { await idbDel('blob', id); N.mem.delete(id); N.pend.delete(id); } return; }
  const blob = N.mem.get(id) || toBlob(await idbGet('blob', id)); if (!blob) { N.pend.delete(id); return; }
  const dir = await projFolder(n.projectId);
  // 上次可能已經傳完、只是沒收到回覆：先找找看，才不會重複一張
  const had = (await dFind(prop('photoId', id)))[0];
  const r = had || await dUpload(null, { name: photoName(n, ph), parents: [dir], appProperties: { noteId: n.id, photoId: id } }, blob, 'image/jpeg');
  if (!r?.id) throw new Error('沒有收到檔案編號');
  keepFull(id, blob);
  const cur = S.items.get(id);
  if (cur) { put({ ...cur, fileId: r.id }, true); saveLocal(); } else driveTrash({ fileId: r.id });
  await idbDel('blob', id); N.mem.delete(id); N.pend.delete(id);
  noteTouch(n.id);
}
// 把筆記的文字存成 .txt，並讓照片的檔名、資料夾跟著標題和專案走
async function mirrorNote(id) {
  const n = S.items.get(id); if (!n) return;
  const phs = photosOf(id), files = await dFind(prop('noteId', id));
  const txt = files.find(f => f.appProperties?.t === 'txt');
  if (!txt && !(n.title || '').trim() && !(n.text || '').trim()) { if (!files.length) return; }
  const dir = await projFolder(n.projectId);
  const move = f => (f.parents || []).includes(dir) ? '' : `&addParents=${dir}${f.parents?.length ? '&removeParents=' + f.parents.join(',') : ''}`;
  for (const f of files) {
    if (f === txt) continue;
    const ph = phs.find(p => p.id === f.appProperties?.photoId); if (!ph) continue;
    const name = photoName(n, ph), mv = move(f);
    if (f.name !== name || mv) await dPatch(f.id, { name }, mv);
  }
  if (txt || (n.title || '').trim() || (n.text || '').trim()) {
    const body = noteText(n, phs.length);
    const meta = { name: noteBase(n) + '.txt', mimeType: 'text/plain' };
    if (txt) { await dUpload(txt.id, meta, body, 'text/plain; charset=UTF-8'); const mv = move(txt); if (mv) await dPatch(txt.id, {}, mv); }
    else await dUpload(null, { ...meta, parents: [dir], appProperties: { noteId: id, t: 'txt' } }, body, 'text/plain; charset=UTF-8');
  }
}
const tryTrash = async id => { try { await dPatch(id, { trashed: true }); } catch (e) { if (e.status !== 404) throw e; } };
async function nWork() {
  if (N.busy) { N.again = true; return; }
  if (!authOk() || !hasFiles() || !navigator.onLine) { nStat(); return; }
  N.busy = true; N.again = false; N.err = ''; N.full100 = false; nStat();
  const stop = e => e.status === 401 || e.status === 403 || !e.status; // 登入、權限、網路的問題：全部先停，不用一筆一筆試
  let retry = false;
  try {
    for (const d of ls.get('n.del', [])) {
      if (Date.now() - d.at < 10000) continue; // 留時間給「復原」
      if (d.fileId) await tryTrash(d.fileId);
      if (d.noteId) for (const f of await dFind(prop('noteId', d.noteId))) await tryTrash(f.id);
      ls.set('n.del', ls.get('n.del', []).filter(x => !(x.at === d.at && x.fileId === d.fileId && x.noteId === d.noteId)));
    }
    for (const id of [...N.pend]) {
      try { await uploadPhoto(id); } catch (e) { if (stop(e)) throw e; console.warn('照片上傳失敗', e); N.dirs.clear(); retry = true; }
      renderNotes();
    }
    for (const id of nQueue()) {
      ls.set('n.q', nQueue().filter(x => x !== id));
      try { await mirrorNote(id); } catch (e) { ls.set('n.q', [...new Set([...nQueue(), id])]); if (stop(e)) throw e; console.warn('筆記存到雲端硬碟失敗', e); N.dirs.clear(); retry = true; }
    }
  } catch (e) {
    console.warn('記事本同步失敗', e); retry = true; N.full100 = /storage quota/i.test(e.message);
    if (e.status === 403 && /insufficient (authentication scope|permission)/i.test(e.message)) { AUTH.scope = AUTH.scope.replace(FILES_SCOPE, ''); ls.set('g.scope', AUTH.scope); ls.set('g.files', false); retry = false; }
  }
  N.busy = false;
  if (retry) N.err = N.full100 ? '雲端硬碟滿了，照片先留在這台，清出空間後會自動上傳' : '有東西還沒存到雲端硬碟，會自動再試';
  checkQuota();
  renderNotes();
  if (N.again) nSoon(500); else if (retry) nSoon(30000); else if (ls.get('n.del', []).length) nSoon(11000);
}
// 雲端硬碟（含 Gmail、Google 相簿）用掉 85% 就在記事本裡提醒；滿 90% 時，打開 App 每天再跳一次通知
async function checkQuota() {
  if (!authOk() || (N.quota && Date.now() - N.quota.at < 6 * 36e5 && !N.full100)) return;
  try {
    const q = (await gapi('https://www.googleapis.com/drive/v3/about?fields=storageQuota'))?.storageQuota; if (!q) return;
    N.quota = { used: +q.usage || 0, limit: +q.limit || 0, at: Date.now() }; ls.set('n.quota', N.quota); nStat();
    const f = N.quota.limit ? N.quota.used / N.quota.limit : 0;
    if (f >= .9 && ls.get('n.quotaDay', '') !== todayStr()) {
      ls.set('n.quotaDay', todayStr());
      toast(`Google 雲端硬碟用掉 ${Math.floor(f * 100)}% 了，剩 ${gb(N.quota.limit - N.quota.used)}`, '看一下', () => narrow() ? setDrawer('notes') : setNotes(true));
    }
  } catch (e) { console.warn('查不到雲端硬碟空間', e); }
}
const gb = b => b <= 0 ? '0 GB' : b < 1e9 ? Math.round(b / 2 ** 20) + ' MB' : (b / 2 ** 30).toFixed(1) + ' GB';

// ── 備份下載：一個專案的筆記文字和照片打包成一個 zip ──
const CRC = Uint32Array.from({ length: 256 }, (_, i) => { for (let k = 0; k < 8; k++) i = i & 1 ? 0xEDB88320 ^ (i >>> 1) : i >>> 1; return i >>> 0; });
const crc32 = u => { let c = ~0; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
// 照片已經是壓縮過的 JPEG，直接放進去、不再壓一次
function zipper() {
  const parts = [], dir = [], names = new Set(); let pos = 0;
  return {
    add(path, u8, when) {
      const [, base, ext] = path.match(/^(.*?)(\.[^./]*)?$/); let name = path;
      for (let i = 2; names.has(name.toLowerCase()); i++) name = `${base} (${i})${ext || ''}`; // 同名的加編號，不會互相蓋掉
      names.add(name.toLowerCase());
      if (pos + u8.length > 0xF0000000 || dir.length > 65000) throw new Error('資料超過 4 GB，沒辦法打包成一個檔');
      const nm = new TextEncoder().encode(name), d = new Date(when || Date.now()), h = new DataView(new ArrayBuffer(26));
      h.setUint16(0, 20, true); h.setUint16(2, 0x800, true); h.setUint16(4, 0, true);
      h.setUint16(6, d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, true); h.setUint16(8, (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate(), true);
      h.setUint32(10, crc32(u8), true); h.setUint32(14, u8.length, true); h.setUint32(18, u8.length, true); h.setUint16(22, nm.length, true); h.setUint16(24, 0, true);
      const c = new DataView(new ArrayBuffer(14)); c.setUint32(10, pos, true); // 註解長度、磁碟編號、屬性都是 0
      parts.push(new Blob(['PK\x03\x04', h, nm, u8]));
      dir.push(new Blob(['PK\x01\x02', Uint8Array.of(20, 0), h, c, nm]));
      pos += 30 + nm.length + u8.length;
    },
    end() {
      const cd = new Blob(dir), e = new DataView(new ArrayBuffer(18));
      e.setUint16(4, dir.length, true); e.setUint16(6, dir.length, true); e.setUint32(8, cd.size, true); e.setUint32(12, pos, true);
      return new Blob([...parts, cd, 'PK\x05\x06', e], { type: 'application/zip' });
    }
  };
}
async function backupProject(pid) {
  if (N.zip) { toast('上一個備份還在打包，請等一下'); return; }
  noteFlush();
  const p = projOf(pid), ns = notes().filter(n => projOf(n.projectId).id === p.id).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const jobs = ns.flatMap(n => photosOf(n.id).map(ph => ({ n, ph }))), root = clean(p.name) || '專案', miss = [];
  if (!ns.length) return;
  N.zip = { name: p.name, done: 0, all: jobs.length }; nStat();
  try {
    const z = zipper(), enc = new TextEncoder();
    for (const n of ns) z.add(`${root}/${noteBase(n)}.txt`, enc.encode(noteText(n, photosOf(n.id).length)), n.createdAt);
    let i = 0;
    const worker = async () => {
      while (i < jobs.length) {
        const { n, ph } = jobs[i++]; let b = null, why = '';
        for (let t = 0; t < 3 && !b; t++) {
          if (t) await new Promise(r => setTimeout(r, 1500 * t));
          try { b = new Uint8Array(await (await fullBlob(ph.id)).arrayBuffer()); } catch (e) { why = e.name === 'TypeError' || e.name === 'TimeoutError' ? '網路不通' : e.message; }
        }
        if (b) z.add(`${root}/${photoName(n, ph)}`, b, ph.createdAt); else miss.push(`${photoName(n, ph)}：${why}`);
        N.zip.done++; nStat();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (miss.length) z.add(`${root}/沒下載到的照片.txt`, enc.encode('\uFEFF' + miss.join('\r\n')));
    const a = document.createElement('a'), url = URL.createObjectURL(z.end());
    a.href = url; a.download = `${root} 備份 ${todayStr()}.zip`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60000);
    N.bakMsg = miss.length ? `「${p.name}」的備份少了 ${miss.length} 張照片，先不要刪雲端的資料，稍後再下載一次` : '';
    toast(miss.length ? `備份不完整，少了 ${miss.length} 張照片` : `已下載「${p.name}」：${ns.length} 則筆記、${jobs.length} 張照片`);
  } catch (e) { console.warn('備份失敗', e); toast('備份失敗：' + e.message); }
  N.zip = null; nStat();
}
const nKick = () => { if (document.visibilityState === 'visible' && (N.pend.size || nQueue().length || ls.get('n.del', []).length)) nSoon(500); };

// ── 顯示照片：先用這台的小縮圖，沒有才從雲端硬碟抓 ──
async function fullBlob(id) {
  let b = N.mem.get(id) || toBlob(await idbGet('blob', id));
  if (!b) {
    const ph = S.items.get(id);
    if (!ph?.fileId) throw new Error('這張照片還在另一台裝置上，等那台上傳完就看得到');
    if (!hasFiles()) throw new Error('要先允許存取雲端硬碟，才看得到照片');
    if (!authOk()) throw new Error('請先登入 Google');
    const r = await fetch(`${DRV}/${ph.fileId}?alt=media`, { headers: { Authorization: 'Bearer ' + AUTH.token }, signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(r.status === 404 ? '雲端硬碟裡找不到這張照片' : '照片讀不到，稍後再試');
    b = await r.blob();
  }
  return b;
}
async function fullUrl(id) {
  if (N.full.has(id)) return N.full.get(id);
  const b = await fullBlob(id);
  if (!N.thumb.has(id)) await keepThumb(id, b).catch(() => {});
  return keepFull(id, b);
}
async function thumbUrl(id) {
  if (N.thumb.has(id)) return N.thumb.get(id);
  const t = toBlob(await idbGet('thumb', id));
  if (t) { N.thumb.set(id, URL.createObjectURL(t)); return N.thumb.get(id); }
  const u = await fullUrl(id); return N.thumb.get(id) || u;
}
function pump() {
  while (N.loading < 3 && N.load.length) {
    const im = N.load.shift(); if (!im.isConnected) continue;
    N.loading++;
    thumbUrl(im.dataset.pid).then(u => { im.src = u; im.parentElement.classList.remove('wait'); }, e => { im.parentElement.classList.add('fail'); im.parentElement.title = e.message; })
      .finally(() => { N.loading--; pump(); });
  }
}
const seen = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); N.load.push(e.target); } pump(); }, { rootMargin: '200px' });
const hydrate = box => box.querySelectorAll('img[data-pid]:not([src])').forEach(im => seen.observe(im));
const phTile = (ph, more) => `<button type="button" class="ph${N.thumb.has(ph.id) ? '' : ' wait'}${ph.fileId ? '' : ' up'}" data-ph="${esc(ph.id)}" aria-label="看照片"><img data-pid="${esc(ph.id)}" alt=""${N.thumb.has(ph.id) ? ` src="${N.thumb.get(ph.id)}"` : ''}>${more ? `<b class="num">+${more}</b>` : ''}</button>`;

// ── 記事本面板 ──
const ICO = { dl: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>', cam: '<svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>', plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>' };
function nStat() {
  const wait = N.pend.size, el = $('nStat'); if (!el) return;
  const m = N.zip ? `正在打包「${N.zip.name}」，照片 ${N.zip.done}／${N.zip.all}，先不要關掉` : N.bakMsg ? N.bakMsg : wait || N.err ? (N.err || (N.busy ? `正在上傳照片，還有 ${wait} 張` : `${wait} 張照片等待上傳`)) : '';
  el.textContent = m; el.hidden = !m;
  const qf = N.quota?.limit ? N.quota.used / N.quota.limit : 0;
  $('nQuota').hidden = qf < .85;
  if (qf >= .85) $('nQuota').textContent = `Google 雲端硬碟用掉 ${Math.floor(qf * 100)}%，剩 ${gb(N.quota.limit - N.quota.used)}（Gmail 和 Google 相簿也算在內）。${PHONE ? '可以在電腦上' : '可以'}把完工的專案按「備份下載」，確認打得開後，再從雲端硬碟刪掉並清空垃圾桶。`;
  $('nGrant').hidden = hasFiles() || !ls.get('g.everIn', false);
  $('nDrive').hidden = !N.root; if (N.root) $('nDrive').href = 'https://drive.google.com/drive/folders/' + N.root;
}
function renderNotes() {
  nStat();
  const q = N.q.trim().toLowerCase(), all = notes();
  const hit = n => !q || [n.title, n.text, projOf(n.projectId).name].join('\n').toLowerCase().includes(q);
  const by = new Map();
  for (const n of all) if (hit(n)) { const k = projOf(n.projectId).id; if (!by.has(k)) by.set(k, []); by.get(k).push(n); }
  const block = p => {
    const l = (by.get(p.id) || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (q && !l.length) return '';
    const shut = !q && N.closed.has(p.id);
    return `<div class="proj np${shut ? ' closed' : ''}" style="--c:${okColor(p.color)}"><h4 data-ntog="${esc(p.id)}"><svg class="car" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg><i></i><span class="pn">${esc(p.name)}</span><span class="n num">${l.length || ''}</span>
      ${l.length && !PHONE ? `<button class="px" data-nzip="${esc(p.id)}" aria-label="備份下載「${esc(p.name)}」" title="備份下載：這個專案的筆記和照片，存成一個壓縮檔">${ICO.dl}</button>` : ''}<button class="px" data-nshot="${esc(p.id)}" aria-label="${PHONE ? '拍照' : '選照片'}記到「${esc(p.name)}」" title="${PHONE ? '拍照' : '選照片'}">${ICO.cam}</button><button class="px" data-nadd="${esc(p.id)}" aria-label="在「${esc(p.name)}」寫筆記" title="寫筆記">${ICO.plus}</button></h4>
      ${l.length ? `<div class="zone">${l.map(noteCard).join('')}</div>` : ''}</div>`;
  };
  const ps = projects(), hid = ps.filter(p => S.hidden.has(p.id) && by.has(p.id));
  let h = ps.filter(p => !S.hidden.has(p.id)).map(block).join('');
  if (hid.length) h += (q ? '' : `<button class="sm" data-nhid>${N.showHidden ? '收起' : '顯示'}已隱藏專案的筆記（${hid.length} 個專案）</button>`) + (q || N.showHidden ? hid.map(block).join('') : '');
  if (q && !h) h = '<div class="empty">找不到符合的筆記</div>';
  if (h !== N.html) { N.html = h; $('noteList').innerHTML = h; hydrate($('noteList')); }
  if (N.ed) { fillNote(); renderNotePhotos(); }
}
function noteCard(n) {
  const phs = photosOf(n.id), d = new Date(n.createdAt || Date.now()), head = noteHead(n);
  const rest = (n.title || '').trim() ? (n.text || '').trim() : (n.text || '').trim().split('\n').slice(1).join('\n').trim();
  return `<div class="card nc" data-note="${esc(n.id)}" tabindex="0" role="button"><div class="b"><div class="t">${esc(head) || '照片'}</div>${rest ? `<div class="x">${esc(rest.slice(0, 160))}</div>` : ''}
    ${phs.length ? `<div class="phs">${phs.slice(0, 3).map((p, i) => phTile(p, i === 2 ? phs.length - 3 : 0)).join('')}</div>` : ''}<div class="m"><span class="num">${d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '/'}${esc(short(ymd(d)))}</span>${phs.length ? `<span class="num">${phs.length} 張照片</span>` : ''}</div></div></div>`;
}

// ── 編輯筆記（自動儲存）──
function openNote(id, projectId) {
  noteFlush();
  N.ed = { id: id || 'n-' + uid(), projectId: projectId || S.defProj }; N.dirty = false;
  $('noteEd').hidden = false;
  fillNote(true); renderNotePhotos();
  if (!id && !narrow()) $('nText').focus();
}
function fillNote(force) {
  const n = S.items.get(N.ed.id);
  if (!force && (N.dirty || /^n(Title|Text|Proj)$/.test(document.activeElement?.id || ''))) return;
  $('nProj').innerHTML = projects().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('nProj').value = projOf(n?.projectId || N.ed.projectId).id;
  $('nTitle').value = n?.title || ''; $('nText').value = n?.text || '';
}
function renderNotePhotos() {
  const phs = photosOf(N.ed.id), h = phs.map(p => phTile(p)).join('');
  if ($('nPhotos').dataset.h !== h) { $('nPhotos').dataset.h = h; $('nPhotos').innerHTML = h; hydrate($('nPhotos')); }
  const up = phs.filter(p => !p.fileId).length;
  $('nUp').textContent = up ? (hasFiles() ? `${up} 張照片上傳中` : `${up} 張照片先存在這台，允許存取雲端硬碟後會自動上傳`) : phs.length ? `${phs.length} 張照片都在雲端硬碟了` : '';
  $('nDel').hidden = !S.items.has(N.ed.id);
}
// 真的有內容（或要放照片）才建立這則筆記
function noteEnsure() {
  const cur = S.items.get(N.ed.id);
  const v = { title: $('nTitle').value.trim(), text: $('nText').value, projectId: $('nProj').value || N.ed.projectId };
  if (cur && !N.dirty) return;
  put({ ...(cur || { id: N.ed.id, kind: 'note', createdAt: Date.now() }), ...v }, true);
  N.dirty = false; saveLocal();
}
let nfT;
function noteFlush() {
  clearTimeout(nfT);
  if (N.ed && N.dirty && (S.items.has(N.ed.id) || $('nTitle').value.trim() || $('nText').value.trim())) noteEnsure();
}
function closeNote() {
  if (!N.ed) return;
  noteFlush();
  const id = N.ed.id, n = S.items.get(id);
  $('noteEd').hidden = true; N.ed = null; N.dirty = false;
  if (n && !(n.title || '').trim() && !(n.text || '').trim() && !photosOf(id).length) { driveTrash({ noteId: id }); del(id); }
  else renderNotes();
  if (!authOk()) wake();
}
for (const id of ['nTitle', 'nText', 'nProj']) $(id).addEventListener('input', () => { N.dirty = true; clearTimeout(nfT); nfT = setTimeout(() => { noteFlush(); renderNotes(); }, 700); });
addEventListener('pagehide', () => { noteFlush(); saveLocal(); });
$('nDone').onclick = closeNote;
$('noteEd').addEventListener('click', e => { if (e.target === $('noteEd')) closeNote(); });
$('nDel').onclick = () => {
  noteFlush();
  const id = N.ed.id, n = S.items.get(id); if (!n) return closeNote();
  const phs = photosOf(id).map(p => ({ ...p })), was = { ...n };
  $('noteEd').hidden = true; N.ed = null;
  phs.forEach(p => del(p.id)); del(id); driveTrash({ noteId: id });
  toast(phs.length ? `已刪除筆記和 ${phs.length} 張照片` : '已刪除筆記', '復原', () => {
    ls.set('n.del', ls.get('n.del', []).filter(x => x.noteId !== id));
    put(was, true); phs.forEach(p => put(p, true)); saveLocal(); render();
  });
};

// ── 拍照／選照片 ──
if (PHONE) { $('nFile').setAttribute('capture', 'environment'); $('nFile').multiple = false; $('nShot').lastChild.textContent = '拍照'; $('nPick').hidden = false; }
// 手機有兩個入口：nFile 直接開相機（不進相簿），nAlbum 從相簿挑、可一次多張
function shoot(noteId, album) { const f = $(album ? 'nAlbum' : 'nFile'); N.shot = noteId; f.value = ''; f.click(); }
$('nPick').onclick = () => { if (N.ed) shoot(N.ed.id, true); };
$('nShot').onclick = () => { if (N.ed) shoot(N.ed.id); };
for (const el of ['nFile', 'nAlbum']) $(el).addEventListener('change', async e => {
  const files = [...e.target.files], id = N.shot; e.target.value = '';
  await photosInto(id, files);
});
async function photosInto(id, files) {
  if (!files.length || !id) return;
  if (N.ed?.id === id) { N.dirty = true; noteEnsure(); }
  if (!S.items.has(id)) return;
  $('nUp').textContent = '照片處理中…';
  await addPhotos(id, files);
}

// ── 貼上圖片：電腦按 Ctrl+V，手機按「貼上圖片」──
document.addEventListener('paste', e => {
  if (!N.ed || !$('phView').hidden) return;
  const d = e.clipboardData, files = [...(d?.files || [])].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  // Word、Excel 複製文字時會多附一張圖：游標在文字欄裡就照樣貼文字
  if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) && d.getData('text/plain').trim() && d.getData('text/html')) return;
  e.preventDefault(); photosInto(N.ed.id, files);
});
$('nPaste').hidden = !navigator.clipboard?.read;
$('nPaste').onclick = async () => {
  const id = N.ed?.id, files = []; if (!id) return;
  try {
    for (const it of await navigator.clipboard.read()) { const t = it.types.find(t => t.startsWith('image/')); if (t) files.push(await it.getType(t)); }
  } catch (e) { console.warn('讀不到剪貼簿', e); toast(e.name === 'NotAllowedError' ? '沒有貼上，要允許讀取剪貼簿才能貼圖片' : '剪貼簿讀不到，再複製一次試試'); return; }
  if (!files.length) { toast('剪貼簿裡沒有圖片，先複製一張圖片再按'); return; }
  await photosInto(id, files);
};

// ── 複製照片：剪貼簿只收 PNG，所以先轉檔。Safari 要在按下的當下就呼叫 write，轉檔用 Promise 交給它 ──
async function photoPng(id) {
  const im = new Image(); im.src = await fullUrl(id); await im.decode();
  const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0);
  const b = await new Promise(r => c.toBlob(r, 'image/png')); if (!b) throw new Error('照片轉檔失敗，再試一次');
  return b;
}
async function copyPhoto(id) {
  if (!id) return;
  if (!navigator.clipboard?.write || !window.ClipboardItem) { toast('這個瀏覽器不支援複製圖片'); return; }
  let why = null; const png = photoPng(id).catch(e => { why = e; throw e; });
  png.catch(() => {});
  try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]); toast('已複製圖片，可以貼到別的地方'); }
  catch (e) { console.warn('複製失敗', why || e); toast(!why ? '沒有複製成功，再按一次試試' : why.name === 'TypeError' || why.name === 'TimeoutError' ? '網路不通，稍後再試' : why.message); }
}
$('phCopy').onclick = () => copyPhoto(N.view);

// ── 看大圖：點一下放大，再點一下縮回 ──
async function openPhoto(id) {
  N.view = id; const ph = S.items.get(id); if (!ph) return closePhoto();
  const list = photosOf(ph.noteId), i = list.findIndex(p => p.id === id);
  $('phView').hidden = false; $('phBox').classList.remove('zoom');
  $('phNum').textContent = `${i + 1} / ${list.length}`;
  $('phPrev').disabled = i <= 0; $('phNext').disabled = i >= list.length - 1;
  $('phLink').hidden = !ph.fileId; if (ph.fileId) $('phLink').href = `https://drive.google.com/file/d/${ph.fileId}/view`;
  const im = $('phImg'); im.src = N.full.get(id) || N.thumb.get(id) || ''; im.hidden = !im.getAttribute('src'); $('phMsg').textContent = N.full.has(id) ? '' : '讀取中…';
  try { const u = await fullUrl(id); if (N.view === id) { im.src = u; im.hidden = false; $('phMsg').textContent = ''; } }
  catch (e) { if (N.view === id) $('phMsg').textContent = e.name === 'TypeError' || e.name === 'TimeoutError' ? '網路不通，稍後再試' : e.message; }
}
function closePhoto() { N.view = null; $('phView').hidden = true; $('phImg').removeAttribute('src'); }
function stepPhoto(n) { const ph = S.items.get(N.view); if (!ph) return; const l = photosOf(ph.noteId), t = l[l.findIndex(p => p.id === ph.id) + n]; if (t) openPhoto(t.id); }
$('phClose').onclick = closePhoto; $('phPrev').onclick = () => stepPhoto(-1); $('phNext').onclick = () => stepPhoto(1);
$('phImg').onclick = e => {
  const b = $('phBox'), r = e.target.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  if (b.classList.toggle('zoom')) { b.scrollLeft = e.target.offsetWidth * fx - b.clientWidth / 2; b.scrollTop = e.target.offsetHeight * fy - b.clientHeight / 2; }
};
$('phDel').onclick = () => {
  const ph = S.items.get(N.view); if (!ph) return closePhoto();
  const was = { ...ph }; closePhoto(); del(ph.id); if (ph.fileId) driveTrash({ fileId: ph.fileId });
  noteTouch(ph.noteId);
  toast('已刪除照片', '復原', () => { ls.set('n.del', ls.get('n.del', []).filter(x => x.fileId !== was.fileId || !was.fileId)); put(was); noteTouch(was.noteId); });
};
addEventListener('keydown', e => {
  if ($('phView').hidden && $('noteEd').hidden) return;
  if (e.key === 'Escape') { $('phView').hidden ? closeNote() : closePhoto(); e.stopImmediatePropagation(); }
  else if (!$('phView').hidden && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c') { if (!e.repeat) copyPhoto(N.view); e.preventDefault(); e.stopImmediatePropagation(); }
  else if (!$('phView').hidden && /^Arrow(Left|Right)$/.test(e.key)) { stepPhoto(e.key === 'ArrowLeft' ? -1 : 1); e.stopImmediatePropagation(); }
  else if (/^Arrow/.test(e.key)) e.stopImmediatePropagation(); // 編輯筆記時不要翻月曆
}, true);

$('notesPane').addEventListener('click', e => {
  const ph = e.target.closest('[data-ph]'); if (ph) { openPhoto(ph.dataset.ph); return; }
  const shot = e.target.closest('[data-nshot]'); if (shot) { openNote(null, shot.dataset.nshot); shoot(N.ed.id); return; }
  const zp = e.target.closest('[data-nzip]'); if (zp) { backupProject(zp.dataset.nzip); return; }
  const add = e.target.closest('[data-nadd]'); if (add) { openNote(null, add.dataset.nadd); return; }
  if (e.target.closest('[data-nhid]')) { N.showHidden = !N.showHidden; renderNotes(); return; }
  const tog = e.target.closest('[data-ntog]');
  if (tog) { const id = tog.dataset.ntog; N.closed.has(id) ? N.closed.delete(id) : N.closed.add(id); ls.set('n.closed', [...N.closed]); renderNotes(); return; }
  const c = e.target.closest('[data-note]'); if (c) openNote(c.dataset.note);
});
$('noteList').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-note]')) openNote(e.target.dataset.note); });
$('nPhotos').addEventListener('click', e => { const ph = e.target.closest('[data-ph]'); if (ph) openPhoto(ph.dataset.ph); });
$('nNew').onclick = () => openNote(null, S.defProj);
$('nSearch').addEventListener('input', e => { N.q = e.target.value; renderNotes(); });
$('nAllow').onclick = () => { sessionStorage.setItem('n.back', '1'); signIn(false, true); };

// ── 開關：電腦是月曆旁邊的一欄，手機從右邊滑出 ──
function setNotes(on) {
  document.body.classList.toggle('notesOn', on); ls.set('n.on', on);
  $('noteTog').setAttribute('aria-pressed', String(on)); $('noteTog').setAttribute('aria-label', on ? '收起記事本' : '打開記事本');
}
const tight = () => innerWidth < 1200; // 螢幕不夠寬時，收件匣和記事本一次只開一個
$('noteTog').onclick = () => {
  if (narrow()) { setDrawer(S.drawer === 'notes' ? null : 'notes'); return; }
  const on = !document.body.classList.contains('notesOn'); setNotes(on);
  if (on && tight() && !document.body.classList.contains('inbOff')) $('inbTog').click();
};
$('nClose').onclick = () => narrow() ? setDrawer(null) : setNotes(false);
async function initNotes() {
  setNotes(ls.get('n.on', false));
  if (sessionStorage.getItem('n.back')) { sessionStorage.removeItem('n.back'); if (narrow()) setDrawer('notes'); else setNotes(true); if (authOk() && !hasFiles()) toast('還沒有允許存取雲端硬碟，請勾選那個項目'); }
  for (const id of await idbDo('blob', 'readonly', o => o.getAllKeys()).catch(() => [])) N.pend.add(id);
  renderNotes(); nKick(); setTimeout(checkQuota, 5000);
  addEventListener('online', nKick); document.addEventListener('visibilitychange', nKick); setInterval(nKick, 60000);
}

// ───────── 有新版就自動換上（手機的 App 常常只是從背景叫回來，不會自己重新載入）─────────
let verAt = Date.now();
async function checkVersion() {
  if (document.visibilityState !== 'visible' || !navigator.onLine || Date.now() - verAt < 5 * 60000) return;
  verAt = Date.now();
  try {
    const re = /app\.js\?v=(\d+)/, mine = document.querySelector('script[src*="app.js"]')?.src.match(re)?.[1];
    const live = (await (await fetch('index.html', { cache: 'no-store' })).text()).match(re)?.[1];
    if (mine && live && +live > +mine && !isTyping() && !S.dragging) { saveLocal(); location.reload(); }
  } catch {}
}
document.addEventListener('visibilitychange', checkVersion);
setInterval(checkVersion, 10 * 60000);

// ───────── 啟動 ─────────
let wasNarrow = narrow();
addEventListener('resize', () => { if (narrow() !== wasNarrow) { wasNarrow = narrow(); render(); } });
const hot = null;
hot?.snapshot?.(() => ({ draft: cap.value, view: S.view, mode: S.mode, edit: editing && !$('edit').hidden ? { id: editing, v: editValues() } : null }));
function start(data) {
  data = data || {};
  if (data.draft) cap.value = data.draft;
  if (data.view) S.view = data.view;
  if (data.mode) S.mode = data.mode;
  migrate(); render(); preview(); setSync();
  if (data.edit?.id) openEdit(data.edit.id, data.edit.v);
  if (!data.view) requestAnimationFrame(scrollToToday);
  initCloud().then(initGoogle).finally(nKick); initNotes(); initDesktop(); initDictation();
  if ('serviceWorker' in navigator && location.protocol === 'https:') { const had = !!navigator.serviceWorker.controller; navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {}); navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) location.reload(); }); }
}
hot?.ready ? hot.ready(start) : start(hot?.data ?? {});

// keep sticky weekday row right under the header
{ const hd = document.querySelector('header'); const setH = () => document.documentElement.style.setProperty('--hh', hd.offsetHeight + 'px'); setH(); new ResizeObserver(setH).observe(hd); }

// collapse / expand inbox column on desktop
{ const b = $('inbTog'); const set = off => { document.body.classList.toggle('inbOff', off); b.setAttribute('aria-pressed', String(!off)); b.setAttribute('aria-label', off ? '展開收件匣' : '收合收件匣'); localStorage.setItem('cal.inbOff', off ? '1' : ''); };
  set(localStorage.getItem('cal.inbOff') === '1');
  b.addEventListener('click', () => { if (narrow()) { setDrawer(S.drawer === 'inbox' ? null : 'inbox'); return; } const off = !document.body.classList.contains('inbOff'); set(off); if (!off && tight()) setNotes(false); if (S.mode === 'month' || !S.mode) render(); }); }



// ───────── 從舊版搬資料、登出 ─────────
document.addEventListener('click', e => {
  if (e.target.id === 'mvGo') {
    let arr;
    const raw = document.getElementById('mvIn').value.trim();
    try { arr = JSON.parse(raw); } catch (err) { console.error('import', err, raw.slice(0, 80)); toast('貼上的內容看不懂：' + err.message); return; }
    if (!Array.isArray(arr)) arr = arr?.items || [];
    let n = 0;
    for (const x of arr) {
      if (!x || !x.id || !x.kind || (x.source === 'gcal' && x.kind !== 'project')) continue;
      const cur = S.items.get(x.id);
      if (cur && (cur.updatedAt || 0) >= (x.updatedAt || 0)) continue;
      const { gNeed, ...rest } = x;
      put({ ...rest }, true, true); n++;
    }
    saveLocal(); render(); $('mvIn').value = '';
    toast(n ? `搬進 ${n} 筆` : '沒有需要搬的資料');
  }
  if (e.target.id === 'signOut') {
    if (AUTH.token) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(AUTH.token), { method: 'POST' }).catch(() => {});
    AUTH.token = null; ls.set('g.tok', null); ls.set('g.everIn', false); G.mcp = null; setSync('login'); renderG(); toast('已登出 Google');
  }
});
}
