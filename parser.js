// 中文口語日期時間解析：把「明天下午三點回電給王先生」拆成日期、時間、標題。
// 純函式，沒有依賴；瀏覽器用 window.parseQuick，Node 測試用 module.exports。
(function (root) {
  const CN = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const NUM = '[0-9０-９零〇一二兩三四五六七八九十]+';

  function toNum(s) {
    if (s == null || s === '') return NaN;
    s = String(s).replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s === '十') return 10;
    const i = s.indexOf('十');
    if (i >= 0) {
      const a = i === 0 ? 1 : CN[s[0]];
      const b = i === s.length - 1 ? 0 : CN[s[s.length - 1]];
      return a * 10 + b;
    }
    if (s.length === 1 && s in CN) return CN[s];
    return NaN;
  }

  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const hm = (h, m) => pad(h) + ':' + pad(m);
  const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
  const WD = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7 };

  function parseQuick(input, now) {
    now = now || new Date();
    let s = String(input || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/：/g, ':');
    let date = null, start = null, end = null, period = null;
    const hits = [];
    const take = (re, fn) => {
      const m = s.match(re);
      if (!m) return false;
      if (fn(m) === false) return false;
      hits.push(m[0]);
      let rest = s.slice(m.index + m[0].length);
      rest = rest.replace(/^\s*(之前|以前|前)(?![面方往後])/, ''); // 「週四前」＝截止日
      s = s.slice(0, m.index) + ' ' + rest;
      return true;
    };
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    // 1. 幾分鐘後 / 幾小時後 / 幾天後
    take(new RegExp('(' + NUM + '|半)\\s*個?\\s*(小時|鐘頭|分鐘|分|天)後'), m => {
      const n = m[1] === '半' ? 0.5 : toNum(m[1]);
      if (isNaN(n)) return false;
      if (m[2] === '天') { date = ymd(addDays(today, n)); return; }
      const mins = /小時|鐘頭/.test(m[2]) ? n * 60 : n;
      const t = new Date(now.getTime() + mins * 60000);
      date = ymd(t); start = hm(t.getHours(), t.getMinutes());
    });

    // 2. 今晚 / 明早 / 明晚 這類合體詞
    take(/(今晚|今早|明早|明晚|明天早上|明天晚上)/, m => {
      const w = m[1];
      date = ymd(addDays(today, w[0] === '明' ? 1 : 0));
      period = /晚/.test(w) ? '晚上' : '早上';
    });

    // 3. 相對日期
    if (!date) take(/(大後天|後天|明天|明日|今天|今日|昨天)/, m => {
      const off = { 大後天: 3, 後天: 2, 明天: 1, 明日: 1, 今天: 0, 今日: 0, 昨天: -1 }[m[1]];
      date = ymd(addDays(today, off));
    });

    // 4. 星期幾
    if (!date) take(/(下下|下個|下|這個|這|本)?\s*(週|周|星期|禮拜|拜)([一二三四五六日天1-7])/, m => {
      const target = WD[m[3]];
      const cur = today.getDay() === 0 ? 7 : today.getDay();
      let diff;
      if (!m[1]) { diff = (target - cur + 7) % 7; }
      else if (/^(這|本)/.test(m[1])) { diff = target - cur; }
      else if (m[1] === '下下') { diff = target - cur + 14; }
      else { diff = target - cur + 7; }
      date = ymd(addDays(today, diff));
    });

    // 5. X月X日 / X/X
    if (!date) take(new RegExp('(' + NUM + ')\\s*月\\s*(' + NUM + ')\\s*(日|號)?'), m => {
      const mo = toNum(m[1]), d = toNum(m[2]);
      if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return false;
      let x = new Date(today.getFullYear(), mo - 1, d);
      if (x < addDays(today, -30)) x = new Date(today.getFullYear() + 1, mo - 1, d);
      date = ymd(x);
    });
    if (!date) take(/(?:^|[^\d:])(\d{1,2})\/(\d{1,2})(?![\d:])/, m => {
      const mo = +m[1], d = +m[2];
      if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return false;
      let x = new Date(today.getFullYear(), mo - 1, d);
      if (x < addDays(today, -30)) x = new Date(today.getFullYear() + 1, mo - 1, d);
      date = ymd(x);
    });
    // 6. X號（本月，已過就下個月）
    if (!date) take(new RegExp('(' + NUM + ')\\s*(號|日)'), m => {
      const d = toNum(m[1]);
      if (!(d >= 1 && d <= 31)) return false;
      let x = new Date(today.getFullYear(), today.getMonth(), d);
      if (x < today) x = new Date(today.getFullYear(), today.getMonth() + 1, d);
      date = ymd(x);
    });

    // 7. 時段詞
    if (!period) take(/(凌晨|半夜|清晨|早上|上午|中午|下午|傍晚|晚上)/, m => { period = m[1]; });

    // 8. 時間
    const T = '(?:(\\d{1,2}):(\\d{2})|(' + NUM + ')\\s*(?:點鐘|點|時)\\s*(半|一刻|三刻|(' + NUM + ')\\s*分?)?)';
    const readT = (m, o) => {
      let h, mi = 0;
      if (m[o] != null) { h = +m[o]; mi = +m[o + 1]; }
      else {
        h = toNum(m[o + 2]);
        const x = m[o + 3];
        if (x === '半') mi = 30; else if (x === '一刻') mi = 15; else if (x === '三刻') mi = 45;
        else if (m[o + 4] != null) mi = toNum(m[o + 4]);
      }
      if (isNaN(h) || isNaN(mi) || h > 24 || mi > 59) return null;
      return [h, mi];
    };
    const fixH = (h, p) => {
      if (!p) return h;
      if (/下午|傍晚|晚上/.test(p) && h < 12) return h + 12;
      if (p === '中午' && h < 6) return h + 12;
      if (/凌晨|半夜/.test(p) && h === 12) return 0;
      return h;
    };
    take(new RegExp(T + '(?:\\s*(?:到|至|-|~|－|—)\\s*(下午|晚上)?\\s*' + T + ')?'), m => {
      const a = readT(m, 1);
      if (!a) return false;
      let sh = fixH(a[0], period);
      // 沒講時段的 1~6 點，多半是下午
      if (!period && sh >= 1 && sh <= 6) sh += 12;
      start = hm(sh % 24, a[1]);
      if (m[7] != null || m[9] != null) {
        const b = readT(m, 7);
        if (b) {
          let eh = fixH(b[0], m[6] || period);
          if (eh * 60 + b[1] <= sh * 60 + a[1] && eh < 12) eh += 12;
          end = hm(eh % 24, b[1]);
        }
      }
    });

    if (start && !date) {
      // 只講時間：已經過了就放明天
      const [h, mi] = start.split(':').map(Number);
      date = ymd(h * 60 + mi < now.getHours() * 60 + now.getMinutes() - 5 ? addDays(today, 1) : today);
    }

    let title = s.replace(/\s+/g, ' ').replace(/^[\s，,。、]+|[\s，,。、]+$/g, '').trim();
    if (!title) title = String(input || '').trim();
    return { title, date, start, end, hits };
  }

  root.parseQuick = parseQuick;
  if (typeof module !== 'undefined' && module.exports) module.exports = { parseQuick, toNum };
})(typeof window !== 'undefined' ? window : globalThis);
