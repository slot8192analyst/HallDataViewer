// ===================
// 狙い台ページ（AimSheet）
//
// 【方針A: 手で配置した機種だけをシートに載せる】
//   - placement[機種名] に値がある機種だけがシート（3ゾーン）に載る。
//   - 自動初期配置は廃止。基準日で新たに凹んだ機種は「未配置エリア」に出るだけ。
//     ユーザーがそこから3ゾーンへドラッグして初めてシートに載る（placementに記録）。
//   - ゾーンから「未配置」へ戻すと placement から削除＝シートから外れる。
//   - 未配置エリアは擬似ゾーン unplaced。画像出力・保存（掲載機種）には含めない。
//
// 【状態キー】
//   placement[機種名]      … 機種ごとのゾーン（top=1-50/high=51-100/other=101-200/last=201-）。キー集合=掲載機種。
//   perUnit[機種名_kubi]    … 個別バッジの手動ゾーン上書き（基準日をまたいで保持）
//   excluded[機種名_kubi]   … 個別バッジの「狙わない」グレーアウト
//   order[zoneId]          … ゾーン内の機種並び順（機種名ベース）
//   daysByMachine[機種名]   … 機種ごとの凹み判定日数（1〜7）。キー無し=「標準」（stdDays）。
//                            設定パネル（凹み設定）内の「機種ごとの凹み日数」ボードで割り振る。
//   stdDays                … 「標準」列の凹み日数（1〜7）。シートに保存する＝閲覧者のローカル設定に左右されない。
//   （基準日の扱いは廃止）狙い台シートは常に「TARGET日の前日から遡る」前日基準で集計する。
//                            集計期間の除外（イベント日/末尾0・5）も行わず、連続した日をそのまま集計する。
//                            旧シートの baseMode は読み込み時に無視する。
//   同一機種で同一kubiの台は存在しない前提（kubiキーは衝突しない）。
//
//   loadState() はページ初期化時（setupEvents）に一度だけ。render() では呼ばない。
//   旧データ（schemaVersion 無し）はローカル state を一度だけ白紙化する。
//     クラウド保存済みシートは cloudLoad で復元可能。
//
// TARGET（狙う日）はバッジ計算の基準日。TARGETを変えるとその前日までの実績でバッジ再計算し、
//   各台を機種ルール(placement)＋個別上書き(perUnit)に従って再割り当てする。
// PC: HTML5 Drag&Drop / スマホ: 長押しドラッグ＋タップメニュー。
// 保存: localStorage（自動）＋ Cloudflare D1（作成者ごと upsert）。
// ===================

var AimSheet = (function() {

    // ▼▼▼ ここをあなたの Worker URL に書き換える ▼▼▼
    var AIM_API_URL = 'https://aim-api.slot8192analyst.workers.dev/api/aim';
    // ▲▲▲ /api/aim まで含めること ▲▲▲

    var STORAGE_KEY = 'aimSheetState';
    var AUTHOR_KEY  = 'aimSheetAuthor';
    var SCHEMA_VERSION = 2;   // 方針A導入。1未満（=印なし）の旧データはローカルを白紙化する

    var WIN_RATE = 105;

    // 区分は「朝の入場順（抽選番号）」の範囲。
    // 内部IDは保存済みシート(クラウド/localStorage)との互換のため旧ID(top/high/other)を維持:
    //   top=1-50（旧:最優先） / high=51-100（旧:優先） / other=101-200（旧:その他） / last=201-（新規）
    var ZONES = [
        { id: 'top',    label: '1-50'    },
        { id: 'high',   label: '51-100'  },
        { id: 'other',  label: '101-200' },
        { id: 'last',   label: '201-'    }
    ];

    // 未配置エリア（擬似ゾーン）。placement には記録しない＝シート非掲載。
    var UNPLACED = 'unplaced';

    var KUBI_RANKS = [1, 2, 3, 4, 5];
    var DENT_DAYS = [1, 2, 3, 4, 5, 6, 7];   // 機種ごとに選べる凹み判定日数（列の並び順）
    var MAX_DENT_DAYS = DENT_DAYS[DENT_DAYS.length - 1];
    var LONGPRESS_MS = 350;
    var MOVE_TOLERANCE = 10;


    // ファイル名(data/2026_06_22.json 等) → 'YYYY-MM-DD'（date input 用）
    function fileToInputDate(file) {
        if (!file) return '';
        var dk = (typeof getDateKeyFromFilename === 'function') ? getDateKeyFromFilename(file) : null;
        if (!dk) {
            var m = String(file).match(/(\d{4})_(\d{2})_(\d{2})/);
            if (!m) return '';
            return m[1] + '-' + m[2] + '-' + m[3];
        }
        return dk.replace(/_/g, '-');
    }

    // 'YYYY-MM-DD' → 対応するファイル（存在しなければ null）
    //   ・実データがある日 → その実ファイル
    //   ・最新実データ日より後（未来日）→ 仮想ファイル（TARGETとして指定可能。データ無し）
    function inputDateToFile(val) {
        if (!val) return null;
        var key = val.replace(/-/g, '_'); // 2026_06_22
        var files = aimSortedFiles();
        for (var i = 0; i < files.length; i++) {
            var dk = (typeof getDateKeyFromFilename === 'function') ? getDateKeyFromFilename(files[i]) : null;
            if (dk === key) return files[i];
        }
        if (files.length && typeof VIRTUAL_FILE_PREFIX !== 'undefined') {
            var latestKey = (typeof getDateKeyFromFilename === 'function') ? getDateKeyFromFilename(files[0]) : null;
            if (latestKey && key > latestKey) return VIRTUAL_FILE_PREFIX + key + '.csv';   // YYYY_MM_DD は文字列比較で日付順
        }
        return null;
    }

    // TARGETが未来日（実データなし）か
    function isFutureTarget(file) {
        return !!file && typeof isVirtualFile === 'function' && isVirtualFile(file);
    }

    // TARGETに対応する「台一覧・集計の元になる実ファイル」。未来日は最新実データ日を使う。
    function dataFileOf(file) {
        if (isFutureTarget(file)) {
            var files = aimSortedFiles();
            return files.length ? files[0] : null;
        }
        return file;
    }

    function kubiMedal(kubi) {
        if (kubi === 1) return '💀🥇';
        if (kubi === 2) return '💀🥈';
        if (kubi === 3) return '💀🥉';
        return '💀' + kubi;
    }

    // ========== 状態 ==========
    var state = {
        placement: {},
        perUnit: {},
        excluded: {},
        order: {},
        daysByMachine: {},
        stdDays: 7,
        schemaVersion: SCHEMA_VERSION
    };

    var author = '';
    var cloudSheets = null;        // クラウドのシート一覧 [{author, date_key}]（null=未取得）
    var cloudListError = false;
    var deletingSheets = {};       // 削除中のシート（作成者名 → true）
    var builtRaw = {};
    var built = {};
    var currentFile = null;
    var aimDateFile = null;
    var reviewDateFile = null;
    var activeTab = 'create';
    var initialized = false;

    var reviewState = {
        placement: {},
        perUnit: {},
        excluded: {},
        daysByMachine: {},
        stdDays: 7
    };
    var reviewSheetSel = '__current__';
    var reviewCloudCache = {};

    function pickPersist() {
        return {
            placement: state.placement,
            perUnit: state.perUnit,
            excluded: state.excluded,
            order: state.order,
            daysByMachine: state.daysByMachine,
            stdDays: state.stdDays,
            schemaVersion: SCHEMA_VERSION
        };
    }

    // 旧シート（stdDays / baseMode が無い）用のフォールバック。
    // 従来は閲覧者のローカル凹み設定で計算していたので、無い場合だけそれに合わせて挙動を保つ。
    function legacyStdDays() {
        var d = (typeof MachineBadge !== 'undefined') ? MachineBadge.getBadgeDays() : 7;
        return sanitizeStdDays(d, 7);
    }
    // 標準日数の正規化（1〜7以外は fallback。ローカル設定が8日以上の場合は7日に丸める）
    function sanitizeStdDays(v, fallback) {
        var d = parseInt(v, 10);
        if (isNaN(d)) return fallback;
        if (d < DENT_DAYS[0]) return DENT_DAYS[0];
        if (d > MAX_DENT_DAYS) return MAX_DENT_DAYS;
        return d;
    }

    // 機種別日数マップの正規化（1〜7以外は捨てる）。クラウド/ローカルの不正値対策。
    function sanitizeDaysMap(src) {
        var out = {};
        if (!src || typeof src !== 'object') return out;
        Object.keys(src).forEach(function(m) {
            var d = parseInt(src[m], 10);
            if (DENT_DAYS.indexOf(d) !== -1) out[m] = d;
        });
        return out;
    }
    function applyPersist(p) {
        if (!p || typeof p !== 'object') return;
        state.placement      = p.placement      || {};
        state.perUnit        = p.perUnit        || {};
        state.excluded       = p.excluded       || {};
        state.order          = p.order          || {};
        state.daysByMachine  = sanitizeDaysMap(p.daysByMachine);   // 旧シートは無し=全機種「標準」
        state.stdDays        = sanitizeStdDays(p.stdDays, legacyStdDays());
        state.schemaVersion  = SCHEMA_VERSION;   // 取り込んだら最新版として扱う
    }

    function blankState() {
        state.placement = {}; state.perUnit = {}; state.excluded = {};
        state.order = {};
        state.daysByMachine = {};
        // 標準日数は白紙化しても現在値を保つ（ローカルに未設定ならローカル設定を初期値にする）
        state.stdDays = sanitizeStdDays(state.stdDays, legacyStdDays());
        state.schemaVersion = SCHEMA_VERSION;
    }

    // ========== ストレージ（ローカル） ==========

    function loadState() {
        state.stdDays = legacyStdDays();
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                var parsed = JSON.parse(raw);
                // 旧データ（方針A以前 / schemaVersion 無し）はローカルを一度だけ白紙化。
                // クラウド保存済みシートは cloudLoad で復元できる。
                if (!parsed || (parsed.schemaVersion || 0) < SCHEMA_VERSION) {
                    blankState();
                    saveState();
                } else {
                    applyPersist(parsed);
                }
            }
        } catch (e) {}
        try {
            author = localStorage.getItem(AUTHOR_KEY) || '';
        } catch (e) {}
    }

    function saveState() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(pickPersist())); } catch (e) {}
    }

    function saveAuthor() {
        try { localStorage.setItem(AUTHOR_KEY, author); } catch (e) {}
    }

    // ========== クラウド（D1 / Workers） ==========

    function dateKeyOfCurrent() {
        if (currentFile && typeof getDateKeyFromFilename === 'function') {
            try { return getDateKeyFromFilename(currentFile) || ''; } catch (e) {}
        }
        return currentFile ? currentFile.replace('data/', '').replace('.csv', '') : '';
    }

    function cloudSave() {
        if (!author) { alert('先に作成者名を入力してください。'); return; }
        var btn = document.getElementById('aimCloudSaveBtn');
        if (btn && btn.disabled) return;   // 連打防止
        if (btn) { btn.disabled = true; btn.classList.add('is-saving'); }

        fetch(AIM_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                author: author,
                dateKey: dateKeyOfCurrent(),
                data: pickPersist()
            })
        })
        .then(function(r) { return r.json(); })
        .then(function(res) {
            if (res && res.ok) {
                showSaveToast('保存しました！');
                refreshCloudList();
                notifySheetsChanged();
            } else {
                alert('保存に失敗しました: ' + (res && res.error ? res.error : '不明なエラー'));
            }
        })
        .catch(function(err) {
            alert('保存に失敗しました（通信エラー）: ' + err);
        })
        .finally(function() {
            if (btn) { btn.disabled = false; btn.classList.remove('is-saving'); }
        });
    }

    // 画面上部に出る保存完了の通知（"保存しました！"）
    function showSaveToast(msg) {
        var old = document.querySelector('.aim-save-toast');
        if (old) old.remove();
        var el = document.createElement('div');
        el.className = 'aim-save-toast';
        el.setAttribute('role', 'status');
        el.innerHTML = '<span class="aim-save-toast-icon" aria-hidden="true">✓</span>' + escapeHtml(msg);
        document.body.appendChild(el);
        requestAnimationFrame(function() { requestAnimationFrame(function() { el.classList.add('show'); }); });
        setTimeout(function() {
            el.classList.remove('show');
            setTimeout(function() { el.remove(); }, 350);
        }, 2000);
    }

    // 他タブ（島図）が持つシート一覧・本体のキャッシュを捨てさせる（保存・削除の直後に呼ぶ）
    function notifySheetsChanged() {
        try { window.dispatchEvent(new CustomEvent('aimSheetsChanged')); } catch (e) {}
    }

    function cloudLoad(targetAuthor) {
        if (!targetAuthor) return;
        if (!confirm(targetAuthor + ' さんのシートを読み込みます。\n現在の配置は上書きされます。よろしいですか?')) {
            return;
        }

        fetch(AIM_API_URL + '?author=' + encodeURIComponent(targetAuthor))
        .then(function(r) {
            if (!r.ok) throw new Error('not found');
            return r.json();
        })
        .then(function(res) {
            if (res && res.data) {
                applyPersist(res.data);
                saveState();
                render();   // 機種別日数が変わりうるのでバッジから再計算
                toast('☁️ ' + targetAuthor + ' さんのシートを読み込みました');
            }
        })
        .catch(function(err) {
            alert('読み込みに失敗しました: ' + err);
        });
    }

    // シートを削除（シート一覧の各行の🗑から呼ぶ）
    function cloudDelete(targetAuthor) {
        if (!targetAuthor || deletingSheets[targetAuthor]) return;
        if (!confirm('「' + targetAuthor + '」のシートをクラウドから削除します。\nこの操作は取り消せません。よろしいですか?')) {
            return;
        }
        deletingSheets[targetAuthor] = true;
        renderSheetMenu();

        fetch(AIM_API_URL + '?author=' + encodeURIComponent(targetAuthor), { method: 'DELETE' })
        .then(function(r) { return r.json(); })
        .then(function(res) {
            if (res && res.ok) {
                toast('🗑️ 「' + targetAuthor + '」を削除しました');
                if (cloudSheets) {
                    cloudSheets = cloudSheets.filter(function(s) { return s.author !== targetAuthor; });
                }
                delete reviewCloudCache[targetAuthor];
                if (reviewSheetSel === targetAuthor) reviewSheetSel = '__current__';
                refreshReviewSheetList();
                notifySheetsChanged();
            } else {
                alert('削除に失敗しました: ' + (res && res.error ? res.error : '不明なエラー'));
            }
        })
        .catch(function(err) {
            alert('削除に失敗しました（通信エラー）: ' + err);
        })
        .finally(function() {
            delete deletingSheets[targetAuthor];
            renderSheetMenu();
            refreshCloudList();   // サーバーの実状態に合わせ直す
        });
    }

    // ---- シート一覧メニュー（開く／🗑で削除） ----

    function refreshCloudList() {
        return fetch(AIM_API_URL)
        .then(function(r) { return r.json(); })
        .then(function(res) {
            cloudSheets = (res && res.sheets) ? res.sheets : [];
            cloudListError = false;
            renderSheetMenu();
        })
        .catch(function() {
            cloudListError = true;
            renderSheetMenu();
        });
    }

    function renderSheetMenu() {
        var panel = document.getElementById('aimSheetMenuPanel');
        if (!panel) return;
        if (cloudSheets === null && !cloudListError) {
            panel.innerHTML = '<div class="aim-sheet-empty">読み込み中...</div>';
            return;
        }
        if (cloudListError && !cloudSheets) {
            panel.innerHTML = '<div class="aim-sheet-empty">シート一覧を読み込めませんでした</div>';
            return;
        }
        if (!cloudSheets.length) {
            panel.innerHTML = '<div class="aim-sheet-empty">保存済みのシートはありません</div>';
            return;
        }
        panel.innerHTML = cloudSheets.map(function(s) {
            var busy = !!deletingSheets[s.author];
            var date = s.date_key ? String(s.date_key).replace(/^\d{4}_/, '').replace(/_/g, '/') : '';
            return '<div class="aim-sheet-item' + (busy ? ' is-busy' : '') + '">'
                + '<button type="button" class="aim-sheet-open" data-author="' + escapeAttr(s.author) + '"' + (busy ? ' disabled' : '') + '>'
                +   '<span class="aim-sheet-name">' + escapeHtml(s.author) + '</span>'
                +   (date ? '<span class="aim-sheet-date">' + escapeHtml(date) + '</span>' : '')
                + '</button>'
                + '<button type="button" class="aim-sheet-del" data-author="' + escapeAttr(s.author) + '"'
                +   ' title="このシートを削除" aria-label="' + escapeAttr(s.author) + ' を削除"' + (busy ? ' disabled' : '') + '>'
                +   (busy ? '<span class="aim-btn-spinner is-on" aria-hidden="true"></span>' : '🗑️')
                + '</button>'
                + '</div>';
        }).join('');
    }

    function isSheetMenuOpen() {
        var panel = document.getElementById('aimSheetMenuPanel');
        return !!(panel && !panel.hidden);
    }

    function openSheetMenu() {
        var panel = document.getElementById('aimSheetMenuPanel');
        var btn = document.getElementById('aimSheetMenuBtn');
        if (!panel || !btn) return;
        renderSheetMenu();
        panel.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        // 画面の右端からはみ出す場合は右揃えにする
        panel.classList.remove('align-right');
        if (panel.getBoundingClientRect().right > window.innerWidth - 8) panel.classList.add('align-right');
        refreshCloudList();   // 開くたびに最新化
    }

    function closeSheetMenu() {
        var panel = document.getElementById('aimSheetMenuPanel');
        var btn = document.getElementById('aimSheetMenuBtn');
        if (panel) panel.hidden = true;
        if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function toggleSheetMenu() {
        if (isSheetMenuOpen()) closeSheetMenu(); else openSheetMenu();
    }

    function toast(msg, isError) {
        if (typeof showCopyToast === 'function') { showCopyToast(msg, isError); return; }
        var meta = document.getElementById('aimMeta');
        if (meta) {
            meta.textContent = msg;
            setTimeout(function() { updateMeta(); }, 2000);
        }
    }

    // ========== 基準日の解決 / データロード ==========

    function aimSortedFiles() {
        return (typeof sortFilesByDate === 'function') ? sortFilesByDate(CSV_FILES, true) : [];
    }

    function resolveAimDateFile() {
        var files = aimSortedFiles();
        if (aimDateFile && files.indexOf(aimDateFile) !== -1) return aimDateFile;
        if (aimDateFile && isFutureTarget(aimDateFile) && files.length) {
            var key = virtualFileToDateKey(aimDateFile);
            var latestKey = getDateKeyFromFilename(files[0]);
            if (key && latestKey && key > latestKey) return aimDateFile;   // まだ未来日
            // その日のデータが入った（未来日→実データ化）。実ファイルに切り替える
            var real = inputDateToFile(String(key || '').replace(/_/g, '-'));
            if (real && files.indexOf(real) !== -1) { aimDateFile = real; return aimDateFile; }
        }
        // 既定のTARGET = 最新実データ日の翌日（狙い台は「これから狙う日」を指定して使う想定）
        var next = (typeof getVirtualNextFile === 'function') ? getVirtualNextFile() : null;
        aimDateFile = next || (files.length ? files[0] : null);
        return aimDateFile;
    }

    function resolveReviewDateFile() {
        var files = aimSortedFiles();
        if (reviewDateFile && files.indexOf(reviewDateFile) !== -1) return reviewDateFile;
        reviewDateFile = files.length ? files[0] : null;
        return reviewDateFile;
    }

    function ensureDataLoaded(file) {
        var loaders = [];
        file = dataFileOf(file);   // 未来日は最新実データ日の窓を読む
        if (!file) return Promise.resolve();

        var files = aimSortedFiles();
        var idx = files.indexOf(file);
        if (idx === -1) idx = 0;
        // 機種別に選べる最大日数(7)ぶんを先読みする
        // （振り返りで読むクラウドシートの機種別日数は事前に分からないため固定で見る）
        var days = MAX_DENT_DAYS;
        var windowFiles = files.slice(idx, idx + days + 1);

        var monthsToLoad = {};
        windowFiles.forEach(function(f) {
            if (dataCache && dataCache[f]) return;
            if (typeof getDateKeyFromFilename !== 'function') return;
            var dk = getDateKeyFromFilename(f);
            if (!dk) return;
            var ym = dk.substring(0, 7);
            monthsToLoad['data/' + ym + '.json'] = true;
        });

        if (typeof loadMonthlyJSON === 'function') {
            Object.keys(monthsToLoad).forEach(function(mf) {
                loaders.push(loadMonthlyJSON(mf).catch(function() {}));
            });
        }
        return Promise.all(loaders);
    }

    // 基準日の機種一覧（設置台数つき）
    function currentMachineOptions() {
        return (typeof getMachineOptionsForDate === 'function')
            ? getMachineOptionsForDate(dataFileOf(currentFile))
            : Object.keys(builtRaw).map(function(m) { return { value: m, count: builtRaw[m].length }; });
    }

    // ========== 作成: データ構築 ==========

    // 機種ごとの凹み日数（daysMap[機種名]、無ければ stdDays=シートの標準日数）でバッジを付与する。
    // 閲覧者のローカル設定（集計期間・基準日・除外）には依存しない。
    // 狙い台シートは常に前日基準（forceBase:'prev'）・除外なし（noExclude）で集計する。
    // 仮想日（メモ日）だけは起点が既に前日なので呼び出し側が forceBase:'current' を明示する。
    // assignBadges は機種内ランキングなので、日数が同じ機種ごとにまとめて計算して結合する。
    // 標準日数のグループを最後に計算し、MachineBadge の「集計に使った日」表示が標準日数の窓になるようにする。
    function assignBadgesPerMachine(rawData, file, daysMap, stdDays, extraOpts) {
        var col = MachineBadge.getTargetColumn();
        var groups = {};
        rawData.forEach(function(r) {
            var d = (daysMap && daysMap[r['機種名']]) || stdDays;
            if (!groups[d]) groups[d] = [];
            groups[d].push(r);
        });
        var keys = Object.keys(groups).map(Number).sort(function(a, b) {
            if (a === stdDays) return 1;
            if (b === stdDays) return -1;
            return a - b;
        });
        var out = [];
        keys.forEach(function(d) {
            out = out.concat(MachineBadge.assignBadges(groups[d], file, dataCache, col, Object.assign({ badgeDays: d, forceBase: 'prev', noExclude: true }, extraOpts || {}, { noExclude: true })));
        });
        return out;
    }

    function buildData() {
        builtRaw = {};
        if (typeof MachineBadge === 'undefined') { built = {}; return; }

        currentFile = resolveAimDateFile();

        // 未来日TARGET: 当日データが無いので、台一覧は最新実データ日のものを流用し、
        //   最新実データ日（=TARGETの前日）を含めて集計する（forceBase:'current'）。表示上は前日基準。
        var future = isFutureTarget(currentFile);
        var srcFile = dataFileOf(currentFile);
        if (!srcFile || !dataCache || !dataCache[srcFile]) { built = {}; return; }

        var rawData = dataCache[srcFile].map(function(r) { return Object.assign({}, r); });
        if (typeof addMechanicalRateToData === 'function') rawData = addMechanicalRateToData(rawData);
        var badged = assignBadgesPerMachine(rawData, srcFile, state.daysByMachine, state.stdDays,
            future ? { forceBase: 'current', displayBase: 'prev' } : { forceBase: 'prev' });

        badged.forEach(function(row) {
            var mb = row['_machineBadge'];
            if (!mb || mb.kubi === null || mb.kubi === undefined) return;
            if (KUBI_RANKS.indexOf(mb.kubi) === -1) return;
            var machine = row['機種名'] || '';
            if (!builtRaw[machine]) builtRaw[machine] = [];
            builtRaw[machine].push({
                machine: machine,
                num:     row['台番号'] || '',
                kubi:    mb.kubi,
                cumVal:  (mb.cumVal !== null && mb.cumVal !== undefined) ? mb.cumVal : null,
                diff:    parseInt(String(row['差枚']).replace(/,/g, '')) || 0
            });
        });

        Object.keys(builtRaw).forEach(function(m) {
            builtRaw[m].sort(function(a, b) { return a.kubi - b.kubi; });
        });

        built = builtRaw;
    }

    // 機種が「シートに載っている」か = placement にキーがあるか
    function isPlaced(machine) {
        return state.placement[machine] !== undefined;
    }

    // ========== 区分振り分け（共通） ==========

    function chipKey(machine, kubi) { return machine + '_' + kubi; }

    // 機種の「基準ゾーン」。未配置なら UNPLACED。
    function baseZoneOf(machine) {
        return isPlaced(machine) ? state.placement[machine] : UNPLACED;
    }

    function itemsForMachineInZone(machine, zoneId) {
        var items = built[machine] || [];
        var base = baseZoneOf(machine);
        var filtered = items.filter(function(it) {
            var pk = chipKey(machine, it.kubi);
            // perUnit は配置済み機種のみ有効（未配置機種に個別上書きは使わない）
            var z = (isPlaced(machine) && state.perUnit[pk] !== undefined) ? state.perUnit[pk] : base;
            return z === zoneId;
        });
        return filtered;
    }

    function reviewZoneOf(machine, kubi) {
        // 振り返りは保存シート（配置済み）が対象。placement に無ければ表示対象外。
        if (reviewState.placement[machine] === undefined) return null;
        var pk = chipKey(machine, kubi);
        if (reviewState.perUnit[pk] !== undefined) return reviewState.perUnit[pk];
        return reviewState.placement[machine] || 'other';
    }

    // 指定ゾーン（top/high/other/last/unplaced）に表示する機種一覧
    function machinesInZone(zoneId) {
        var present = Object.keys(built).filter(function(m) {
            return itemsForMachineInZone(m, zoneId).length > 0;
        });
        var saved = (state.order[zoneId] || []).filter(function(m) { return present.indexOf(m) !== -1; });
        var rest  = present.filter(function(m) { return saved.indexOf(m) === -1; });
        rest.sort(function(a, b) {
            var ai = itemsForMachineInZone(a, zoneId)[0];
            var bi = itemsForMachineInZone(b, zoneId)[0];
            var av = ai ? (ai.cumVal !== null ? ai.cumVal : ai.diff) : 0;
            var bv = bi ? (bi.cumVal !== null ? bi.cumVal : bi.diff) : 0;
            return av - bv;
        });
        return saved.concat(rest);
    }

    function shortNameOf(machine) {
        if (typeof getMachineShortName === 'function') {
            try { return getMachineShortName(machine) || machine; } catch (e) {}
        }
        return machine;
    }

    function valText(item) {
        var v = (item.cumVal !== null) ? item.cumVal : item.diff;
        return (v >= 0 ? '+' : '') + v.toLocaleString();
    }

    function zoneOfMachine(machine) { return baseZoneOf(machine); }

    // ========== 作成: 描画 ==========

    function renderChip(item) {
        var key = chipKey(item.machine, item.kubi);
        var isExcluded = !!state.excluded[key];
        var cls = 'aim-chip aim-chip-kubi-' + item.kubi + (isExcluded ? ' aim-chip-excluded' : '');
        return '<span class="' + cls + '"'
            + ' data-machine="' + escapeAttr(item.machine) + '"'
            + ' data-num="' + escapeAttr(item.num) + '"'
            + ' data-kubi="' + item.kubi + '">'
            + '<span class="aim-chip-rank">' + kubiMedal(item.kubi) + '</span>'
            + '<span class="aim-chip-num">' + escapeAttr(item.num) + '</span>'
            + '<span class="aim-chip-val">' + valText(item) + '</span>'
            + '</span>';
    }

    function renderCard(machine, zoneId) {
        var items = itemsForMachineInZone(machine, zoneId);
        var chips = items.map(renderChip).join('');
        return '<div class="aim-card" data-machine="' + escapeAttr(machine) + '" data-zone="' + zoneId + '">'
            + '<div class="aim-card-head">'
            + '<span class="aim-card-grip" aria-hidden="true">⠿</span>'
            + '<span class="aim-card-name">' + escapeHtml(shortNameOf(machine)) + '</span>'
            + (state.daysByMachine[machine] ? '<span class="aim-card-days" title="この機種の凹み判定日数">' + state.daysByMachine[machine] + '日</span>' : '')
            + '</div>'
            + '<div class="aim-card-chips">' + chips + '</div>'
            + '</div>';
    }

    function renderZoneHtml(zone) {
        var machines = machinesInZone(zone.id);
        var cards = machines.map(function(m) { return renderCard(m, zone.id); }).join('');
        var emptyHint = machines.length === 0 ? '<div class="aim-zone-empty">' + zone.emptyText + '</div>' : '';
        return '<div class="aim-zone aim-zone-' + zone.id + '" data-zone="' + zone.id + '">'
            + '<div class="aim-zone-head">'
            + '<span class="aim-zone-label">' + zone.label + '</span>'
            + '<span class="aim-zone-count">' + machines.length + '機種</span>'
            + '</div>'
            + '<div class="aim-zone-body" data-zone="' + zone.id + '">'
            + cards + emptyHint
            + '</div>'
            + '</div>';
    }

    function renderBoard() {
        var board = document.getElementById('aimBoard');
        if (!board) return;

        // 4ゾーン（入場順ブロック）
        var zonesHtml = ZONES.map(function(zone) {
            return renderZoneHtml({ id: zone.id, label: zone.label, emptyText: 'ここにドラッグ' });
        }).join('');

        // 未配置エリア（4つ目の擬似ゾーン）
        var unplacedHtml = renderZoneHtml({
            id: UNPLACED,
            label: '未配置（狙い対象外）',
            emptyText: '未配置の凹み台はありません'
        });

        board.innerHTML =
            '<div class="aim-board-zones">' + zonesHtml + '</div>'
            + '<div class="aim-unplaced-wrap">' + unplacedHtml + '</div>';

        bindDrag();
        bindChipToggle();
        bindCardTapMenu();
        updateMeta();
    }

    function updateMeta() {
        var dateLabel = currentFile && typeof formatDate === 'function' ? formatDate(currentFile) : (currentFile || '-');
        var days = state.stdDays;
        var base = '前日基準';
        var col  = (typeof MachineBadge !== 'undefined') ? MachineBadge.getTargetColumn() : '差枚';
        var meta = document.getElementById('aimMeta');
        var custom = Object.keys(state.daysByMachine).filter(function(m) { return builtRaw[m] !== undefined; }).length;
        if (meta) meta.textContent = 'TARGET ' + dateLabel + ' / 凹み判定: ' + days + '日累積' + (custom ? '（機種別' + custom + '機種）' : '') + '・' + base + '・' + col;
    }

    // ========== 設定パネル（凹み設定 + 機種ごとの凹み日数） ==========
    //   ① 凹み判定（MachineBadge 共通UI。集計期間=標準の日数）
    //   ② 機種ごとの凹み日数（標準 / 2〜7日 の列へ機種を割り振る）
    // 座らない機種は「未配置」エリアに置いておけば足りるため、機種の表示/除外機能は持たない。

    var daysDrag = null;   // 日数ボードで掴んでいる機種名（作成ボードの drag とは独立）

    function isSettingsPanelOpen() {
        var panel = document.getElementById('aimSettingsPanel');
        return !!(panel && panel.classList.contains('open'));
    }

    // 凹み判定設定フォームを描画してイベントを張る。
    // 日別タブなど他所で設定が変わっていても最新値が出るよう、パネルを開くたびに描画し直す。
    //   ・標準の凹み日数 … シート（state / クラウド保存）の設定。閲覧者のローカル設定は使わない。
    //   ・基準日の扱い（常に前日基準）・集計除外・表示順位 … 狙い台シートでは設定項目なし。
    function sheetCalcSettingsHtml() {
        var daysOpts = DENT_DAYS.map(function(d) {
            return '<option value="' + d + '"' + (d === state.stdDays ? ' selected' : '') + '>' + d + '日</option>';
        }).join('');
        return '<div class="mb-settings aim-sheet-calc">'
            + '<div class="mb-settings-item">'
            +   '<span>標準の凹み日数:</span>'
            +   '<select id="aimStdDays" class="mb-select">' + daysOpts + '</select>'
            + '</div>'
            + '</div>';
    }

    function renderBadgeSettings() {
        var mount = document.getElementById('aimBadgeSettings');
        if (!mount || typeof MachineBadge === 'undefined') return;
        // 集計期間・基準日・除外・除外時の集計・表示順位は狙い台シートでは使わない
        //（常にTARGETの前日から遡る連続日数で集計）。標準の凹み日数と集計内訳だけ出す。
        mount.innerHTML = sheetCalcSettingsHtml()
            + MachineBadge.renderSettingsHtml('aimMb', {
                hideDays: true, hideBase: true, hideExclude: true, hideFill: true, hideRank: true
            });

        var dSel = document.getElementById('aimStdDays');
        if (dSel) {
            dSel.addEventListener('change', function() {
                state.stdDays = sanitizeStdDays(dSel.value, state.stdDays);
                saveState();
                recompute();
                if (MachineBadge.renderWindowInfo) MachineBadge.renderWindowInfo('aimMb');
            });
        }
        MachineBadge.renderWindowInfo('aimMb');
    }

    // パネルが開いているときだけ、機種一覧に依存する日数ボードを描き直す
    function refreshPanelBody() {
        if (!isSettingsPanelOpen()) return;
        renderDaysBoard();
    }

    function toggleSettingsPanel() {
        var panel = document.getElementById('aimSettingsPanel');
        if (!panel) return;
        var open = panel.classList.toggle('open');
        var btn = document.getElementById('aimSettingsToggle');
        if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) {
            renderBadgeSettings();
            renderDaysBoard();
        }
    }

    // 機種ごとの台数（設置台数）を返す関数を作る
    function machineInstallCounter() {
        var countMap = {};
        currentMachineOptions().forEach(function(o) {
            if (o && o.value !== undefined) countMap[o.value] = (o.count !== undefined ? o.count : 0);
        });
        return function(m) {
            return (countMap[m] !== undefined) ? countMap[m] : (builtRaw[m] ? builtRaw[m].length : 0);
        };
    }

    // ---- ② 機種ごとの凹み日数ボード ----

    function renderDaysBoard() {
        var el = document.getElementById('aimDaysBoard');
        if (!el) return;

        var all = Object.keys(builtRaw);
        if (all.length === 0) {
            el.innerHTML = '<div class="aim-zone-empty">対象機種がありません</div>';
            return;
        }

        var installCount = machineInstallCounter();
        var stdDays = state.stdDays;

        // 0=標準列。以降 2〜7日
        var cols = [{ days: 0, label: '標準（' + stdDays + '日）' }].concat(DENT_DAYS.map(function(d) {
            return { days: d, label: d + '日' };
        }));
        var byCol = {};
        cols.forEach(function(c) { byCol[c.days] = []; });

        all.forEach(function(m) {
            var d = state.daysByMachine[m] || 0;
            (byCol[d] || byCol[0]).push(m);
        });

        var html = cols.map(function(c) {
            var machines = byCol[c.days].slice().sort(function(a, b) {
                var diff = installCount(b) - installCount(a);
                if (diff !== 0) return diff;
                return shortNameOf(a).localeCompare(shortNameOf(b), 'ja');
            });
            var chips = machines.map(function(m) {
                return '<span class="aim-days-chip" draggable="true" data-machine="' + escapeAttr(m) + '"'
                    + ' title="' + escapeAttr(m) + '">'
                    + '<span class="aim-days-chip-name">' + escapeHtml(shortNameOf(m)) + '</span>'
                    + '<span class="aim-days-chip-count">' + installCount(m) + '台</span>'
                    + '</span>';
            }).join('');
            var empty = machines.length === 0 ? '<div class="aim-zone-empty">ここにドラッグ</div>' : '';
            return '<div class="aim-days-col' + (c.days === 0 ? ' aim-days-col-std' : '') + '">'
                + '<div class="aim-days-col-head">'
                + '<span class="aim-days-col-label">' + c.label + '</span>'
                + '<span class="aim-zone-count">' + machines.length + '機種</span>'
                + '</div>'
                + '<div class="aim-days-col-body" data-days="' + c.days + '">' + chips + empty + '</div>'
                + '</div>';
        }).join('');

        el.innerHTML = html;

        el.querySelectorAll('.aim-days-chip').forEach(function(chip) {
            chip.addEventListener('dragstart', function(e) {
                daysDrag = chip.dataset.machine;
                e.dataTransfer.effectAllowed = 'move';
                try { e.dataTransfer.setData('text/plain', daysDrag); } catch (ex) {}
                chip.classList.add('aim-dragging');
            });
            chip.addEventListener('dragend', function() {
                chip.classList.remove('aim-dragging');
                clearDaysOver();
                daysDrag = null;
            });
            // タップ/クリック → 日数メニュー（スマホ用。PCでも使える）
            chip.addEventListener('click', function(e) {
                openDaysMenu(chip, { clientX: e.clientX, clientY: e.clientY });
            });
        });

        el.querySelectorAll('.aim-days-col-body').forEach(function(body) {
            body.addEventListener('dragover', function(e) {
                if (daysDrag === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                body.classList.add('aim-zone-over');
            });
            body.addEventListener('dragleave', function(e) {
                if (!body.contains(e.relatedTarget)) body.classList.remove('aim-zone-over');
            });
            body.addEventListener('drop', function(e) {
                e.preventDefault();
                var m = daysDrag;
                daysDrag = null;
                clearDaysOver();
                if (m === null) return;
                setMachineDays([m], parseInt(body.dataset.days, 10) || 0);
            });
        });
    }

    function clearDaysOver() {
        var board = document.getElementById('aimDaysBoard');
        if (!board) return;
        board.querySelectorAll('.aim-zone-over').forEach(function(z) { z.classList.remove('aim-zone-over'); });
    }

    // 機種群の凹み日数を一括設定（days=0 は「標準」に戻す）。1回だけ再計算する。
    function setMachineDays(machines, days) {
        var changed = false;
        machines.forEach(function(m) {
            var cur = state.daysByMachine[m] || 0;
            if (cur === days) return;
            if (days) state.daysByMachine[m] = days;
            else delete state.daysByMachine[m];
            changed = true;
        });
        if (!changed) return;
        saveState();
        recompute();
    }

    // 日数メニュー（機種チップをタップ）。見た目は作成ボードのカードメニューと共通。
    function openDaysMenu(chipEl, point) {
        closeCardMenu();
        var machine = chipEl.dataset.machine;
        var cur = state.daysByMachine[machine] || 0;
        var stdDays = state.stdDays;

        var menu = document.createElement('div');
        menu.className = 'aim-card-menu'; menu.id = 'aimCardMenu';
        var title = document.createElement('div');
        title.className = 'aim-card-menu-title';
        title.textContent = shortNameOf(machine) + ' の凹み日数';
        menu.appendChild(title);

        var targets = [{ days: 0, label: '標準（' + stdDays + '日）' }].concat(DENT_DAYS.map(function(d) {
            return { days: d, label: d + '日' };
        }));
        targets.forEach(function(t) {
            var btn = document.createElement('button');
            btn.className = 'aim-card-menu-item' + (t.days === cur ? ' current' : '');
            btn.textContent = (t.days === cur ? '✓ ' : '') + t.label;
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                if (t.days !== cur) setMachineDays([machine], t.days);
                closeCardMenu();
            });
            menu.appendChild(btn);
        });
        showFloatingMenu(menu, point);
    }

    // メニューを画面内に収めて表示し、外側クリックで閉じるよう登録
    function showFloatingMenu(menu, point) {
        document.body.appendChild(menu);
        var px = point && point.clientX ? point.clientX : (window.innerWidth / 2);
        var py = point && point.clientY ? point.clientY : (window.innerHeight / 2);
        var mw = menu.offsetWidth, mh = menu.offsetHeight;
        menu.style.left = Math.max(8, Math.min(px, window.innerWidth - mw - 8)) + 'px';
        menu.style.top  = Math.max(8, Math.min(py, window.innerHeight - mh - 8)) + 'px';
        setTimeout(function() {
            document.addEventListener('click', onDocClickCloseMenu, true);
            document.addEventListener('touchstart', onDocClickCloseMenu, true);
        }, 0);
    }

    // ========== ドラッグ統合 ==========

    var drag = null;

    function bindDrag() {
        var board = document.getElementById('aimBoard');
        if (!board) return;

        board.querySelectorAll('.aim-card').forEach(function(card) {
            card.setAttribute('draggable', 'true');
            card.addEventListener('dragstart', function(e) {
                if (e.target.closest('.aim-chip')) return;
                drag = { type: 'card', machine: card.dataset.machine, fromZone: card.dataset.zone };
                e.dataTransfer.effectAllowed = 'move';
                try { e.dataTransfer.setData('text/plain', 'card'); } catch (ex) {}
                card.classList.add('aim-dragging');
            });
            card.addEventListener('dragend', function() {
                card.classList.remove('aim-dragging'); clearDropMarkers(); drag = null;
            });
        });

        board.querySelectorAll('.aim-chip').forEach(function(chip) {
            chip.setAttribute('draggable', 'true');
            chip.addEventListener('dragstart', function(e) {
                e.stopPropagation();
                drag = { type: 'chip', machine: chip.dataset.machine, num: chip.dataset.num, kubi: parseInt(chip.dataset.kubi) };
                e.dataTransfer.effectAllowed = 'move';
                try { e.dataTransfer.setData('text/plain', 'chip'); } catch (ex) {}
                chip.classList.add('aim-dragging');
            });
            chip.addEventListener('dragend', function() {
                chip.classList.remove('aim-dragging'); clearDropMarkers(); drag = null;
            });
        });

        board.querySelectorAll('.aim-zone-body').forEach(function(zoneBody) {
            zoneBody.addEventListener('dragover', function(e) {
                e.preventDefault(); e.dataTransfer.dropEffect = 'move'; showDropMarker(zoneBody, e.clientY);
            });
            zoneBody.addEventListener('dragleave', function(e) {
                if (e.target === zoneBody) zoneBody.classList.remove('aim-zone-over');
            });
            zoneBody.addEventListener('drop', function(e) {
                e.preventDefault();
                var targetZone = zoneBody.dataset.zone;
                var beforeMachine = cardMachineAtY(zoneBody, e.clientY);
                clearDropMarkers();
                if (!drag || !targetZone) return;
                applyDrop(drag, targetZone, beforeMachine);
                drag = null;
            });
        });

        board.querySelectorAll('.aim-chip').forEach(function(chip) {
            chip.addEventListener('touchstart', function(e) { onTouchStart(e, 'chip'); }, { passive: false });
        });
        board.querySelectorAll('.aim-card').forEach(function(card) {
            card.addEventListener('touchstart', function(e) {
                if (e.target.closest('.aim-chip')) return;
                onTouchStart(e, 'card');
            }, { passive: false });
        });
    }

    var lp = null;

    function onTouchStart(e, kind) {
        cancelLongPress(); removeAllGhosts();
        var el = e.currentTarget;
        var t = e.touches[0];
        lp = { el: el, kind: kind, startX: t.clientX, startY: t.clientY, dragging: false, tapped: true, timer: null };
        lp.timer = setTimeout(function() { startTouchDrag(); }, LONGPRESS_MS);
        document.addEventListener('touchmove', onTouchMove, { passive: false });
        document.addEventListener('touchend', onTouchEnd, { passive: false });
        document.addEventListener('touchcancel', onTouchEnd, { passive: false });
    }

    function startTouchDrag() {
        if (!lp) return;
        lp.dragging = true; lp.tapped = false;
        var el = lp.el;
        if (lp.kind === 'chip') drag = { type: 'chip', machine: el.dataset.machine, num: el.dataset.num, kubi: parseInt(el.dataset.kubi) };
        else drag = { type: 'card', machine: el.dataset.machine, fromZone: el.dataset.zone };
        var ghost = el.cloneNode(true);
        ghost.classList.add('aim-touch-ghost'); ghost.classList.remove('aim-dragging');
        ghost.style.width = el.offsetWidth + 'px';
        document.body.appendChild(ghost);
        drag.ghost = ghost;
        moveGhost(lp.startX, lp.startY);
        el.classList.add('aim-dragging');
        if (navigator.vibrate) { try { navigator.vibrate(15); } catch (e) {} }
    }

    function onTouchMove(e) {
        if (!lp) return;
        var t = e.touches[0];
        if (!lp.dragging) {
            var dx = Math.abs(t.clientX - lp.startX), dy = Math.abs(t.clientY - lp.startY);
            if (dx > MOVE_TOLERANCE || dy > MOVE_TOLERANCE) {
                cancelLongPress(); detachTouchListeners(); lp = null;
            }
            return;
        }
        e.preventDefault();
        moveGhost(t.clientX, t.clientY);
        var zoneBody = zoneBodyAtPoint(t.clientX, t.clientY);
        clearDropMarkers();
        if (zoneBody) showDropMarker(zoneBody, t.clientY);
    }

    function onTouchEnd(e) {
        var wasDragging = lp && lp.dragging, wasTap = lp && lp.tapped, kind = lp ? lp.kind : null, el = lp ? lp.el : null;
        cancelLongPress(); detachTouchListeners();
        var point = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0] : null;
        if (wasDragging) {
            var zoneBody = point ? zoneBodyAtPoint(point.clientX, point.clientY) : null;
            removeAllGhosts();
            var localDrag = drag;
            clearDropMarkers(); cleanupDragClasses();
            if (localDrag && zoneBody) {
                var targetZone = zoneBody.dataset.zone;
                var beforeMachine = point ? cardMachineAtY(zoneBody, point.clientY) : null;
                applyDrop(localDrag, targetZone, beforeMachine);
            } else { renderBoard(); }
            drag = null; lp = null; return;
        }
        if (wasTap && el) {
            if (kind === 'chip') toggleChipExcluded(el.dataset.machine, parseInt(el.dataset.kubi));
            else openCardMenu(el, point);
        }
        lp = null;
    }

    function cancelLongPress() { if (lp && lp.timer) { clearTimeout(lp.timer); lp.timer = null; } }
    function detachTouchListeners() {
        document.removeEventListener('touchmove', onTouchMove, { passive: false });
        document.removeEventListener('touchend', onTouchEnd, { passive: false });
        document.removeEventListener('touchcancel', onTouchEnd, { passive: false });
    }
    function cleanupDragClasses() {
        var board = document.getElementById('aimBoard');
        if (!board) return;
        board.querySelectorAll('.aim-dragging').forEach(function(el) { el.classList.remove('aim-dragging'); });
    }
    function moveGhost(x, y) {
        if (!drag || !drag.ghost) return;
        drag.ghost.style.left = (x + 8) + 'px';
        drag.ghost.style.top  = (y + 8) + 'px';
    }
    function removeAllGhosts() {
        var g = document.querySelectorAll('.aim-touch-ghost');
        for (var i = 0; i < g.length; i++) if (g[i].parentNode) g[i].parentNode.removeChild(g[i]);
    }
    function zoneBodyAtPoint(x, y) {
        var el = document.elementFromPoint(x, y);
        return el && el.closest ? el.closest('.aim-zone-body') : null;
    }
    function cardMachineAtY(zoneBody, y) {
        var cards = Array.prototype.slice.call(zoneBody.querySelectorAll('.aim-card'));
        for (var i = 0; i < cards.length; i++) {
            var r = cards[i].getBoundingClientRect();
            if (y < r.top + r.height / 2) return cards[i].dataset.machine;
        }
        return null;
    }
    function showDropMarker(zoneBody, y) {
        clearDropMarkers();
        zoneBody.classList.add('aim-zone-over');
        var before = cardMachineAtY(zoneBody, y);
        var cards = zoneBody.querySelectorAll('.aim-card');
        if (before === null) { if (cards.length) cards[cards.length - 1].classList.add('aim-drop-after'); }
        else {
            var target = zoneBody.querySelector('.aim-card[data-machine="' + cssEsc(before) + '"]');
            if (target) target.classList.add('aim-drop-before');
        }
    }
    function clearDropMarkers() {
        var board = document.getElementById('aimBoard');
        if (!board) return;
        board.querySelectorAll('.aim-zone-over').forEach(function(z) { z.classList.remove('aim-zone-over'); });
        board.querySelectorAll('.aim-drop-before').forEach(function(c) { c.classList.remove('aim-drop-before'); });
        board.querySelectorAll('.aim-drop-after').forEach(function(c) { c.classList.remove('aim-drop-after'); });
    }

    // ========== カードのタップメニュー ==========

    function bindCardTapMenu() {
        var board = document.getElementById('aimBoard');
        if (!board) return;
        board.querySelectorAll('.aim-card').forEach(function(card) {
            card.addEventListener('click', function(e) {
                if (e.target.closest('.aim-chip')) return;
                if (drag) return;
                openCardMenu(card, { clientX: e.clientX, clientY: e.clientY });
            });
        });
    }

    function openCardMenu(cardEl, point) {
        closeCardMenu();
        var machine = cardEl.dataset.machine;
        var curZone = baseZoneOf(machine);
        var menu = document.createElement('div');
        menu.className = 'aim-card-menu'; menu.id = 'aimCardMenu';
        var title = document.createElement('div');
        title.className = 'aim-card-menu-title'; title.textContent = shortNameOf(machine) + ' を移動';
        menu.appendChild(title);

        // 4ゾーン + 未配置へ戻す
        var targets = ZONES.concat([{ id: UNPLACED, label: '未配置（外す）' }]);
        targets.forEach(function(z) {
            var btn = document.createElement('button');
            btn.className = 'aim-card-menu-item' + (z.id === curZone ? ' current' : '');
            var arrow = (z.id === UNPLACED) ? 'へ戻す' : 'へ';
            btn.textContent = (z.id === curZone ? '✓ ' : '') + z.label + arrow;
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                if (z.id !== curZone) {
                    moveMachineToZone(machine, z.id, null);
                }
                closeCardMenu();
            });
            menu.appendChild(btn);
        });
        showFloatingMenu(menu, point);
    }
    function onDocClickCloseMenu(e) {
        var menu = document.getElementById('aimCardMenu');
        if (menu && !menu.contains(e.target)) closeCardMenu();
    }
    function closeCardMenu() {
        var menu = document.getElementById('aimCardMenu');
        if (menu && menu.parentNode) menu.parentNode.removeChild(menu);
        document.removeEventListener('click', onDocClickCloseMenu, true);
        document.removeEventListener('touchstart', onDocClickCloseMenu, true);
    }

    // 機種をゾーンへ（unplaced なら placement から削除＝シートから外す）
    function moveMachineToZone(machine, targetZone, beforeMachine) {
        if (targetZone === UNPLACED) {
            delete state.placement[machine];
            clearPerUnit(machine);
            removeFromAllOrders(machine);
        } else {
            state.placement[machine] = targetZone;
            clearPerUnit(machine);
            reorderInZone(targetZone, machine, beforeMachine);
        }
        saveState();
        renderBoard();
    }

    // ========== ドロップ確定 ==========

    function applyDrop(payload, targetZone, beforeMachine) {
        if (payload.type === 'card') {
            moveMachineToZone(payload.machine, targetZone, beforeMachine);
            return;
        }
        // チップ単体
        if (payload.type === 'chip') {
            if (targetZone === UNPLACED) {
                // チップ単体を未配置へ：その機種ごと未配置に戻す（個別だけ未配置は表現できないため）
                moveMachineToZone(payload.machine, UNPLACED, null);
                return;
            }
            // 未配置機種のチップをゾーンへ落としたら、まず機種を配置済みにする
            if (!isPlaced(payload.machine)) {
                state.placement[payload.machine] = targetZone;
            }
            // 元のグループでの配置位置を保持する（バッジを分けても自動で下がらないように）
            // 並び順が未保存のグループは、変更前の表示順を先に確定させる
            ZONES.concat([{ id: UNPLACED }]).forEach(function(z) {
                if ((!state.order[z.id] || state.order[z.id].indexOf(payload.machine) === -1) && itemsForMachineInZone(payload.machine, z.id).length > 0) {
                    state.order[z.id] = machinesInZone(z.id);
                }
            });
            state.perUnit[chipKey(payload.machine, payload.kubi)] = targetZone;
            reorderInZone(targetZone, payload.machine, beforeMachine, true);
            saveState();
            renderBoard();
        }
    }

    // keepOtherZones=true: 機種内の一部チップだけ移す場合。他グループでの配置位置は維持する
    function reorderInZone(zoneId, machine, beforeMachine, keepOtherZones) {
        ZONES.concat([{ id: UNPLACED }]).forEach(function(z) {
            if (!state.order[z.id]) return;
            if (keepOtherZones && z.id !== zoneId) return;
            state.order[z.id] = state.order[z.id].filter(function(m) { return m !== machine; });
        });
        if (!state.order[zoneId]) state.order[zoneId] = machinesInZone(zoneId).filter(function(m) { return m !== machine; });
        var arr = state.order[zoneId];
        if (beforeMachine && beforeMachine !== machine && arr.indexOf(beforeMachine) !== -1) {
            arr.splice(arr.indexOf(beforeMachine), 0, machine);
        } else { arr.push(machine); }
    }

    function removeFromAllOrders(machine) {
        Object.keys(state.order).forEach(function(zid) {
            state.order[zid] = (state.order[zid] || []).filter(function(m) { return m !== machine; });
        });
    }

    function clearPerUnit(machine) {
        Object.keys(state.perUnit).forEach(function(k) {
            if (k.indexOf(machine + '_') === 0) delete state.perUnit[k];
        });
    }

    // ========== チップ除外トグル ==========

    function bindChipToggle() {
        var board = document.getElementById('aimBoard');
        if (!board) return;
        board.querySelectorAll('.aim-chip').forEach(function(chip) {
            var moved = false;
            chip.addEventListener('mousedown', function() { moved = false; });
            chip.addEventListener('dragstart', function() { moved = true; });
            chip.addEventListener('click', function(e) {
                if (moved) { moved = false; return; }
                e.stopPropagation();
                toggleChipExcluded(chip.dataset.machine, parseInt(chip.dataset.kubi));
            });
        });
    }

    function toggleChipExcluded(machine, kubi) {
        // 未配置機種はグレーアウト対象外（シートに載ってないため）
        if (!isPlaced(machine)) return;
        var key = chipKey(machine, kubi);
        if (state.excluded[key]) delete state.excluded[key];
        else state.excluded[key] = true;
        saveState();
        renderBoard();
    }

    // ========== 画像出力（3ゾーンのみ。未配置は含めない） ==========

    // 現在のボード（配置・除外・並び順）から出力用レイアウトを作る。
    //   layout = { zoneId: [ { machine, units: [ { num, kubi } ] } ] }
    function layoutFromState() {
        var layout = {};
        ZONES.forEach(function(zone) {
            layout[zone.id] = [];
            machinesInZone(zone.id).forEach(function(machine) {
                var items = itemsForMachineInZone(machine, zone.id).filter(function(it) {
                    return !state.excluded[chipKey(machine, it.kubi)];
                });
                if (!items.length) return;
                layout[zone.id].push({
                    machine: machine,
                    units: items.map(function(it) { return { num: it.num, kubi: it.kubi }; })
                });
            });
        });
        return layout;
    }

    function buildExportListEl(layout) {
        layout = layout || layoutFromState();
        var wrap = document.createElement('div');
        wrap.className = 'aim-export-list';
        var dateLabel = currentFile && typeof formatDate === 'function' ? formatDate(currentFile) : (currentFile || '-');
        var authorLabel = author ? '　作成: ' + author : '';
        
        // 凹み判定の条件（updateMeta と同じ取得ロジック）
        var days = state.stdDays;
        var base = '前日基準';
        var col  = (typeof MachineBadge !== 'undefined') ? MachineBadge.getTargetColumn() : '差枚';
        
        var hasCustomDays = ZONES.some(function(z) {
            return (layout[z.id] || []).some(function(row) { return !!state.daysByMachine[row.machine]; });
        });

        // 実際に集計に使った日の範囲（getLastWindowInfo）。windowFiles は新しい順。
        var windowText = '';
        if (typeof MachineBadge !== 'undefined' && MachineBadge.getLastWindowInfo) {
            var wi = MachineBadge.getLastWindowInfo();
            var wf = wi && wi.windowFiles ? wi.windowFiles : [];
            if (wf.length) {
                var fmt = (typeof formatDateShort === 'function')
                    ? formatDateShort
                    : function(f) { return String(f).replace('data/', '').replace('.csv', ''); };
                var rangeText = fmt(wf[wf.length - 1]) + '〜' + fmt(wf[0]);  // 最古〜最新
                windowText = rangeText + '（' + wf.length + '日）';
                if (wi.missingFiles && wi.missingFiles.length) {
                    windowText += ' ⚠未ロード' + wi.missingFiles.length + '日';
                }
            }
        }
    
        var head = document.createElement('div');
        head.className = 'aim-export-head';
        head.innerHTML =
              '<div class="aim-export-title">🎯 狙い台シート</div>'
            + '<div class="aim-export-sub">TARGET ' + escapeHtml(dateLabel) + escapeHtml(authorLabel) + '</div>'
            + '<div class="aim-export-meta">'
            +   '凹み判定: ' + escapeHtml(String(days)) + '日累積' + (hasCustomDays ? '（一部機種は個別の日数）' : '') + '・' + escapeHtml(base) + '・' + escapeHtml(col)
            +   (windowText ? '<br>集計期間: ' + escapeHtml(windowText) : '')
            + '</div>';
        wrap.appendChild(head);

        ZONES.forEach(function(zone) {
            var rows = layout[zone.id] || [];
            var section = document.createElement('div');
            section.className = 'aim-export-section aim-export-' + zone.id;
            var zoneHead = document.createElement('div');
            zoneHead.className = 'aim-export-zone-label';
            zoneHead.textContent = zone.label;
            section.appendChild(zoneHead);
            var anyRow = rows.length > 0;
            rows.forEach(function(r) {
                var row = document.createElement('div');
                row.className = 'aim-export-row';
                var name = document.createElement('span');
                name.className = 'aim-export-name';
                name.textContent = shortNameOf(r.machine)
                    + (state.daysByMachine[r.machine] ? '（' + state.daysByMachine[r.machine] + '日）' : '');
                row.appendChild(name);
                r.units.forEach(function(u) {
                    var unit = document.createElement('span');
                    var hasKubi = u.kubi !== null && u.kubi !== undefined;
                    unit.className = 'aim-export-unit aim-export-kubi-' + (hasKubi ? u.kubi : 0);
                    unit.textContent = (hasKubi ? kubiMedal(u.kubi) + ' ' : '') + u.num;
                    row.appendChild(unit);
                });
                section.appendChild(row);
            });
            if (!anyRow) {
                var empty = document.createElement('div');
                empty.className = 'aim-export-empty'; empty.textContent = '—';
                section.appendChild(empty);
            }
            wrap.appendChild(section);
        });
        return wrap;
    }

    // 1枚画像（PNG Blob）を生成して返す Promise。
    function renderExportBlob(layout) {
        return new Promise(function(resolve, reject) {
            if (typeof html2canvas === 'undefined') { reject(new Error('html2canvas 未読込')); return; }

            var holder = document.createElement('div');
            // -99999px ではなく、画面内だが見えない位置に置く（html2canvasの描画範囲対策）
            holder.style.position = 'fixed';
            holder.style.left = '0';
            holder.style.top = '0';
            holder.style.opacity = '0';
            holder.style.pointerEvents = 'none';
            holder.style.zIndex = '-1';

            var listEl = buildExportListEl(layout);
            holder.appendChild(listEl);
            document.body.appendChild(holder);

            // CSS変数を実値に解決してインラインへ焼き込む（html2canvasのvar()未解決対策）
            inlineComputedColors(listEl);

            // 背景色を実値で取得（listEl自身から取る方が確実）
            var bg = getComputedStyle(listEl).backgroundColor;
            if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') bg = '#1a1a2e';

            var cleanup = function() { if (holder.parentNode) holder.parentNode.removeChild(holder); };

            html2canvas(listEl, {
                backgroundColor: bg,
                scale: 2,
                useCORS: true,
                logging: false,
                width: listEl.offsetWidth,
                height: listEl.offsetHeight,
                windowWidth: listEl.offsetWidth,
                windowHeight: listEl.offsetHeight
            })
            .then(function(canvas) {
                cleanup();
                canvas.toBlob(function(blob) {
                    if (blob) resolve(blob); else reject(new Error('画像の変換に失敗'));
                }, 'image/png');
            })
            .catch(function(err) { cleanup(); reject(err); });
        });
    }

    // クリップボードが使えない環境（http・古いブラウザ等）用: 従来どおり PNG を保存する
    function downloadBlob(blob) {
        var dateStr = dateKeyOfCurrent() || 'aim';
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = '狙い台_' + dateStr + (author ? '_' + author : '') + '.png';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    }

    // 1枚画像を生成してクリップボードへコピー（LINE等にそのまま貼り付け可能）。
    // Safari はユーザー操作の直後でないとコピーできないため、ClipboardItem に Promise<Blob> を渡して
    // 「クリック → 生成中 → コピー」を1つの操作として扱う。
    //   layout 省略 = 現在のボード。テキスト出力は btnId='aimTextExportBtn' と layout を渡す。
    function copyImage(layout, btnId) {
        if (layout && typeof layout.preventDefault === 'function') layout = null;   // クリックイベントが渡された場合
        var btn = document.getElementById(btnId || 'aimExportImageBtn');
        if (btn && btn.disabled) return;   // 連打防止
        if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
        var done = function() { if (btn) { btn.disabled = false; btn.classList.remove('is-busy'); } };

        var canCopy = !!(navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined');
        var blobPromise = renderExportBlob(layout);

        if (!canCopy) {
            blobPromise.then(function(blob) {
                downloadBlob(blob);
                toast('この環境ではコピーできないため、画像を保存しました');
            }).catch(function(err) {
                console.error('画像出力エラー:', err);
                alert('画像の生成に失敗しました。');
            }).then(done);
            return;
        }

        var write;
        try {
            write = navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
        } catch (e) {
            // Promise を受け付けない実装: 生成を待ってから書き込む
            write = blobPromise.then(function(blob) {
                return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            });
        }
        write.then(function() {
            showSaveToast('画像をコピーしました！');
        }).catch(function(err) {
            console.error('画像コピーエラー:', err);
            // 生成は成功しているがコピーが拒否された場合は、保存にフォールバック
            blobPromise.then(function(blob) {
                downloadBlob(blob);
                toast('コピーできなかったため、画像を保存しました');
            }).catch(function() {
                alert('画像の生成に失敗しました。');
            });
        }).then(done);
    }

    // .aim-export-list 配下の要素について、computed な色を実値でインライン化する。
    // html2canvas が var(--...) を解決できないケースの保険。
    function inlineComputedColors(root) {
        var nodes = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
        nodes.forEach(function(el) {
            var cs = getComputedStyle(el);
            // 既に rgb()/rgba() に解決済みの computed 値をそのまま焼き込む
            el.style.color = cs.color;
            el.style.backgroundColor = cs.backgroundColor;
            if (cs.borderColor) el.style.borderColor = cs.borderColor;
        });
    }
    

    // ========== 振り返り（答え合わせ） ==========

    function buildReviewKubiList(reviewFile) {
        if (typeof MachineBadge === 'undefined') return [];
        if (!reviewFile || !dataCache || !dataCache[reviewFile]) return [];

        var list = [];
        var rawData = dataCache[reviewFile].map(function(r) { return Object.assign({}, r); });
        if (typeof addMechanicalRateToData === 'function') rawData = addMechanicalRateToData(rawData);
        // 答え合わせ日の「前日まで」の実績で判定（シートの日数。閲覧者のローカル設定は使わない）
        var badged = assignBadgesPerMachine(rawData, reviewFile, reviewState.daysByMachine, reviewState.stdDays, { forceBase: 'prev', noExclude: true });

        badged.forEach(function(row) {
            var mb = row['_machineBadge'];
            if (!mb || mb.kubi === null || mb.kubi === undefined) return;
            if (KUBI_RANKS.indexOf(mb.kubi) === -1) return;
            list.push({
                machine: row['機種名'] || '',
                num:     row['台番号'] || '',
                kubi:    mb.kubi
            });
        });
        return list;
    }

    function reviewDayDataMap(reviewFile) {
        var map = {};
        if (!reviewFile || !dataCache || !dataCache[reviewFile]) return map;
        var rows = dataCache[reviewFile];
        var withRate = (typeof addMechanicalRateToData === 'function') ? addMechanicalRateToData(rows) : rows;
        withRate.forEach(function(row) {
            var num = String(row['台番号'] || '');
            map[num] = {
                machine: row['機種名'] || '',
                games:   parseInt(String(row['G数']).replace(/,/g, '')) || 0,
                diff:    parseInt(String(row['差枚']).replace(/,/g, '')) || 0,
                rate:    (row['機械割'] !== null && row['機械割'] !== undefined && !isNaN(row['機械割'])) ? row['機械割'] : null
            };
        });
        return map;
    }

    function buildReviewResult(reviewFile) {
        var kubiList = buildReviewKubiList(reviewFile);
        var dayMap = reviewDayDataMap(reviewFile);

        var byZone = { top: [], high: [], other: [], last: [] };

        kubiList.forEach(function(it) {
            // 振り返り対象はシートに載っている機種のみ（未配置は対象外）
            var zone = reviewZoneOf(it.machine, it.kubi);
            if (zone === null) return;

            var key = chipKey(it.machine, it.kubi);
            if (reviewState.excluded[key]) return;

            if (!byZone[zone]) byZone[zone] = [];

            var day = dayMap[String(it.num)];
            var hasData = !!day;
            var rate = hasData ? day.rate : null;
            var hit = (hasData && rate !== null) ? (rate >= WIN_RATE) : null;

            byZone[zone].push({
                machine: it.machine,
                num:     it.num,
                kubi:    it.kubi,
                hasData: hasData,
                games:   hasData ? day.games : null,
                diff:    hasData ? day.diff  : null,
                rate:    rate,
                hit:     hit
            });
        });

        Object.keys(byZone).forEach(function(z) {
            byZone[z].sort(function(a, b) {
                var ar = (a.rate === null) ? -Infinity : a.rate;
                var br = (b.rate === null) ? -Infinity : b.rate;
                return br - ar;
            });
        });

        return byZone;
    }

    function zoneHitStats(rows) {
        var denom = 0, hit = 0;
        rows.forEach(function(r) {
            if (r.hasData && r.hit !== null) {
                denom++;
                if (r.hit) hit++;
            }
        });
        return { denom: denom, hit: hit, rate: denom > 0 ? (hit / denom * 100) : null };
    }

    function fmtRate(v) {
        return (v === null || v === undefined || isNaN(v)) ? '-' : v.toFixed(2) + '%';
    }
    function fmtHitRate(v) {
        return (v === null) ? '-' : v.toFixed(1) + '%';
    }

    function refreshReviewSheetList() {
        var sel = document.getElementById('aimReviewSheetSelect');
        if (!sel) return Promise.resolve();

        return fetch(AIM_API_URL)
            .then(function(r) { return r.json(); })
            .then(function(res) {
                var sheets = (res && res.sheets) ? res.sheets : [];
                var opts = ['<option value="__current__">現在の作成タブの配置</option>'];
                sheets.forEach(function(s) {
                    var dateTxt = s.date_key ? '（' + s.date_key.replace(/_/g, '/') + '）' : '';
                    opts.push('<option value="' + escapeAttr(s.author) + '">'
                        + escapeHtml(s.author + dateTxt) + '</option>');
                });
                sel.innerHTML = opts.join('');
                sel.value = reviewSheetSel;
                if (sel.value !== reviewSheetSel) {
                    reviewSheetSel = '__current__';
                    sel.value = '__current__';
                }
            })
            .catch(function() {
                sel.innerHTML = '<option value="__current__">現在の作成タブの配置</option>';
                sel.value = '__current__';
                reviewSheetSel = '__current__';
            });
    }

    function loadReviewState() {
        if (reviewSheetSel === '__current__') {
            reviewState.placement      = Object.assign({}, state.placement);
            reviewState.perUnit        = Object.assign({}, state.perUnit);
            reviewState.excluded       = Object.assign({}, state.excluded);
            reviewState.daysByMachine = Object.assign({}, state.daysByMachine);
            reviewState.stdDays       = state.stdDays;
            return Promise.resolve();
        }

        if (reviewCloudCache[reviewSheetSel]) {
            applyToReviewState(reviewCloudCache[reviewSheetSel]);
            return Promise.resolve();
        }

        return fetch(AIM_API_URL + '?author=' + encodeURIComponent(reviewSheetSel))
            .then(function(r) {
                if (!r.ok) throw new Error('not found');
                return r.json();
            })
            .then(function(res) {
                var data = (res && res.data) ? res.data : null;
                reviewCloudCache[reviewSheetSel] = data || {};
                applyToReviewState(data);
            })
            .catch(function() {
                applyToReviewState(null);
            });
    }

    function applyToReviewState(data) {
        data = data || {};
        reviewState.placement      = data.placement      || {};
        reviewState.perUnit        = data.perUnit        || {};
        reviewState.excluded       = data.excluded       || {};
        reviewState.daysByMachine = sanitizeDaysMap(data.daysByMachine);
        reviewState.stdDays       = sanitizeStdDays(data.stdDays, legacyStdDays());
    }

    function renderReview() {
        var reviewFile = resolveReviewDateFile();
        syncReviewDateNav();

        var summaryEl = document.getElementById('aimReviewSummary');
        var bodyEl    = document.getElementById('aimReviewBody');
        if (!summaryEl || !bodyEl) return;

        if (!reviewFile || !dataCache || !dataCache[reviewFile]) {
            summaryEl.innerHTML = '';
            bodyEl.innerHTML = '<div class="aim-empty-guide">答え合わせ日のデータが読み込めませんでした。</div>';
            return;
        }

        loadReviewState().then(function() {
            var byZone = buildReviewResult(reviewFile);

            var allRows = byZone.top.concat(byZone.high).concat(byZone.other).concat(byZone.last);
            var totalStats = zoneHitStats(allRows);

            var summaryCards = [];
            summaryCards.push(
                '<div class="aim-review-stat aim-review-stat-total">'
                + '<div class="aim-review-stat-label">全体的中率</div>'
                + '<div class="aim-review-stat-value">' + fmtHitRate(totalStats.rate) + '</div>'
                + '<div class="aim-review-stat-sub">' + totalStats.hit + ' / ' + totalStats.denom + ' 台</div>'
                + '</div>'
            );
            ZONES.forEach(function(zone) {
                var st = zoneHitStats(byZone[zone.id] || []);
                summaryCards.push(
                    '<div class="aim-review-stat aim-review-stat-' + zone.id + '">'
                    + '<div class="aim-review-stat-label">' + zone.label + '</div>'
                    + '<div class="aim-review-stat-value">' + fmtHitRate(st.rate) + '</div>'
                    + '<div class="aim-review-stat-sub">' + st.hit + ' / ' + st.denom + ' 台</div>'
                    + '</div>'
                );
            });
            summaryEl.innerHTML = '<div class="aim-review-stats">' + summaryCards.join('') + '</div>'
                + '<div class="aim-review-note">的中 = 機械割 ' + WIN_RATE + '% 以上（設定4相当）。母数はデータがある台のみ。</div>';

            var html = ZONES.map(function(zone) {
                var rows = byZone[zone.id] || [];
                var st = zoneHitStats(rows);
                var tableRows = rows.map(function(r) {
                    if (!r.hasData) {
                        return '<tr class="aim-review-nodata">'
                            + '<td>' + kubiMedal(r.kubi) + '</td>'
                            + '<td>' + escapeHtml(shortNameOf(r.machine)) + '</td>'
                            + '<td>' + escapeHtml(r.num) + '</td>'
                            + '<td colspan="3" class="aim-review-nodata-cell">この日はデータなし（撤去/移動など）</td>'
                            + '<td>-</td>'
                            + '</tr>';
                    }
                    var diffCls = r.diff > 0 ? 'plus' : (r.diff < 0 ? 'minus' : '');
                    var rateCls = (r.rate !== null && r.rate >= 100) ? 'plus' : 'minus';
                    var hitBadge = r.hit
                        ? '<span class="aim-hit-badge hit">⭕ 的中</span>'
                        : '<span class="aim-hit-badge miss">✕</span>';
                    return '<tr>'
                        + '<td>' + kubiMedal(r.kubi) + '</td>'
                        + '<td>' + escapeHtml(shortNameOf(r.machine)) + '</td>'
                        + '<td>' + escapeHtml(r.num) + '</td>'
                        + '<td>' + r.games.toLocaleString() + '</td>'
                        + '<td class="' + diffCls + '">' + (r.diff >= 0 ? '+' : '') + r.diff.toLocaleString() + '</td>'
                        + '<td class="' + rateCls + '">' + fmtRate(r.rate) + '</td>'
                        + '<td>' + hitBadge + '</td>'
                        + '</tr>';
                }).join('');

                var emptyRow = rows.length === 0
                    ? '<tr><td colspan="7" class="aim-review-empty-cell">対象台なし</td></tr>'
                    : '';

                return '<div class="aim-review-zone aim-review-zone-' + zone.id + '">'
                    + '<div class="aim-review-zone-head">'
                    + '<span class="aim-review-zone-label">' + zone.label + '</span>'
                    + '<span class="aim-review-zone-hit">的中率 ' + fmtHitRate(st.rate) + '（' + st.hit + '/' + st.denom + '）</span>'
                    + '</div>'
                    + '<div class="table-wrapper">'
                    + '<table class="aim-review-table">'
                    + '<thead><tr><th>順位</th><th>機種</th><th>台番号</th><th>G数</th><th>差枚</th><th>機械割</th><th>判定</th></tr></thead>'
                    + '<tbody>' + tableRows + emptyRow + '</tbody>'
                    + '</table>'
                    + '</div>'
                    + '</div>';
            }).join('');

            bodyEl.innerHTML = html;
        });
    }

    function syncReviewDateNav() {
        var files = aimSortedFiles();
        var cur = resolveReviewDateFile();

        var input = document.getElementById('aimReviewDateSelect');
        if (input) {
            input.value = fileToInputDate(cur);
            if (files.length) {
                input.max = fileToInputDate(files[0]);
                input.min = fileToInputDate(files[files.length - 1]);
            }
        }
        var label = document.getElementById('aimReviewDateLabel');
        if (label) {
            var txt = '';
            if (cur && typeof getDayOfWeek === 'function' && typeof getDayOfWeekName === 'function') {
                try { txt = '（' + getDayOfWeekName(getDayOfWeek(cur)) + '）'; } catch (e) {}
            }
            label.textContent = txt;
        }
    }

    function gotoReviewFile(inputVal) {
        var file = inputDateToFile(inputVal);
        if (!file) {
            toast('その日のデータが存在しません。最新日を表示します。');
            reviewDateFile = aimSortedFiles()[0] || null;
        } else {
            reviewDateFile = file;
        }
        ensureDataLoaded(reviewDateFile).then(function() {
            renderReview();
        });
    }

    // ========== タブ切替 ==========

    function switchTab(tab) {
        activeTab = (tab === 'review') ? 'review' : 'create';

        var createView = document.getElementById('aimCreateView');
        var reviewView = document.getElementById('aimReviewView');
        if (createView) createView.style.display = (activeTab === 'create') ? '' : 'none';
        if (reviewView) reviewView.style.display = (activeTab === 'review') ? '' : 'none';

        document.querySelectorAll('.aim-tab').forEach(function(btn) {
            btn.classList.toggle('active', btn.dataset.aimTab === activeTab);
        });

        if (activeTab === 'review') {
            var file = resolveReviewDateFile();
            Promise.all([
                ensureDataLoaded(file),
                refreshReviewSheetList()
            ]).then(function() { renderReview(); });
        } else {
            render();
        }
    }

    // ========== ページ表示（作成ビュー） ==========

    // 取得済みデータから作り直して画面へ反映（データのロードはしない）。
    // 機種別日数の変更など、追加ロード不要な再計算で使う。
    function recompute() {
        buildData();

        var board   = document.getElementById('aimBoard');
        var guide   = document.getElementById('aimEmptyGuide');
        var hasData = Object.keys(builtRaw).length > 0;

        if (guide) guide.style.display = hasData ? 'none' : 'block';
        if (board) board.style.display = hasData ? '' : 'none';

        if (hasData) renderBoard();   // 方針A: 自動初期配置はしない。未配置は未配置エリアへ。
        else updateMeta();

        refreshPanelBody();
        return hasData;
    }

    function render() {
        var file = resolveAimDateFile();
        return ensureDataLoaded(file).then(function() {
            var hasData = recompute();

            syncDateNav();
            syncAuthorInput();
            refreshCloudList();

            // 設定パネルの「集計に使った日」を更新
            if (hasData && typeof MachineBadge !== 'undefined' && MachineBadge.renderWindowInfo) {
                MachineBadge.renderWindowInfo('aimMb');
            }
        });
    }

    function open()  { return render(); }
    function close() { closeCardMenu(); removeAllGhosts(); clearDropMarkers(); }

    function resetPlacement() {
        if (!confirm('シートを白紙に戻しますか?（配置・除外・並び順・機種別の凹み日数がすべてクリアされます）')) return;
        blankState();
        saveState();
        buildData();
        renderBoard();   // 全機種が未配置エリアに並ぶ
    }

    // ========== テキストからシート出力 ==========
    //   書式:
    //     1-50            ← グループ見出し（ZONES の label と同じ）
    //     ・720,721       ← 台番号をカンマ区切り（1行=1機種のイメージ。複数行OK）
    //     ・1021,1022
    //     51-100
    //     ・700,769
    //   ・上に書いた機種ほどグループ内の優先度が高い（= order[zone] の並び順）
    //   ・ボードの配置は変更しない。テキストの内容で配置した「想定」のシート画像を作ってコピーする。
    //   ・💀バッジの有無は問わない（当日データにある台なら何でも書ける）。バッジは行の左から 💀1, 💀2, … と付ける
    //   ・同じ機種の台は、グループごとに1行にまとめる
    //   ・解釈できない行／データに無い台などは issues に溜め、ポップアップで確認する

    function buildTextTemplate() {
        return ZONES.map(function(z) { return z.label + '\n・'; }).join('\n') + '\n';
    }

    function copyTextToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text);
        }
        return new Promise(function(resolve, reject) {
            try {
                var ta = document.createElement('textarea');
                ta.value = text;
                ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
                document.body.appendChild(ta);
                ta.select();
                var ok = document.execCommand('copy');
                document.body.removeChild(ta);
                if (ok) resolve(); else reject(new Error('copy failed'));
            } catch (e) { reject(e); }
        });
    }

    // ta: テンプレートをコピーできなかった場合に書き込む入力欄（省略時は狙い台タブの入力欄）
    function copyTextTemplate(ta) {
        var tpl = buildTextTemplate();
        copyTextToClipboard(tpl).then(function() {
            toast('📋 テンプレートをコピーしました。入力欄に貼り付けて台番号を書いてください');
        }).catch(function() {
            // コピーできない環境では入力欄に直接入れる
            if (!ta || !ta.tagName) ta = document.getElementById('aimTextInput');
            if (ta && !ta.value.trim()) {
                ta.value = tpl;
                ta.dispatchEvent(new Event('input'));
                toast('コピーできなかったため、入力欄にテンプレートを入れました', true);
            } else {
                toast('コピーに失敗しました', true);
            }
        });
    }

    // 全角→半角・各種ハイフンの統一
    function normalizeTextLine(s) {
        s = String(s || '');
        try { s = s.normalize('NFKC'); } catch (e) {}
        return s.replace(/[ー−‐‑‒–—―〜~]/g, '-').trim();
    }

    // 台番号 → { num, machine }。データにある全台が対象（💀バッジの有無は問わない）。
    //   先頭ゼロ違いも同一視する。
    function unitLookupKey(num) {
        var n = String(num).trim();
        return /^\d+$/.test(n) ? String(parseInt(n, 10)) : n;
    }

    function unitInfoMapFromRows(rows) {
        var map = {};
        (rows || []).forEach(function(r) {
            var num = String(r['台番号'] === undefined || r['台番号'] === null ? '' : r['台番号']).trim();
            if (!num) return;
            map[unitLookupKey(num)] = { num: num, machine: r['機種名'] || '' };
        });
        return map;
    }

    // 狙い台タブ: 作成タブのTARGET日のデータ
    function currentDataRows() {
        var src = dataFileOf(currentFile);
        return (src && dataCache && dataCache[src]) ? dataCache[src] : [];
    }

    // 💀バッジは「その行で左から何番目に書いたか」で決める（左から 💀1, 💀2, 💀3 …。KUBI_RANKS の範囲まで）。
    //   実データのバッジは使わない＝バッジが付いていない台でも💀を付けられる。
    function parseTextSheet(text, unitMap) {
        var res = { zones: {}, issues: [], total: 0 };
        ZONES.forEach(function(z) { res.zones[z.id] = []; });

        var labelToZone = {};
        ZONES.forEach(function(z) { labelToZone[normalizeTextLine(z.label)] = z.id; });

        unitMap = unitMap || unitInfoMapFromRows(currentDataRows());
        var seen = {};           // 台番号 → 最初に書かれた {label, line}
        var curZone = null;      // 現在の見出しのゾーンID（null=未指定 or 不明な見出し）
        var curLabel = '';
        var headingState = 'none';   // none=見出し前 / ok / bad
        var lines = String(text).split(/\r\n|\r|\n/);

        function issue(lineNo, msg) { res.issues.push({ line: lineNo, msg: msg }); }

        lines.forEach(function(raw, idx) {
            var lineNo = idx + 1;
            var line = normalizeTextLine(raw);
            if (!line) return;

            var bullet = /^[・•●◦*]+/.test(line);
            var body = bullet ? line.replace(/^[・•●◦*]+\s*/, '') : line;

            // 見出し行（箇条書きではなく「数字-数字」「数字-」の形）
            if (!bullet) {
                var hm = line.match(/^[【\[(]?\s*(\d+)\s*-\s*(\d*)\s*[】\])]?\s*[:：]?$/);
                if (hm) {
                    var label = hm[1] + '-' + hm[2];
                    if (labelToZone[label]) {
                        curZone = labelToZone[label]; curLabel = label; headingState = 'ok';
                    } else {
                        curZone = null; headingState = 'bad';
                        issue(lineNo, '「' + raw.trim() + '」は対応していないグループ見出しです（使えるのは '
                            + ZONES.map(function(z) { return z.label; }).join(' / ') + '）。この下の台番号は読み込みません');
                    }
                    return;
                }
                // 「・」無しで台番号だけ書かれた行も許容
                if (!/^[\d,\s、]+$/.test(line)) {
                    issue(lineNo, '「' + raw.trim() + '」は解釈できない行です（グループ見出し、または「・台番号,台番号」の形で書いてください）');
                    return;
                }
            }

            var tokens = body.split(/[,、\s]+/).filter(function(t) { return t !== ''; });
            if (!tokens.length) return;   // 「・」だけの行は空欄扱い

            if (headingState === 'none') {
                issue(lineNo, 'グループ見出しより前にある行です（「' + raw.trim() + '」は読み込みません）');
                return;
            }
            if (headingState === 'bad') return;   // 見出し側で警告済み

            tokens.forEach(function(tok, ti) {
                if (!/^\d+$/.test(tok)) {
                    issue(lineNo, '「' + tok + '」は台番号として読めません（数字のみ。スキップします）');
                    return;
                }
                var key = unitLookupKey(tok);
                if (seen[key]) {
                    issue(lineNo, tok + ' は ' + seen[key].label + '（' + seen[key].line + '行目）にも書かれています。先に書かれた方を採用します');
                    return;
                }
                var unit = unitMap[key];
                if (!unit) {
                    issue(lineNo, tok + ' はこの日のデータに存在しない台番号です（スキップします）');
                    return;
                }
                seen[key] = { label: curLabel, line: lineNo };
                var kubi = (ti < KUBI_RANKS.length) ? KUBI_RANKS[ti] : null;   // 6番目以降はバッジ無し
                res.zones[curZone].push({ num: unit.num, machine: unit.machine, kubi: kubi, line: lineNo });
                res.total++;
            });
        });
        return res;
    }

    // 解析結果 → 出力レイアウト。同じグループ内は機種ごとに1行にまとめ、書いた順（上ほど優先）を保つ。
    function layoutFromParsed(parsed) {
        var layout = {};
        ZONES.forEach(function(z) {
            var rows = [], byMachine = {};
            parsed.zones[z.id].forEach(function(u) {
                var row = byMachine[u.machine];
                if (!row) { row = { machine: u.machine, units: [] }; byMachine[u.machine] = row; rows.push(row); }
                row.units.push({ num: u.num, kubi: u.kubi });
            });
            layout[z.id] = rows;
        });
        return layout;
    }

    // 「テキストの配置にした想定」のシート画像をコピーする（ボードの配置は変更しない）
    function exportParsedImage(parsed) {
        copyImage(layoutFromParsed(parsed), 'aimTextExportBtn');
    }

    // ---- 確認ポップアップ ----
    function closeAimModal() {
        var ov = document.getElementById('aimModalOverlay');
        if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
    }

    function showAimModal(opts) {
        closeAimModal();
        var ov = document.createElement('div');
        ov.className = 'aim-modal-overlay';
        ov.id = 'aimModalOverlay';
        var btns = opts.buttons.map(function(b, i) {
            return '<button type="button" class="aim-btn ' + b.cls + '" data-idx="' + i + '">' + escapeHtml(b.label) + '</button>';
        }).join('');
        ov.innerHTML = '<div class="aim-modal" role="dialog" aria-modal="true">'
            + '<h3 class="aim-modal-title">' + escapeHtml(opts.title) + '</h3>'
            + '<div class="aim-modal-body">' + opts.bodyHtml + '</div>'
            + '<div class="aim-modal-actions">' + btns + '</div>'
            + '</div>';
        ov.addEventListener('click', function(e) {
            if (e.target === ov) { closeAimModal(); return; }
            var b = e.target.closest('button[data-idx]');
            if (!b) return;
            var fn = opts.buttons[parseInt(b.getAttribute('data-idx'), 10)].onClick;
            closeAimModal();
            if (fn) fn();
        });
        document.body.appendChild(ov);
    }

    function issuesHtml(issues) {
        var MAX = 50;
        var items = issues.slice(0, MAX).map(function(it) {
            return '<li><span class="aim-modal-line">' + it.line + '行目</span>' + escapeHtml(it.msg) + '</li>';
        }).join('');
        if (issues.length > MAX) items += '<li>…ほか ' + (issues.length - MAX) + ' 件</li>';
        return '<ul class="aim-modal-issues">' + items + '</ul>';
    }

    // 解析結果の確認フロー: 有効な台が無い／不備がある → ポップアップ、問題なし → そのまま proceed。
    function handleParsed(parsed, proceedLabel, proceed) {
        if (parsed.total === 0) {
            showAimModal({
                title: '⚠️ 使える台がありません',
                bodyHtml: '<p>テキストから有効な台番号を1つも読み取れませんでした。</p>'
                    + (parsed.issues.length ? issuesHtml(parsed.issues) : '<p>グループ見出し（1-50 など）の下に「・720,721」のように書いてください。</p>'),
                buttons: [{ label: '戻って修正', cls: 'btn-apply' }]
            });
            return;
        }
        if (parsed.issues.length) {
            showAimModal({
                title: '⚠️ 確認が必要な入力があります（' + parsed.issues.length + '件）',
                bodyHtml: '<p>次の箇所は読み込めませんでした。それ以外の <b>' + parsed.total + '台</b> で続けられます。</p>'
                    + issuesHtml(parsed.issues),
                buttons: [
                    { label: '戻って修正', cls: 'btn-reset' },
                    { label: 'スキップして' + proceedLabel, cls: 'btn-apply', onClick: proceed }
                ]
            });
            return;
        }
        proceed();
    }

    function runTextExport() {
        var btn = document.getElementById('aimTextExportBtn');
        if (btn && btn.disabled) return;
        var ta = document.getElementById('aimTextInput');
        var text = ta ? ta.value : '';
        if (!text.trim()) { toast('テキストが入力されていません', true); return; }
        var map = unitInfoMapFromRows(currentDataRows());
        if (!Object.keys(map).length) {
            toast('このTARGET日の台データを読み込めていません。TARGETを確認してください', true);
            return;
        }
        var parsed = parseTextSheet(text, map);
        handleParsed(parsed, '画像をコピー', function() { exportParsedImage(parsed); });
    }

    // ---- 島図など他タブ向け: テキスト → 狙い台 ----
    //   targets: 台番号(数字のみ) → { machine, kubi, zone, cumVal:null }（computeTargets と同じ形）
    function targetsFromParsed(parsed) {
        var targets = {};
        ZONES.forEach(function(z) {
            parsed.zones[z.id].forEach(function(u) {
                var n = String(u.num).replace(/\D/g, '');
                if (!n) return;
                targets[n] = { machine: u.machine, kubi: u.kubi, zone: z.id, cumVal: null };
            });
        });
        return { targets: targets, total: parsed.total, issues: parsed.issues };
    }

    // rows: その日の台データ行（台番号 / 機種名）。ポップアップを出さず結果だけ返す。
    function parseTextTargets(text, rows) {
        return targetsFromParsed(parseTextSheet(text, unitInfoMapFromRows(rows)));
    }

    // ---- テキスト入力ダイアログ（島図の「📝 テキスト」から呼ぶ）----
    //   opts: { title, noteHtml, initialText, applyLabel, getRows(), onDraft(text), onApply(result, text) }
    function closeTextDialog() {
        var ov = document.getElementById('aimTextDialogOverlay');
        if (ov) {
            if (ov._onKey) document.removeEventListener('keydown', ov._onKey, true);
            if (ov.parentNode) ov.parentNode.removeChild(ov);
        }
    }

    function openTextDialog(opts) {
        closeTextDialog();
        var ov = document.createElement('div');
        ov.className = 'aim-modal-overlay';
        ov.id = 'aimTextDialogOverlay';
        ov.innerHTML = '<div class="aim-modal" role="dialog" aria-modal="true">'
            + '<h3 class="aim-modal-title">' + escapeHtml(opts.title || '📝 テキストで入力') + '</h3>'
            + '<div class="aim-modal-body">'
            +   '<p class="aim-modal-note">' + (opts.noteHtml || '') + '</p>'
            +   '<div class="aim-text-actions"><button type="button" class="aim-btn btn-small" data-act="tpl">📋 テンプレートをコピー</button></div>'
            +   '<textarea class="aim-text-input" rows="12" spellcheck="false" placeholder="' + escapeAttr(buildTextTemplate()) + '"></textarea>'
            + '</div>'
            + '<div class="aim-modal-actions">'
            +   '<button type="button" class="aim-btn btn-reset" data-act="close">閉じる</button>'
            +   '<button type="button" class="aim-btn btn-apply" data-act="apply">' + escapeHtml(opts.applyLabel || '反映') + '</button>'
            + '</div></div>';
        var ta = ov.querySelector('textarea');
        ta.value = opts.initialText || '';
        ta.addEventListener('input', function() { if (opts.onDraft) opts.onDraft(ta.value); });

        ov.addEventListener('click', function(e) {
            var b = e.target.closest('button[data-act]');
            if (!b) return;   // 背景タップでは閉じない（入力中の誤操作防止）
            var act = b.getAttribute('data-act');
            if (act === 'close') { closeTextDialog(); return; }
            if (act === 'tpl') { copyTextTemplate(ta); return; }
            if (act === 'apply') {
                var text = ta.value;
                if (!text.trim()) { toast('テキストが入力されていません', true); return; }
                var rows = opts.getRows ? opts.getRows() : [];
                var map = unitInfoMapFromRows(rows);
                if (!Object.keys(map).length) { toast('この日の台データを読み込めていません', true); return; }
                var parsed = parseTextSheet(text, map);
                handleParsed(parsed, opts.applyLabel || '反映', function() {
                    closeTextDialog();
                    if (opts.onApply) opts.onApply(targetsFromParsed(parsed), text);
                });
            }
        });
        // Esc: 確認ポップアップが開いていればそちらだけ閉じる（そちらは既存の keydown が処理）
        ov._onKey = function(e) {
            if (e.key !== 'Escape') return;
            if (document.getElementById('aimModalOverlay')) return;
            closeTextDialog();
        };
        document.addEventListener('keydown', ov._onKey, true);
        document.body.appendChild(ov);
        ta.focus();
    }

    function toggleTextPanel() {
        var panel = document.getElementById('aimTextPanel');
        if (!panel) return;
        var open = panel.classList.toggle('open');
        var btn = document.getElementById('aimTextToggle');
        if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }


    // ========== 日付ナビ ==========

    // date input の値（YYYY-MM-DD）を受けてTARGETを移動。
    // 未来日（最新実データ日より後）もTARGETに指定できる（最新実データ日までの実績で凹みを算出）。
    // 過去でデータが無い日は通知して既定のTARGET（最新日の翌日）に戻す。
    function gotoFile(inputVal) {
        var file = inputDateToFile(inputVal);
        if (!file) {
            toast('その日のデータが存在しません。最新日の翌日を表示します。');
            aimDateFile = null;   // resolveAimDateFile が既定へ
        } else {
            aimDateFile = file;
        }
        render();
    }

    function syncDateNav() {
        var files = aimSortedFiles();
        var cur = resolveAimDateFile();

        var input = document.getElementById('aimDateSelect');
        if (input) {
            input.value = fileToInputDate(cur);
            // 選べる範囲: 実データの最古日以降（未来日もTARGETとして指定可能なので max は付けない）
            input.removeAttribute('max');
            if (files.length) {
                input.min = fileToInputDate(files[files.length - 1]);  // 最古
            }
        }

        var label = document.getElementById('aimCurrentDateLabel');
        if (label) {
            var txt = '';
            if (cur && typeof getDayOfWeek === 'function' && typeof getDayOfWeekName === 'function') {
                try { txt = '（' + getDayOfWeekName(getDayOfWeek(cur)) + '）'; } catch (e) {}
            }
            label.textContent = txt;
        }
    }

    function syncAuthorInput() {
        var input = document.getElementById('aimAuthorInput');
        if (input && input.value !== author) input.value = author;
    }

    // ========== イベント登録 ==========

    function setupEvents() {
        if (initialized) return;
        initialized = true;

        loadState();

        var bind = function(id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
        bind('aimExportImageBtn', function() { copyImage(); });
        bind('aimResetBtn', resetPlacement);
        bind('aimSettingsToggle', toggleSettingsPanel);
        bind('aimTextToggle', toggleTextPanel);
        bind('aimTextTemplateBtn', function() { copyTextTemplate(); });
        bind('aimTextExportBtn', runTextExport);
        bind('aimTextClearBtn', function() {
            var ta = document.getElementById('aimTextInput');
            if (ta) { ta.value = ''; ta.focus(); }
        });
        bind('aimCloudSaveBtn', cloudSave);
        bind('aimSheetMenuBtn', toggleSheetMenu);

        // シート一覧: 行をタップで開く／🗑で削除。外側タップ・Escで閉じる
        var sheetPanel = document.getElementById('aimSheetMenuPanel');
        if (sheetPanel) {
            sheetPanel.addEventListener('click', function(e) {
                var del = e.target.closest('.aim-sheet-del');
                if (del) { e.stopPropagation(); cloudDelete(del.dataset.author); return; }
                var open = e.target.closest('.aim-sheet-open');
                if (open) { closeSheetMenu(); cloudLoad(open.dataset.author); }
            });
        }
        document.addEventListener('click', function(e) {
            if (isSheetMenuOpen() && !e.target.closest('#aimSheetMenu')) closeSheetMenu();
        });

        document.querySelectorAll('.aim-tab').forEach(function(btn) {
            btn.addEventListener('click', function() { switchTab(this.dataset.aimTab); });
        });

        var dateSel = document.getElementById('aimDateSelect');
        if (dateSel) {
            dateSel.addEventListener('change', function() { gotoFile(this.value); });
        }

        var reviewSel = document.getElementById('aimReviewDateSelect');
        if (reviewSel) {
            reviewSel.addEventListener('change', function() { gotoReviewFile(this.value); });
        }

        var sheetSel = document.getElementById('aimReviewSheetSelect');
        if (sheetSel) {
            sheetSel.addEventListener('change', function() {
                reviewSheetSel = this.value;
                renderReview();
            });
        }

        var reloadBtn = document.getElementById('aimReviewReloadBtn');
        if (reloadBtn) {
            reloadBtn.addEventListener('click', function() {
                reviewCloudCache = {};
                refreshReviewSheetList().then(function() { renderReview(); });
            });
        }

        var authorInput = document.getElementById('aimAuthorInput');
        if (authorInput) {
            authorInput.addEventListener('input', function() {
                author = this.value.trim();
                saveAuthor();
            });
        }

        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') { closeCardMenu(); closeSheetMenu(); closeAimModal(); }
        });
    }

    // ========== ヘルパ ==========

    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    function escapeAttr(str) {
        if (str === null || str === undefined) return '';
        return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    function cssEsc(str) {
        if (window.CSS && CSS.escape) return CSS.escape(str);
        return String(str).replace(/["\\]/g, '\\$&');
    }

    // ========== 公開: 他タブ（島図の「狙い」モード）からシートを使うための窓口 ==========

    // クラウドのシート一覧 → [{ author, date_key }]
    function listCloudSheets() {
        return fetch(AIM_API_URL)
            .then(function(r) { return r.json(); })
            .then(function(res) { return (res && res.sheets) ? res.sheets : []; });
    }

    // クラウドのシート本体（placement 等）を取得。無ければ null。
    function fetchCloudSheet(targetAuthor) {
        return fetch(AIM_API_URL + '?author=' + encodeURIComponent(targetAuthor))
            .then(function(r) {
                if (!r.ok) throw new Error('not found');
                return r.json();
            })
            .then(function(res) { return (res && res.data) ? res.data : null; });
    }

    /**
     * シートの条件（掲載機種・個別ゾーン上書き・狙わない・標準/機種別の凹み日数）で、
     * 指定の台レコード群から「狙い台」を割り出す。
     *   sheetData : クラウドのシート data
     *   rows      : 対象日の台レコード配列（機種名・台番号を含む）
     *   file      : 凹み集計の起点ファイル
     *   extraOpts : MachineBadge.assignBadges への追加オプション。既定は forceBase:'prev'（前日基準）。
     *               仮想日（メモ日）は起点が既に前日なので forceBase:'current' を渡す。
     *               除外設定は常に無効（noExclude）で、閲覧者のローカル設定には依存しない
     * 戻り値: { 台番号(数字文字列): { machine, kubi, zone, cumVal } }
     */
    function computeTargets(sheetData, rows, file, extraOpts) {
        var out = {};
        if (typeof MachineBadge === 'undefined' || !sheetData || !rows || !rows.length) return out;
        var placement = sheetData.placement || {};
        var perUnit   = sheetData.perUnit   || {};
        var excluded  = sheetData.excluded  || {};
        var daysMap   = sanitizeDaysMap(sheetData.daysByMachine);
        var stdDays   = sanitizeStdDays(sheetData.stdDays, legacyStdDays());   // 旧シートはローカル設定にフォールバック

        // シートに載っている機種だけが対象（機種内ランキングなので機種単位で絞って問題ない）
        var target = rows.filter(function(r) { return placement[r['機種名']] !== undefined; });
        if (!target.length) return out;

        var zoneIds = ZONES.map(function(z) { return z.id; });
        var badged = assignBadgesPerMachine(target, file, daysMap, stdDays, extraOpts);
        badged.forEach(function(row) {
            var mb = row['_machineBadge'];
            if (!mb || mb.kubi === null || mb.kubi === undefined) return;
            if (KUBI_RANKS.indexOf(mb.kubi) === -1) return;
            var machine = row['機種名'] || '';
            var pk = chipKey(machine, mb.kubi);
            if (excluded[pk]) return;
            var zone = (perUnit[pk] !== undefined) ? perUnit[pk] : (placement[machine] || 'other');
            if (zoneIds.indexOf(zone) === -1) return;
            var num = String(row['台番号']).replace(/\D/g, '');
            if (!num) return;
            out[num] = {
                machine: machine,
                kubi: mb.kubi,
                zone: zone,
                cumVal: (mb.cumVal !== null && mb.cumVal !== undefined) ? mb.cumVal : null
            };
        });
        return out;
    }

    function getZones() { return ZONES.map(function(z) { return { id: z.id, label: z.label }; }); }

    return {
        setupEvents: setupEvents, render: render, open: open, close: close, copyImage: copyImage,
        listCloudSheets: listCloudSheets, fetchCloudSheet: fetchCloudSheet,
        computeTargets: computeTargets, getZones: getZones,
        parseTextTargets: parseTextTargets, openTextDialog: openTextDialog
    };
})();
