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
//   daysByMachine[機種名]   … 機種ごとの凹み判定日数（2〜7）。キー無し=「標準」（共通設定の集計期間）。
//                            設定パネル（凹み設定＋機種の表示/除外）内の「機種ごとの凹み日数」ボードで割り振る。
//   同一機種で同一kubiの台は存在しない前提（kubiキーは衝突しない）。
//
//   loadState() はページ初期化時（setupEvents）に一度だけ。render() では呼ばない。
//   旧データ（schemaVersion 無し）はローカル state を一度だけ白紙化する。
//     クラウド保存済みシートは cloudLoad で復元可能。
//
// 基準日はバッジ計算の基準日。基準日を変えるとその日でバッジ再計算し、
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

    var MB_BASE_KEY = 'machineBadgeBase';

    var WIN_RATE = 105;

    // 区分は「朝の入場順（抽選番号）」の範囲。
    // 内部IDは保存済みシート(クラウド/localStorage)との互換のため旧ID(top/high/other)を維持:
    //   top=1-50（旧:最優先） / high=51-100（旧:優先） / other=101-200（旧:その他） / last=201-（新規）
    var ZONES = [
        { id: 'top',    label: '1-50',    presetId: 'at_main' },
        { id: 'high',   label: '51-100',  presetId: 'at_sub'  },
        { id: 'other',  label: '101-200', presetId: null      },
        { id: 'last',   label: '201-',    presetId: null      }
    ];

    // 未配置エリア（擬似ゾーン）。placement には記録しない＝シート非掲載。
    var UNPLACED = 'unplaced';

    var KUBI_RANKS = [1, 2, 3, 4, 5];
    var DENT_DAYS = [2, 3, 4, 5, 6, 7];   // 機種ごとに選べる凹み判定日数（列の並び順）
    var LONGPRESS_MS = 350;
    var MOVE_TOLERANCE = 10;

    var HIDDEN_GROUP_ORDER = ['at_main', 'at_sub', 'variety', 'jug_hana_oki', 'acros'];
    var OTHER_PRESET_KEY = '__other__';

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
    function inputDateToFile(val) {
        if (!val) return null;
        var key = val.replace(/-/g, '_'); // 2026_06_22
        var files = aimSortedFiles();
        for (var i = 0; i < files.length; i++) {
            var dk = (typeof getDateKeyFromFilename === 'function') ? getDateKeyFromFilename(files[i]) : null;
            if (dk === key) return files[i];
        }
        return null;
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
        hiddenMachines: {},
        hiddenRanksByPreset: {},
        order: {},
        daysByMachine: {},
        schemaVersion: SCHEMA_VERSION
    };

    var author = '';
    var builtRaw = {};
    var built = {};
    var currentFile = null;
    var aimDateFile = null;
    var reviewDateFile = null;
    var activeTab = 'create';
    var initialized = false;

    var machinePresetMap = null;

    var reviewState = {
        placement: {},
        perUnit: {},
        excluded: {},
        hiddenMachines: {},
        hiddenRanksByPreset: {},
        daysByMachine: {}
    };
    var reviewSheetSel = '__current__';
    var reviewCloudCache = {};

    function pickPersist() {
        return {
            placement: state.placement,
            perUnit: state.perUnit,
            excluded: state.excluded,
            hiddenMachines: state.hiddenMachines,
            hiddenRanksByPreset: state.hiddenRanksByPreset,
            order: state.order,
            daysByMachine: state.daysByMachine,
            schemaVersion: SCHEMA_VERSION
        };
    }

    // 機種別日数マップの正規化（2〜7以外は捨てる）。クラウド/ローカルの不正値対策。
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
        state.hiddenMachines = p.hiddenMachines || {};
        // 旧フォーマット (rank3ByPreset) からのマイグレーション
        var legacyRank3 = p.rank3ByPreset || {};
        var migratedHidden = p.hiddenRanksByPreset || {};
        if (Object.keys(legacyRank3).length > 0 && Object.keys(migratedHidden).length === 0) {
            Object.keys(legacyRank3).forEach(function(pk) {
                if (!migratedHidden[pk]) migratedHidden[pk] = {};
                // rank3ByPreset の値が false = 3位を非表示
                if (legacyRank3[pk] === false) migratedHidden[pk][3] = true;
            });
        }
        // showRank3 (旧グローバルフラグ) からのマイグレーション
        if (p.showRank3 === false && Object.keys(migratedHidden).length === 0) {
            // 全プリセット一括非表示は再現できないため、そのまま捨てる（初期化扱い）
        }
        state.hiddenRanksByPreset = migratedHidden;
        state.order          = p.order          || {};
        state.daysByMachine  = sanitizeDaysMap(p.daysByMachine);   // 旧シートは無し=全機種「標準」
        state.schemaVersion  = SCHEMA_VERSION;   // 取り込んだら最新版として扱う
    }

    function blankState() {
        state.placement = {}; state.perUnit = {}; state.excluded = {};
        state.hiddenMachines = {};
        state.hiddenRanksByPreset = {}; state.order = {};
        state.daysByMachine = {};
        state.schemaVersion = SCHEMA_VERSION;
    }

    // ========== ストレージ（ローカル） ==========

    function loadState() {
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
        if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }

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
                toast('☁️ クラウドに保存しました（' + author + '）');
                refreshCloudList();
            } else {
                alert('保存に失敗しました: ' + (res && res.error ? res.error : '不明なエラー'));
            }
        })
        .catch(function(err) {
            alert('保存に失敗しました（通信エラー）: ' + err);
        })
        .finally(function() {
            if (btn) { btn.disabled = false; btn.textContent = '☁️ クラウド保存'; }
        });
    }

    function cloudLoad(targetAuthor) {
        if (!targetAuthor) return;
        if (!confirm(targetAuthor + ' さんのシートを読み込みます。\n現在の配置は上書きされます。よろしいですか?')) {
            var sel = document.getElementById('aimCloudList');
            if (sel) sel.value = '';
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

    function cloudDelete() {
        var sel = document.getElementById('aimCloudList');
        if (!sel || !sel.value) {
            alert('削除するシートをセレクトから選んでください。');
            return;
        }
        var targetAuthor = sel.value;
        if (!confirm('「' + targetAuthor + '」さんのシートをクラウドから削除します。\nこの操作は取り消せません。よろしいですか?')) {
            return;
        }
        var btn = document.getElementById('aimCloudDeleteBtn');
        if (btn) { btn.disabled = true; btn.textContent = '削除中...'; }

        fetch(AIM_API_URL + '?author=' + encodeURIComponent(targetAuthor), { method: 'DELETE' })
        .then(function(r) { return r.json(); })
        .then(function(res) {
            if (res && res.ok) {
                toast('🗑️ ' + targetAuthor + ' さんのシートを削除しました');
                sel.value = '';
                refreshCloudList();
                delete reviewCloudCache[targetAuthor];
            } else {
                alert('削除に失敗しました: ' + (res && res.error ? res.error : '不明なエラー'));
            }
        })
        .catch(function(err) {
            alert('削除に失敗しました（通信エラー）: ' + err);
        })
        .finally(function() {
            if (btn) { btn.disabled = false; btn.textContent = '🗑️ 選択シートを削除'; }
        });
    }

    function refreshCloudList() {
        var sel = document.getElementById('aimCloudList');
        if (!sel) return;
        fetch(AIM_API_URL)
        .then(function(r) { return r.json(); })
        .then(function(res) {
            var sheets = (res && res.sheets) ? res.sheets : [];
            var opts = ['<option value="">他の人のシートを開く...</option>'];
            sheets.forEach(function(s) {
                var label = s.author + (s.date_key ? '（' + s.date_key.replace(/_/g, '/') + '）' : '');
                opts.push('<option value="' + escapeAttr(s.author) + '">' + escapeHtml(label) + '</option>');
            });
            sel.innerHTML = opts.join('');
        })
        .catch(function() { });
    }

    function toast(msg) {
        if (typeof showCopyToast === 'function') { showCopyToast(msg); return; }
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
        aimDateFile = files.length ? files[0] : null;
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
        if (!file) return Promise.resolve();

        var files = aimSortedFiles();
        var idx = files.indexOf(file);
        if (idx === -1) idx = 0;
        // 標準日数と、機種別に選べる最大日数(7)の大きいほうぶんを先読みする
        // （振り返りで読むクラウドシートの機種別日数は事前に分からないため固定で見る）
        var days = (typeof MachineBadge !== 'undefined') ? MachineBadge.getBadgeDays() : 7;
        days = Math.max(days, DENT_DAYS[DENT_DAYS.length - 1]);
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

    // ========== プリセット振り分け（共通） ==========

    function orderedPresetsForHidden() {
        if (typeof MachinePreset === 'undefined') return [];
        var presets = MachinePreset.getAll() || [];
        var byId = {};
        presets.forEach(function(p) { byId[p.id] = p; });

        var ordered = [];
        var used = {};
        HIDDEN_GROUP_ORDER.forEach(function(id) {
            if (byId[id] && !used[id]) { ordered.push(byId[id]); used[id] = true; }
        });
        presets.forEach(function(p) {
            if (!used[p.id]) { ordered.push(p); used[p.id] = true; }
        });
        return ordered;
    }

    function currentMachineOptions() {
        return (typeof getMachineOptionsForDate === 'function')
            ? getMachineOptionsForDate(currentFile)
            : Object.keys(builtRaw).map(function(m) { return { value: m, count: builtRaw[m].length }; });
    }

    function computeMachinePresetMap() {
        var map = {};
        var allMachines = Object.keys(builtRaw);
        if (allMachines.length === 0) return map;

        var machineOptions = currentMachineOptions();
        var presets = orderedPresetsForHidden();
        var assigned = {};

        presets.forEach(function(p) {
            var resolved = (typeof MachinePreset !== 'undefined')
                ? (MachinePreset.resolve(p, machineOptions, machineOptions) || [])
                : [];
            resolved.forEach(function(machine) {
                if (builtRaw[machine] === undefined) return;
                if (assigned[machine]) return;
                assigned[machine] = true;
                map[machine] = p.id;
            });
        });
        allMachines.forEach(function(m) {
            if (!assigned[m]) map[m] = OTHER_PRESET_KEY;
        });
        return map;
    }

    function getMachinePresetMap() {
        if (!machinePresetMap) machinePresetMap = computeMachinePresetMap();
        return machinePresetMap;
    }

    function presetKeyOfMachine(machine) {
        var map = getMachinePresetMap();
        return map[machine] || OTHER_PRESET_KEY;
    }

    // rank: 数値(3/4/5)。hiddenRanksByPreset[presetKey][rank] === true なら非表示。
    function isRankVisibleForPresetKey(presetKey, rank, st) {
        st = st || state;
        var byPreset = st.hiddenRanksByPreset || {};
        var rankMap = byPreset[presetKey] || {};
        return !rankMap[rank];
    }

    // 後方互換ラッパー（3位専用）
    function isRank3VisibleForPresetKey(presetKey, st) {
        return isRankVisibleForPresetKey(presetKey, 3, st);
    }

    function isRank3VisibleForMachine(machine) {
        return isRank3VisibleForPresetKey(presetKeyOfMachine(machine), state);
    }

    // ========== 作成: データ構築 ==========

    // 機種ごとの凹み日数（daysMap[機種名]、無ければ標準=共通設定の集計期間）でバッジを付与する。
    // assignBadges は機種内ランキングなので、日数が同じ機種ごとにまとめて計算して結合する。
    // 標準日数のグループを最後に計算し、MachineBadge の「集計に使った日」表示が標準日数の窓になるようにする。
    function assignBadgesPerMachine(rawData, file, daysMap) {
        var stdDays = MachineBadge.getBadgeDays();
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
            out = out.concat(MachineBadge.assignBadges(groups[d], file, dataCache, col, { badgeDays: d }));
        });
        return out;
    }

    function buildData() {
        builtRaw = {};
        machinePresetMap = null;
        if (typeof MachineBadge === 'undefined') { built = {}; return; }

        currentFile = resolveAimDateFile();

        if (!currentFile || !dataCache || !dataCache[currentFile]) { built = {}; return; }

        var rawData = dataCache[currentFile].map(function(r) { return Object.assign({}, r); });
        if (typeof addMechanicalRateToData === 'function') rawData = addMechanicalRateToData(rawData);
        var badged = assignBadgesPerMachine(rawData, currentFile, state.daysByMachine);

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

        machinePresetMap = computeMachinePresetMap();
        rebuildVisible();
    }

    function rebuildVisible() {
        built = {};
        Object.keys(builtRaw).forEach(function(m) {
            if (state.hiddenMachines[m]) return;
            built[m] = builtRaw[m];
        });
    }

    // 機種が「シートに載っている」か = placement にキーがあるか
    function isPlaced(machine) {
        return state.placement[machine] !== undefined;
    }

    // ========== 区分振り分け（共通） ==========

    function chipKey(machine, kubi) { return machine + '_' + kubi; }

    function visibleItems(machine, items) {
        var pkey = presetKeyOfMachine(machine);
        return items.filter(function(it) {
            return isRankVisibleForPresetKey(pkey, it.kubi, state);
        });
    }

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
        return visibleItems(machine, filtered);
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
        var days = (typeof MachineBadge !== 'undefined') ? MachineBadge.getBadgeDays() : '?';
        var base = (typeof MachineBadge !== 'undefined' && MachineBadge.getBadgeBase() === 'prev') ? '前日基準' : '当日含む';
        var col  = (typeof MachineBadge !== 'undefined') ? MachineBadge.getTargetColumn() : '差枚';
        var meta = document.getElementById('aimMeta');
        var custom = Object.keys(state.daysByMachine).filter(function(m) { return builtRaw[m] !== undefined; }).length;
        if (meta) meta.textContent = dateLabel + ' / 凹み判定: ' + days + '日累積' + (custom ? '（機種別' + custom + '機種）' : '') + '・' + base + '・' + col;
    }

    function toggleRankForPreset(presetKey, rank) {
        if (!state.hiddenRanksByPreset[presetKey]) state.hiddenRanksByPreset[presetKey] = {};
        var cur = isRankVisibleForPresetKey(presetKey, rank, state);
        state.hiddenRanksByPreset[presetKey][rank] = cur; // cur=true → 非表示にする(true=hidden)
        saveState();
        renderHiddenList();
        renderBoard();
    }

    // 後方互換ラッパー（3位専用）
    function toggleRank3ForPreset(presetKey) {
        toggleRankForPreset(presetKey, 3);
    }

    // ========== 設定パネル（凹み設定 + 機種ごとの凹み日数 + 機種の表示/除外） ==========
    // 旧「凹み判定設定（ボトムシート）」と「機種の表示/除外パネル」を1つの開閉ウィンドウに統合。
    //   ① 凹み判定（MachineBadge 共通UI。集計期間=標準の日数）
    //   ② 機種ごとの凹み日数（標準 / 2〜7日 の列へ機種を割り振る）
    //   ③ 機種の表示/除外（プリセット一括・個別チェック・凹み順位の表示切替）

    var daysDrag = null;   // 日数ボードで掴んでいる機種名（作成ボードの drag とは独立）

    function isSettingsPanelOpen() {
        var panel = document.getElementById('aimSettingsPanel');
        return !!(panel && panel.classList.contains('open'));
    }

    // 凹み判定設定フォームを描画してイベントを張る。
    // 日別タブなど他所で設定が変わっていても最新値が出るよう、パネルを開くたびに描画し直す。
    function renderBadgeSettings() {
        var mount = document.getElementById('aimBadgeSettings');
        if (!mount || typeof MachineBadge === 'undefined') return;
        mount.innerHTML = MachineBadge.renderSettingsHtml('aimMb', { daysLabel: '標準の集計期間' });
        MachineBadge.setupSettingsEvents('aimMb', function() {
            // 設定変更 → 再ビルド＆再描画（必要なら追加月のデータもロード）
            render();
        });
        MachineBadge.renderWindowInfo('aimMb');
    }

    // パネルが開いているときだけ、機種一覧に依存する2セクションを描き直す
    function refreshPanelBody() {
        if (!isSettingsPanelOpen()) return;
        renderDaysBoard();
        renderHiddenList();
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
            renderHiddenList();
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
        var stdDays = (typeof MachineBadge !== 'undefined') ? MachineBadge.getBadgeDays() : 7;

        // 0=標準列。以降 2〜7日
        var cols = [{ days: 0, label: '標準（' + stdDays + '日）' }].concat(DENT_DAYS.map(function(d) {
            return { days: d, label: d + '日' };
        }));
        var byCol = {};
        cols.forEach(function(c) { byCol[c.days] = []; });

        var hiddenCnt = 0;
        all.forEach(function(m) {
            if (state.hiddenMachines[m]) { hiddenCnt++; return; }   // 除外中の機種は割り振り対象外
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

        if (hiddenCnt > 0) {
            html += '<div class="aim-days-note">除外中の ' + hiddenCnt + ' 機種はここに出ません（下の「機種の表示/除外」で戻せます）</div>';
        }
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
        var stdDays = (typeof MachineBadge !== 'undefined') ? MachineBadge.getBadgeDays() : 7;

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

    // ========== ③ 機種の表示/除外 ==========

    function applyPresetToHidden(presetId, hide) {
        if (presetId === OTHER_PRESET_KEY) {
            var map = getMachinePresetMap();
            Object.keys(builtRaw).forEach(function(machine) {
                if (map[machine] !== OTHER_PRESET_KEY) return;
                if (hide) state.hiddenMachines[machine] = true;
                else delete state.hiddenMachines[machine];
            });
            rebuildVisible();
            saveState();
            refreshPanelBody();
            renderBoard();
            return;
        }

        if (typeof MachinePreset === 'undefined') return;
        var preset = MachinePreset.getAll().filter(function(p) { return p.id === presetId; })[0];
        if (!preset) return;
        var machineOptions = currentMachineOptions();
        var resolved = MachinePreset.resolve(preset, machineOptions, machineOptions);
        resolved.forEach(function(machine) {
            if (builtRaw[machine] === undefined) return;
            if (hide) state.hiddenMachines[machine] = true;
            else delete state.hiddenMachines[machine];
        });
        rebuildVisible();
        saveState();
        refreshPanelBody();
        renderBoard();
    }

    function renderHiddenList() {
        var panel = document.getElementById('aimHiddenList');
        if (!panel) return;

        var allMachines = Object.keys(builtRaw);
        if (allMachines.length === 0) {
            panel.innerHTML = '<div class="aim-zone-empty">対象機種がありません</div>';
            return;
        }

        var machineOptions = currentMachineOptions();
        var countMap = {};
        machineOptions.forEach(function(o) {
            if (o && o.value !== undefined) countMap[o.value] = (o.count !== undefined ? o.count : 0);
        });
        function installCount(m) {
            return (countMap[m] !== undefined) ? countMap[m] : builtRaw[m].length;
        }

        var map = getMachinePresetMap();
        var presets = orderedPresetsForHidden();

        var groups = [];
        presets.forEach(function(p) {
            groups.push({ key: p.id, name: p.name, machines: [] });
        });
        var otherGroup = { key: OTHER_PRESET_KEY, name: 'その他', machines: [] };

        allMachines.forEach(function(m) {
            var key = map[m] || OTHER_PRESET_KEY;
            var g = null;
            for (var i = 0; i < groups.length; i++) { if (groups[i].key === key) { g = groups[i]; break; } }
            if (!g) g = otherGroup;
            g.machines.push(m);
        });
        if (otherGroup.machines.length > 0) groups.push(otherGroup);

        groups = groups.filter(function(g) { return g.machines.length > 0; });

        groups.forEach(function(g) {
            g.machines.sort(function(a, b) {
                var diff = installCount(b) - installCount(a);
                if (diff !== 0) return diff;
                return shortNameOf(a).localeCompare(shortNameOf(b), 'ja');
            });
        });

        var groupByKey = {};
        groups.forEach(function(g) { groupByKey[g.key] = g; });
        var stdDays = (typeof MachineBadge !== 'undefined') ? MachineBadge.getBadgeDays() : 7;

        // グループ内の凹み日数が全機種同じならその値、混在なら 'mixed'
        function groupDaysValue(g) {
            var first = state.daysByMachine[g.machines[0]] || 0;
            for (var i = 1; i < g.machines.length; i++) {
                if ((state.daysByMachine[g.machines[i]] || 0) !== first) return 'mixed';
            }
            return first;
        }

        var html = groups.map(function(g) {
            var r3On = isRankVisibleForPresetKey(g.key, 3, state);
            var r4On = isRankVisibleForPresetKey(g.key, 4, state);
            var r5On = isRankVisibleForPresetKey(g.key, 5, state);

            var mkRankBtn = function(rank, on, medal) {
                var label = medal + ' ' + rank + '位を' + (on ? '隠す' : '表示');
                var cls = 'btn-small aim-group-rank' + rank + (on ? '' : ' aim-rank-off');
                return '<button class="' + cls + '" data-preset="' + escapeAttr(g.key) + '" data-rank="' + rank + '">' + label + '</button>';
            };

            var gv = groupDaysValue(g);
            var daysOpts = (gv === 'mixed' ? '<option value="mixed" selected disabled>混在</option>' : '')
                + '<option value="0"' + (gv === 0 ? ' selected' : '') + '>標準（' + stdDays + '日）</option>'
                + DENT_DAYS.map(function(d) {
                    return '<option value="' + d + '"' + (gv === d ? ' selected' : '') + '>' + d + '日</option>';
                }).join('');
            var daysSel = '<label class="aim-group-days-wrap">凹み日数'
                + '<select class="aim-group-days" data-preset="' + escapeAttr(g.key) + '">' + daysOpts + '</select>'
                + '</label>';

            var headBtns = ''
                + '<div class="aim-hidden-group-btns">'
                + daysSel
                + '<button class="btn-small aim-preset-show" data-preset="' + escapeAttr(g.key) + '">表示</button>'
                + '<button class="btn-small aim-preset-hide" data-preset="' + escapeAttr(g.key) + '">除外</button>'
                + mkRankBtn(3, r3On, '💀🥉')
                + mkRankBtn(4, r4On, '💀4')
                + mkRankBtn(5, r5On, '💀5')
                + '</div>';

            var items = g.machines.map(function(m) {
                var checked = state.hiddenMachines[m] ? '' : ' checked';
                var cnt = installCount(m);
                return '<label class="aim-hidden-item">'
                    + '<input type="checkbox" class="aim-hidden-cb" data-machine="' + escapeAttr(m) + '"' + checked + '>'
                    + '<span>' + escapeHtml(shortNameOf(m)) + '</span>'
                    + '<span class="aim-hidden-count">' + cnt + '台</span>'
                    + '</label>';
            }).join('');

            return '<div class="aim-hidden-group">'
                + '<div class="aim-hidden-group-head">'
                + '<span class="aim-hidden-group-name">' + escapeHtml(g.name) + '</span>'
                + headBtns
                + '</div>'
                + '<div class="aim-hidden-group-body">' + items + '</div>'
                + '</div>';
        }).join('');

        panel.innerHTML = html;

        panel.querySelectorAll('.aim-hidden-cb').forEach(function(cb) {
            cb.addEventListener('change', function() {
                var m = this.dataset.machine;
                if (this.checked) delete state.hiddenMachines[m];
                else state.hiddenMachines[m] = true;
                rebuildVisible();
                saveState();
                renderBoard();
                renderDaysBoard();   // 除外した機種は日数ボードから外す
            });
        });

        panel.querySelectorAll('.aim-preset-show').forEach(function(btn) {
            btn.addEventListener('click', function() { applyPresetToHidden(this.dataset.preset, false); });
        });
        panel.querySelectorAll('.aim-preset-hide').forEach(function(btn) {
            btn.addEventListener('click', function() { applyPresetToHidden(this.dataset.preset, true); });
        });
        panel.querySelectorAll('.aim-group-days').forEach(function(sel) {
            sel.addEventListener('change', function() {
                var g = groupByKey[this.dataset.preset];
                var d = parseInt(this.value, 10);
                if (!g || isNaN(d)) return;
                setMachineDays(g.machines, d);
            });
        });
        panel.querySelectorAll('.aim-group-rank3, .aim-group-rank4, .aim-group-rank5').forEach(function(btn) {
            btn.addEventListener('click', function() {
                toggleRankForPreset(this.dataset.preset, parseInt(this.dataset.rank, 10));
            });
        });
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
            state.perUnit[chipKey(payload.machine, payload.kubi)] = targetZone;
            reorderInZone(targetZone, payload.machine, beforeMachine);
            saveState();
            renderBoard();
        }
    }

    function reorderInZone(zoneId, machine, beforeMachine) {
        ZONES.concat([{ id: UNPLACED }]).forEach(function(z) {
            if (!state.order[z.id]) return;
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

    function buildExportListEl() {
        var wrap = document.createElement('div');
        wrap.className = 'aim-export-list';
        var dateLabel = currentFile && typeof formatDate === 'function' ? formatDate(currentFile) : (currentFile || '-');
        var authorLabel = author ? '　作成: ' + author : '';
        
        // 凹み判定の条件（updateMeta と同じ取得ロジック）
        var days = (typeof MachineBadge !== 'undefined') ? MachineBadge.getBadgeDays() : '?';
        var base = (typeof MachineBadge !== 'undefined' && MachineBadge.getBadgeBase() === 'prev') ? '前日基準' : '当日含む';
        var col  = (typeof MachineBadge !== 'undefined') ? MachineBadge.getTargetColumn() : '差枚';
        
        var hasCustomDays = Object.keys(state.daysByMachine).some(function(m) {
            return state.placement[m] !== undefined && builtRaw[m] !== undefined;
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
            + '<div class="aim-export-sub">' + escapeHtml(dateLabel) + escapeHtml(authorLabel) + '</div>'
            + '<div class="aim-export-meta">'
            +   '凹み判定: ' + escapeHtml(String(days)) + '日累積' + (hasCustomDays ? '（一部機種は個別の日数）' : '') + '・' + escapeHtml(base) + '・' + escapeHtml(col)
            +   (windowText ? '<br>集計期間: ' + escapeHtml(windowText) : '')
            + '</div>';
        wrap.appendChild(head);

        ZONES.forEach(function(zone) {
            var machines = machinesInZone(zone.id);
            var section = document.createElement('div');
            section.className = 'aim-export-section aim-export-' + zone.id;
            var zoneHead = document.createElement('div');
            zoneHead.className = 'aim-export-zone-label';
            zoneHead.textContent = zone.label;
            section.appendChild(zoneHead);
            var anyRow = false;
            machines.forEach(function(machine) {
                var items = itemsForMachineInZone(machine, zone.id).filter(function(it) {
                    return !state.excluded[chipKey(machine, it.kubi)];
                });
                if (items.length === 0) return;
                anyRow = true;
                var row = document.createElement('div');
                row.className = 'aim-export-row';
                var name = document.createElement('span');
                name.className = 'aim-export-name';
                name.textContent = shortNameOf(machine)
                    + (state.daysByMachine[machine] ? '（' + state.daysByMachine[machine] + '日）' : '');
                row.appendChild(name);
                items.forEach(function(it) {
                    var unit = document.createElement('span');
                    unit.className = 'aim-export-unit aim-export-kubi-' + it.kubi;
                    unit.textContent = kubiMedal(it.kubi) + ' ' + it.num;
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

    function exportImage() {
        if (typeof html2canvas === 'undefined') { alert('画像ライブラリ(html2canvas)が読み込まれていません。'); return; }
    
        var holder = document.createElement('div');
        // -99999px ではなく、画面内だが見えない位置に置く（html2canvasの描画範囲対策）
        holder.style.position = 'fixed';
        holder.style.left = '0';
        holder.style.top = '0';
        holder.style.opacity = '0';
        holder.style.pointerEvents = 'none';
        holder.style.zIndex = '-1';
    
        var listEl = buildExportListEl();
        holder.appendChild(listEl);
        document.body.appendChild(holder);
    
        // CSS変数を実値に解決してインラインへ焼き込む（html2canvasのvar()未解決対策）
        inlineComputedColors(listEl);
    
        // 背景色を実値で取得（listEl自身から取る方が確実）
        var bg = getComputedStyle(listEl).backgroundColor;
        if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') bg = '#1a1a2e';
    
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
            document.body.removeChild(holder);
            var dateStr = currentFile ? currentFile.replace('data/', '').replace('.csv', '') : 'aim';
            canvas.toBlob(function(blob) {
                if (!blob) return;
                var url = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = url; a.download = '狙い台_' + dateStr + (author ? '_' + author : '') + '.png';
                document.body.appendChild(a); a.click(); document.body.removeChild(a);
                setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
            }, 'image/png');
        }).catch(function(err) {
            if (holder.parentNode) document.body.removeChild(holder);
            console.error('画像出力エラー:', err);
            alert('画像の出力に失敗しました。');
        });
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

    var reviewPresetMap = null;

    function computeReviewPresetMap(reviewFile, machineSet) {
        var map = {};
        var machines = Object.keys(machineSet);
        if (machines.length === 0) return map;

        var machineOptions = (typeof getMachineOptionsForDate === 'function')
            ? getMachineOptionsForDate(reviewFile)
            : machines.map(function(m) { return { value: m, count: 1 }; });

        var presets = orderedPresetsForHidden();
        var assigned = {};
        presets.forEach(function(p) {
            var resolved = (typeof MachinePreset !== 'undefined')
                ? (MachinePreset.resolve(p, machineOptions, machineOptions) || [])
                : [];
            resolved.forEach(function(machine) {
                if (!machineSet[machine]) return;
                if (assigned[machine]) return;
                assigned[machine] = true;
                map[machine] = p.id;
            });
        });
        machines.forEach(function(m) { if (!assigned[m]) map[m] = OTHER_PRESET_KEY; });
        return map;
    }

    function reviewPresetKeyOf(machine) {
        return (reviewPresetMap && reviewPresetMap[machine]) ? reviewPresetMap[machine] : OTHER_PRESET_KEY;
    }

    function buildReviewKubiList(reviewFile) {
        if (typeof MachineBadge === 'undefined') return [];
        if (!reviewFile || !dataCache || !dataCache[reviewFile]) return [];

        var savedBase = null;
        try { savedBase = localStorage.getItem(MB_BASE_KEY); } catch (e) {}

        var list = [];
        try {
            try { localStorage.setItem(MB_BASE_KEY, 'prev'); } catch (e) {}
            if (typeof MachineBadge.loadSettings === 'function') MachineBadge.loadSettings();

            var rawData = dataCache[reviewFile].map(function(r) { return Object.assign({}, r); });
            if (typeof addMechanicalRateToData === 'function') rawData = addMechanicalRateToData(rawData);
            var badged = assignBadgesPerMachine(rawData, reviewFile, reviewState.daysByMachine);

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
        } finally {
            try {
                if (savedBase === null) localStorage.removeItem(MB_BASE_KEY);
                else localStorage.setItem(MB_BASE_KEY, savedBase);
            } catch (e) {}
            if (typeof MachineBadge.loadSettings === 'function') MachineBadge.loadSettings();
        }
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

        var machineSet = {};
        kubiList.forEach(function(it) { machineSet[it.machine] = true; });
        reviewPresetMap = computeReviewPresetMap(reviewFile, machineSet);

        var byZone = { top: [], high: [], other: [], last: [] };

        kubiList.forEach(function(it) {
            // 振り返り対象はシートに載っている機種のみ（未配置は対象外）
            var zone = reviewZoneOf(it.machine, it.kubi);
            if (zone === null) return;

            // 3〜5位の表示/非表示チェック
            if (it.kubi >= 3) {
                var pkey = reviewPresetKeyOf(it.machine);
                if (!isRankVisibleForPresetKey(pkey, it.kubi, reviewState)) return;
            }

            var key = chipKey(it.machine, it.kubi);
            if (reviewState.excluded[key]) return;
            if (reviewState.hiddenMachines[it.machine]) return;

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
            reviewState.hiddenMachines = Object.assign({}, state.hiddenMachines);
            reviewState.hiddenRanksByPreset = JSON.parse(JSON.stringify(state.hiddenRanksByPreset || {}));
            reviewState.daysByMachine = Object.assign({}, state.daysByMachine);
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
        reviewState.hiddenMachines = data.hiddenMachines || {};
        // hiddenRanksByPreset のマイグレーション入りロード
        var legacyRank3 = data.rank3ByPreset || {};
        var hidden = data.hiddenRanksByPreset || {};
        if (Object.keys(legacyRank3).length > 0 && Object.keys(hidden).length === 0) {
            Object.keys(legacyRank3).forEach(function(pk) {
                if (!hidden[pk]) hidden[pk] = {};
                if (legacyRank3[pk] === false) hidden[pk][3] = true;
            });
        }
        reviewState.hiddenRanksByPreset = hidden;
        reviewState.daysByMachine = sanitizeDaysMap(data.daysByMachine);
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
        if (!confirm('シートを白紙に戻しますか?（配置・除外・機種除外・並び順・凹みランク表示設定・機種別の凹み日数がすべてクリアされます）')) return;
        blankState();
        saveState();
        buildData();
        renderBoard();   // 全機種が未配置エリアに並ぶ
    }

    // ========== 日付ナビ ==========

    // date input の値（YYYY-MM-DD）を受けて基準日を移動。
    // 存在しない日・未来日は「データが存在しません」と通知して最新日にする。
    function gotoFile(inputVal) {
        var file = inputDateToFile(inputVal);
        if (!file) {
            toast('その日のデータが存在しません。最新日を表示します。');
            aimDateFile = aimSortedFiles()[0] || null;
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
            // 選べる範囲を実データの最古〜最新に制限（未来日は max で抑止）
            if (files.length) {
                input.max = fileToInputDate(files[0]);                 // 最新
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
        bind('aimExportImageBtn', exportImage);
        bind('aimResetBtn', resetPlacement);
        bind('aimSettingsToggle', toggleSettingsPanel);
        bind('aimCloudSaveBtn', cloudSave);
        bind('aimCloudDeleteBtn', cloudDelete);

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

        var cloudList = document.getElementById('aimCloudList');
        if (cloudList) {
            cloudList.addEventListener('change', function() {
                if (this.value) cloudLoad(this.value);
            });
        }

        document.addEventListener('keydown', function(e) { if (e.key === 'Escape') closeCardMenu(); });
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

    return { setupEvents: setupEvents, render: render, open: open, close: close, exportImage: exportImage };
})();
