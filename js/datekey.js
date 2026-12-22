/*!
 * datekey.js — 日付キーの正規化モジュール（正規形: YYYY-MM-DD）
 *
 *   正規形    : YYYY-MM-DD（ISO 8601）
 *   互換で読む : YYYY_MM_DD（現行データの形式）/ YYYY/MM/DD / YYYY.MM.DD / YYYY-M-D
 *               "data/2026_08_16.csv" のような疑似ファイル名・パスも可
 *
 * 依存なし・ES5 寄り。window.DateKey を公開する。
 * 読み込み順: js/config.js の直後、js/utils.js より前。
 *   ・月別JSONの日付キーは loadMonthlyJSON で DateKey.normalizeRecordMap() に1回通す
 *   ・new Date('2026-08-16') は UTC 解釈になるので DateKey.toDate() を使う
 *   ・月別ファイル名は YYYY_MM.json のまま（アンダースコア）→ DateKey.toMonthKey()
 */
(function (root) {
  'use strict';

  var RE_CANON = /^(\d{4})-(\d{2})-(\d{2})$/;
  var RE_ANY = /^(\d{4})[-\/_.](\d{1,2})[-\/_.](\d{1,2})$/;
  var RE_INLINE = /(\d{4})[-\/_.](\d{1,2})[-\/_.](\d{1,2})/;
  var warned = {};

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function tagOf(v) { return Object.prototype.toString.call(v); }

  function isValidYmd(y, m, d) {
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    var dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function warnOnce(tag, msg) {
    if (warned[tag]) return;
    warned[tag] = true;
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[DateKey] ' + msg);
    }
  }

  function shallowCopy(o) {
    var c = {}, k;
    for (k in o) {
      if (Object.prototype.hasOwnProperty.call(o, k)) c[k] = o[k];
    }
    return c;
  }

  /**
   * 日付キー / 疑似ファイル名 / パスを YYYY-MM-DD に揃える。解釈できなければ null。
   *   '2026_08_16'          -> '2026-08-16'
   *   '2026-08-16'          -> '2026-08-16'
   *   '2026/8/6'            -> '2026-08-06'
   *   'data/2026_08_16.csv' -> '2026-08-16'
   *   '2026_08'             -> null（月キーは toMonthKey / normalizeMonth を使う）
   */
  function normalize(input) {
    if (input == null) return null;
    if (tagOf(input) === '[object Date]') return fromDate(input);
    var s = String(input).trim();
    if (!s) return null;
    var cut = s.search(/[?#]/);
    if (cut >= 0) s = s.slice(0, cut);

    var m = RE_ANY.exec(s);
    if (!m) {
      // パス・拡張子付き（"data/2026_08_16.csv" など）
      var slash = s.lastIndexOf('/');
      if (slash >= 0) s = s.slice(slash + 1);
      s = s.replace(/\.(csv|json|html?)$/i, '');
      m = RE_ANY.exec(s);
    }
    if (!m) return null;

    var y = +m[1], mo = +m[2], d = +m[3];
    if (!isValidYmd(y, mo, d)) return null;
    return y + '-' + pad2(mo) + '-' + pad2(d);
  }

  /** すでに正規形（YYYY-MM-DD）として妥当か */
  function isCanonical(input) {
    var m = RE_CANON.exec(String(input == null ? '' : input));
    return !!(m && isValidYmd(+m[1], +m[2], +m[3]));
  }

  /** 正規形でない旧形式（YYYY_MM_DD など）か */
  function isLegacy(input) {
    var n = normalize(input);
    return !!(n && String(input).trim() !== n);
  }

  /** 連結形式（YYYYMMDD） */
  function toCompact(input) {
    var k = normalize(input);
    return k ? k.replace(/-/g, '') : null;
  }

  /** ローカル時刻 0:00 の Date。new Date(dateKey) の代わりに使う（UTC 解釈を避ける） */
  function toDate(input) {
    var k = normalize(input);
    if (!k) return null;
    var p = k.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }

  /** Date → YYYY-MM-DD（ローカル時刻の年月日） */
  function fromDate(dt) {
    if (!dt || isNaN(dt.getTime())) return null;
    return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
  }

  /** 今日（端末のローカル日付）を YYYY-MM-DD で */
  function today() {
    return fromDate(new Date());
  }

  /** 日付キーに日数を加算して YYYY-MM-DD で返す（負数も可） */
  function addDays(input, n) {
    var dt = toDate(input);
    if (!dt) return null;
    dt.setDate(dt.getDate() + (+n || 0));
    return fromDate(dt);
  }

  /** 日付キー → 月別ファイル名のキー（YYYY_MM）。月ファイルはアンダースコアのまま */
  function toMonthKey(input) {
    var k = normalize(input);
    return k ? k.slice(0, 7).replace('-', '_') : null;
  }

  /** '2026-08' / '2026_8' / '2026/08' → '2026_08'。解釈できなければ null */
  function normalizeMonth(input) {
    var s = String(input == null ? '' : input).trim();
    if (!s) return null;
    s = s.replace(/\.(csv|json)$/i, '');
    var m = /^(\d{4})[-\/_](\d{1,2})$/.exec(s);
    if (!m) return null;
    var mo = +m[2];
    if (mo < 1 || mo > 12) return null;
    return m[1] + '_' + pad2(mo);
  }

  /**
   * 文字列中の日付部分だけを正規化し、前後の文字列はそのまま残す。
   *   'data/2026_08_16.csv' -> 'data/2026-08-16.csv'   （疑似ファイル名キー）
   *   '2026_08_16'          -> '2026-08-16'
   *   'daily/2026_08_16'    -> 'daily/2026-08-16'
   * 日付が含まれない・解釈できない場合は入力をそのまま返す。
   */
  function normalizeFile(input) {
    if (input == null) return input;
    var s = String(input);
    var m = RE_INLINE.exec(s);
    if (!m) return s;
    var key = normalize(m[0]);
    if (!key) return s;
    return s.slice(0, m.index) + key + s.slice(m.index + m[0].length);
  }

  /** file 一覧のソート用。形式が混在していても時系列順になる。解釈不能は末尾 */
  function compare(a, b) {
    var ka = normalize(a), kb = normalize(b);
    if (!ka && !kb) return 0;
    if (!ka) return 1;
    if (!kb) return -1;
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  }

  /**
   * 月別 JSON のトップレベル（日付キー → 台レコード配列）を正規化した新しいオブジェクトを返す。
   * 旧形式（YYYY_MM_DD）が混在していても YYYY-MM-DD に揃う。日付キー以外はそのまま残す。
   * 同じ日が両形式で存在した場合は「正規形（ハイフン）」を優先し、旧形式側を捨てる。
   *   DateKey.normalizeRecordMap.lastStats -> { renamed, dropped }
   */
  function normalizeRecordMap(raw) {
    if (!raw || typeof raw !== 'object' || Object.prototype.toString.call(raw) === '[object Array]') {
      return raw;
    }
    var out = {}, renamed = 0, dropped = 0;
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var nk = normalize(k);
      if (!nk) { out[k] = raw[k]; continue; }   // 日付キー以外はそのまま
      if (nk !== k) renamed++;
      if (Object.prototype.hasOwnProperty.call(out, nk)) {
        if (isCanonical(k)) {
          out[nk] = raw[k];                     // 正規形を優先
        } else {
          dropped++;
        }
        warnOnce('dup:' + nk, '同じ日が複数形式で存在しました。正規形を採用: ' + k + ' -> ' + nk);
        continue;
      }
      out[nk] = raw[k];
    }
    if (renamed) {
      warnOnce('renamed:' + renamed, '旧形式の日付キーを ' + renamed + ' 件 YYYY-MM-DD に正規化しました');
    }
    normalizeRecordMap.lastStats = { renamed: renamed, dropped: dropped };
    return out;
  }

  function isDateField(k) {
    return k === 'date' || k === 'date_key' || /(^|_)date$/.test(k);
  }

  /**
   * events.json の events 配列: 各要素の date / start_date / end_date / date_key を正規化。
   * 元の配列・要素は破壊しない（変更があった要素だけ複製）。
   */
  function normalizeEvents(events) {
    if (Object.prototype.toString.call(events) !== '[object Array]') return events;
    var out = new Array(events.length), changed = 0;
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev && typeof ev === 'object') {
        var copy = null, k, v, nk;
        for (k in ev) {
          if (!Object.prototype.hasOwnProperty.call(ev, k)) continue;
          if (!isDateField(k)) continue;
          v = ev[k];
          if (typeof v !== 'string') continue;
          nk = normalize(v);
          if (nk && nk !== v) {
            if (!copy) copy = shallowCopy(ev);
            copy[k] = nk;
            changed++;
          }
        }
        if (copy) ev = copy;
      }
      out[i] = ev;
    }
    if (changed) {
      warnOnce('events:' + changed, 'events の日付を ' + changed + ' 箇所 YYYY-MM-DD に正規化しました');
    }
    return out;
  }

  root.DateKey = {
    CANONICAL_FORMAT: 'YYYY-MM-DD',
    normalize: normalize,
    toIso: normalize,
    isCanonical: isCanonical,
    isLegacy: isLegacy,
    toCompact: toCompact,
    toDate: toDate,
    fromDate: fromDate,
    today: today,
    addDays: addDays,
    toMonthKey: toMonthKey,
    normalizeMonth: normalizeMonth,
    normalizeFile: normalizeFile,
    compare: compare,
    normalizeRecordMap: normalizeRecordMap,
    normalizeEvents: normalizeEvents
  };
})(typeof window !== 'undefined' ? window : this);
