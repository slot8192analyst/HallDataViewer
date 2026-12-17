// ===================
// 島図タブ
// ===================

var IslandMap = (function() {
    'use strict';

    // 状態管理
    var state = {
        config: null,
        unitDataMap: {},
        machineShortNames: {},
        currentDateIndex: 0,
        viewMode: 'diff',
        selectedUnit: null,
        initialized: false,
        // 狙いモード（狙い目シート）
        aimSheets: null,        // クラウドのシート一覧 [{author, date_key}]（null=未取得）
        aimAuthor: '',          // 選択中シートの作成者
        aimSheetCache: {},      // author → シート data
        aimTargets: {},         // 台番号(数字) → { machine, kubi, zone, cumVal }
        aimStatus: '',          // '' | 'loading' | 'error' | 'nosheet' | 'noaim'
        aimToken: 0,            // 非同期の取り違え防止
        aimText: ''             // テキスト入力モード（空=シート選択モード）。入力した台番号と💀順位を島図に反映
    };

    var AIM_AUTHOR_KEY = 'islandAimSheetAuthor';
    var AIM_TEXT_DRAFT_KEY = 'islandAimTextDraft';   // テキスト入力欄の下書き（モードは保持しない）

    // 狙いモードのゾーン配色（theme.css の --color-zone-* と同じ。明度計算のため16進で持つ）
    var AIM_ZONE_COLORS = {
        top:   '#ef4444',
        high:  '#f97316',
        other: '#fbbf24',
        last:  '#6b7280'
    };

    // ヒートマップの色設定（赤系統一・差枚モード用）
    var HEATMAP_COLORS = {
        positive: [
            '#5a3a3a', '#6a3030', '#7a2828', '#8a2020',
            '#aa1818', '#cc1010', '#ee0808', '#ff0000'
        ],
        negative: [
            '#3a3232', '#322828', '#2a2020', '#221818',
            '#1a1212', '#140c0c', '#0e0808', '#080404'
        ],
        zero: '#2a2a2a'
    };

    // 凹みバッジ用の配色（死に台=暖色/タコだし=寒色、1〜3位を濃淡で表現）
    var BADGE_COLORS = {
        kubi: { 1: '#FF3B30', 2: '#FF8C42', 3: '#FFC98C' },
        tako: { 1: '#4A3AFF', 2: '#6C7CE0', 3: '#AAB8F0' }
    };

    function pad2(n) { return (n < 10 ? '0' : '') + n; }

    // ===================
    // 表示対象ファイル（日別タブと同じく、メモ用の仮想最新日を先頭に含む）
    // ===================

    // 島図は「最新実データ日の翌日 〜 今日+1年」まで毎日ぶんの仮想日（メモ用）を先頭側に足す。
    // 未来日も選べ、台の差枚等は空・台一覧は最新実データ日を流用（buildVirtualRows）。
    // 実データが入った日は実ファイルに自動で切り替わる（仮想日は「最新実データ日より後」だけ）。
    var FUTURE_HORIZON_DAYS = 365;
    var _filesCache = null;
    var _filesCacheSig = '';

    function todayDateKey() {
        var d = new Date();
        return d.getFullYear() + '_' + pad2(d.getMonth() + 1) + '_' + pad2(d.getDate());
    }

    function getFiles() {
        var real = sortFilesByDate(CSV_FILES, true);
        var canVirtual = real.length > 0 && typeof getDateKeyFromFilename === 'function'
            && typeof addOneDayToDateKey === 'function' && typeof VIRTUAL_FILE_PREFIX === 'string';
        if (!canVirtual) return (typeof getDisplayFiles === 'function') ? getDisplayFiles() : real;

        var latestKey = getDateKeyFromFilename(real[0]);
        if (!latestKey) return real;
        var today = todayDateKey();
        var sig = real.length + '|' + latestKey + '|' + today;
        if (_filesCache && _filesCacheSig === sig) return _filesCache;

        // 起点（今日と最新実データ日の遅い方）から FUTURE_HORIZON_DAYS 日先まで
        var endKey = today > latestKey ? today : latestKey;
        for (var i = 0; i < FUTURE_HORIZON_DAYS; i++) endKey = addOneDayToDateKey(endKey);

        var virtuals = [];
        var key = addOneDayToDateKey(latestKey);
        var guard = 0;
        while (key && key <= endKey && guard++ < 1000) {
            virtuals.push(VIRTUAL_FILE_PREFIX + key + '.csv');
            key = addOneDayToDateKey(key);
        }
        virtuals.reverse();   // 新しい日が先頭

        _filesCache = virtuals.concat(real);
        _filesCacheSig = sig;
        return _filesCache;
    }

    // 「⏭」: 今日（端末の現在年月日）の位置。今日が表示対象に無ければ最新実データ日。
    function findTodayIndex() {
        var files = getFiles();
        var today = todayDateKey();
        var firstReal = -1;
        for (var i = 0; i < files.length; i++) {
            if (fileToDateKey(files[i]) === today) return i;
            if (firstReal === -1 && !isVirtual(files[i])) firstReal = i;
        }
        return firstReal === -1 ? 0 : firstReal;
    }

    function isVirtual(file) {
        return !!file && (typeof isVirtualFile === 'function') && isVirtualFile(file);
    }

    function fileToDateKey(file) {
        if (!file) return '';
        if (isVirtual(file)) return (typeof virtualFileToDateKey === 'function') ? (virtualFileToDateKey(file) || '') : '';
        return (typeof getDateKeyFromFilename === 'function') ? (getDateKeyFromFilename(file) || '') : '';
    }

    function currentFileName() {
        return getFiles()[state.currentDateIndex] || null;
    }

    function currentDateKey() {
        return fileToDateKey(currentFileName());
    }

    function isCurrentVirtual() {
        return isVirtual(currentFileName());
    }

    function formatDateLabel(file) {
        if (isVirtual(file)) {
            var lbl = (typeof formatVirtualDateLabel === 'function')
                ? formatVirtualDateLabel(fileToDateKey(file)) : fileToDateKey(file).replace(/_/g, '/');
            return '📝 ' + lbl + ' メモ';
        }
        return formatDate(file) + '（' + getDayOfWeekName(getDayOfWeek(file)) + '）';
    }

    // ===================
    // 初期化
    // ===================

    async function init() {
        if (state.initialized) {
            await render();
            return;
        }

        await loadMachineShortNames();
        await loadIslandConfig();

        // 初期表示は日別タブと同じく「最新の実データ日」（仮想日は ⏭ か日付選択で開く）
        var initFiles = getFiles();
        for (var fi = 0; fi < initFiles.length; fi++) {
            if (!isVirtual(initFiles[fi])) { state.currentDateIndex = fi; break; }
        }

        setupEventListeners();

        if (typeof SeatMemo !== 'undefined') {
            if (SeatMemo.init) SeatMemo.init();
            // メモが変わったら（日別タブ・クラウド同期・ポップアップ保存）島図のメモ印を更新
            if (SeatMemo.onChange) SeatMemo.onChange(function() { renderIslandMap(); });
        }

        await render();

        state.initialized = true;
    }

    async function loadMachineShortNames() {
        try {
            var response = await fetch('data/machine-short-names.json');
            if (!response.ok) throw new Error('機種省略名の読み込みに失敗');
            state.machineShortNames = await response.json();
            console.log('機種省略名を読み込みました:', Object.keys(state.machineShortNames).length + '件');
        } catch (e) {
            console.warn('機種省略名の読み込みエラー:', e);
            state.machineShortNames = {};
        }
    }

    async function loadIslandConfig() {
        try {
            var response = await fetch('data/island-config.json');
            if (!response.ok) throw new Error('島図設定の読み込みに失敗');
            state.config = await response.json();
            console.log('島図設定を読み込みました:', state.config.islands.length + '島');
        } catch (e) {
            console.error('島図設定エラー:', e);
            state.config = { areas: [], islands: [] };
        }
    }

    // ===================
    // データ取得
    // ===================

    async function loadUnitData() {
        var currentFile = currentFileName();

        if (!currentFile) {
            state.unitDataMap = {};
            return;
        }

        var data = await loadCSV(currentFile);
        if (!data) {
            state.unitDataMap = {};
            return;
        }

        data = addMechanicalRateToData(data);

        if (typeof TagEngine !== 'undefined') {
            data = data.map(function(row) {
                var newRow = Object.assign({}, row);
                newRow['_matchedTags'] = TagEngine.evaluateAll(row);
                return newRow;
            });
        }

        state.unitDataMap = {};
        data.forEach(function(row) {
            var unitNum = String(row['台番号']).replace(/\D/g, '');
            if (unitNum) {
                state.unitDataMap[unitNum] = row;
            }
        });
    }

    // ===================
    // 凹みバッジ（🐙タコだし / 💀死に台）
    // 日別タブと同じ MachineBadge モジュール・localStorage設定を共有する
    // ===================

    async function ensureBadgeWindowLoaded(currentFile) {
        if (typeof getDateKeyFromFilename !== 'function' || typeof loadMonthlyJSON !== 'function') return;
        // 仮想日は最新実データ日を集計起点にする
        var baseF = (isVirtual(currentFile) && typeof getVirtualBaseFile === 'function') ? getVirtualBaseFile() : currentFile;
        var dateKey = baseF ? getDateKeyFromFilename(baseF) : null;
        if (!dateKey) return;
        var parts = dateKey.split('_');
        var y = parseInt(parts[0], 10);
        var m = parseInt(parts[1], 10);
        if (isNaN(y) || isNaN(m)) return;

        // 集計期間が月をまたぐ場合に備えて、対象月＋前月をロードしておく
        var months = [y + '_' + pad2(m)];
        var prevM = m - 1, prevY = y;
        if (prevM < 1) { prevM = 12; prevY -= 1; }
        months.push(prevY + '_' + pad2(prevM));

        for (var i = 0; i < months.length; i++) {
            try {
                await loadMonthlyJSON('data/' + months[i] + '.json');
            } catch (e) {
                // 読み込めなくても、集計側で「未ロードで欠落」として警告表示される
            }
        }
    }

    async function computeIslandBadges() {
        if (typeof MachineBadge === 'undefined') return;

        var currentFile = currentFileName();
        if (!currentFile) return;

        await ensureBadgeWindowLoaded(currentFile);

        var rows = Object.keys(state.unitDataMap).map(function(k) {
            return state.unitDataMap[k];
        });
        if (rows.length === 0) return;

        var virt = isVirtual(currentFile);
        var badged = MachineBadge.assignBadges(
            rows,
            currentFile,
            dataCache,
            MachineBadge.getTargetColumn(),
            // 仮想日（メモ用の翌日）: 起点は最新実データ日=仮想日の前日。それを含めて数える。
            //   forcePrev だと起点の前日分が窓から抜けて1日足りなくなるため、forceBase:'current' で起点を含める。
            virt ? { baseFileOverride: getVirtualBaseFile(), forceBase: 'current', displayBase: 'prev' } : {}
        );

        badged.forEach(function(row) {
            var unitNum = String(row['台番号']).replace(/\D/g, '');
            if (unitNum) {
                state.unitDataMap[unitNum] = row;
            }
        });
    }

    // ===================
    // 狙いモード（狙い目シート）
    // 狙い台シート（クラウド）の条件（掲載機種・個別ゾーン・狙わない・機種別凹み日数）で
    // 表示中の日に狙う台を割り出し、島図上で目立たせる。
    // 凹みの計算は常に前日基準（表示日=TARGETの前日までの実績。イベント日などの除外もしない）。
    // 凹み日数（標準・機種別）はシートに保存された値を使い、閲覧者のローカル設定には依存しない。
    // 仮想日（データ無しのメモ日）は常に最新実データ日（=前日）までの実績で判定。
    // シートを選ぶと、そのシートのTARGET日（保存時の日付 date_key）へ表示日を自動で合わせる。
    // ===================

    function aimAvailable() {
        return typeof AimSheet !== 'undefined' && typeof AimSheet.computeTargets === 'function';
    }

    function loadAimSheetList(force) {
        if (!aimAvailable()) return Promise.resolve([]);
        if (state.aimSheets && !force) return Promise.resolve(state.aimSheets);
        return AimSheet.listCloudSheets().then(function(sheets) {
            state.aimSheets = sheets || [];
            return state.aimSheets;
        });
    }

    function renderAimSheetSelect() {
        var sel = document.getElementById('islandAimSheetSelect');
        if (!sel) return;
        var sheets = state.aimSheets || [];
        var opts = ['<option value="">シートを選択...</option>'];
        sheets.forEach(function(sh) {
            var label = sh.author + (sh.date_key ? '（' + String(sh.date_key).replace(/_/g, '/') + '）' : '');
            opts.push('<option value="' + escapeText(sh.author).replace(/"/g, '&quot;') + '">' + escapeText(label) + '</option>');
        });
        sel.innerHTML = opts.join('');
        var exists = sheets.some(function(sh) { return sh.author === state.aimAuthor; });
        if (!exists) state.aimAuthor = '';
        sel.value = state.aimAuthor;
    }

    function loadAimSheetData(author) {
        if (!author) return Promise.resolve(null);
        if (state.aimSheetCache[author]) return Promise.resolve(state.aimSheetCache[author]);
        return AimSheet.fetchCloudSheet(author).then(function(data) {
            if (data) state.aimSheetCache[author] = data;
            return data;
        });
    }

    // 表示中の日の狙い台を計算して state.aimTargets に入れる
    async function computeAimTargets() {
        var token = ++state.aimToken;
        state.aimTargets = {};
        state.aimStatus = '';

        // テキスト入力モード: シートもバッジ計算も使わず、書かれた台番号・左からの💀順位をそのまま反映する。
        //   表示日を変えても同じテキストで再解析する（台番号→機種は表示中の日のデータで引く）。
        if (state.aimText && aimAvailable() && typeof AimSheet.parseTextTargets === 'function') {
            var trows = Object.keys(state.unitDataMap).map(function(k) { return state.unitDataMap[k]; });
            var tres = AimSheet.parseTextTargets(state.aimText, trows);
            state.aimTargets = tres.targets;
            if (Object.keys(tres.targets).length === 0) state.aimStatus = 'noaim';
            return;
        }
        if (!aimAvailable() || typeof MachineBadge === 'undefined') { state.aimStatus = 'error'; return; }
        if (!state.aimAuthor) { state.aimStatus = 'nosheet'; return; }

        var sheet = null;
        try {
            sheet = await loadAimSheetData(state.aimAuthor);
        } catch (e) {
            console.warn('狙い目シートの読み込みエラー:', e);
            if (token === state.aimToken) state.aimStatus = 'error';
            return;
        }
        if (token !== state.aimToken) return;   // 後発の計算に任せる
        if (!sheet) { state.aimStatus = 'error'; return; }

        var currentFile = currentFileName();
        if (!currentFile) return;
        await ensureBadgeWindowLoaded(currentFile);
        if (token !== state.aimToken) return;

        var rows = Object.keys(state.unitDataMap).map(function(k) { return state.unitDataMap[k]; });
        var virt = isVirtual(currentFile);
        // 通常日: 表示日の前日までの実績で判定（forceBase:'prev'）。
        // 仮想日（データ無しのメモ日）: 当日データが無いので、最新実データ日（=前日）までで判定。
        //   最新実データ日を窓に含める（forceBase:'current'）。'prev' にすると前日が抜けてしまう。
        var baseFile = virt ? getVirtualBaseFile() : currentFile;
        var forceBase = virt ? 'current' : 'prev';
        var targets = AimSheet.computeTargets(sheet, rows, baseFile, { forceBase: forceBase });
        if (token !== state.aimToken) return;

        state.aimTargets = targets;
        if (Object.keys(targets).length === 0) state.aimStatus = 'noaim';
    }

    // 「📝 テキスト」: 台番号を直接入力して狙い表示にする（シートを使わない）
    function openAimTextDialog() {
        if (!aimAvailable() || typeof AimSheet.openTextDialog !== 'function') return;
        var draft = '';
        try { draft = localStorage.getItem(AIM_TEXT_DRAFT_KEY) || ''; } catch (e) {}
        AimSheet.openTextDialog({
            title: '📝 テキストで狙い台を入力',
            noteHtml: 'グループ見出し（1-50 / 51-100 / 101-200 / 201-）の下に、台番号をカンマ区切りで書きます。'
                + '<br>各行の<b>左から 💀1・💀2・💀3…</b> のバッジが付きます。💀バッジが付いていない台も指定できます。'
                + '<br>表示中の日の台データにある台番号が対象です。',
            initialText: state.aimText || draft,
            applyLabel: '島図に反映',
            getRows: function() {
                return Object.keys(state.unitDataMap).map(function(k) { return state.unitDataMap[k]; });
            },
            onDraft: function(text) {
                try { localStorage.setItem(AIM_TEXT_DRAFT_KEY, text); } catch (e) {}
            },
            onApply: function(result, text) {
                state.aimText = text;
                try { localStorage.setItem(AIM_TEXT_DRAFT_KEY, text); } catch (e) {}
                // シート選択は外す（テキストが優先）
                state.aimAuthor = '';
                try { localStorage.removeItem(AIM_AUTHOR_KEY); } catch (e) {}
                renderAimSheetSelect();
                refreshAimMode();
            }
        });
    }

    // テキストモードを抜ける（シートを選んだとき）
    function clearAimText() { state.aimText = ''; }

    function aimZoneLabel(zoneId) {
        var zs = aimAvailable() ? AimSheet.getZones() : [];
        for (var i = 0; i < zs.length; i++) { if (zs[i].id === zoneId) return zs[i].label; }
        return '';
    }

    function refreshAimMode() {
        // 選択UIと凡例を即反映 → 計算 → 再描画
        state.aimStatus = 'loading';
        renderLegend();
        return computeAimTargets().then(function() {
            renderLegend();
            renderIslandMap();
        });
    }

    // シートのTARGET日（クラウド一覧の date_key = 保存時のTARGET）へ表示日を移す。
    // 該当日が表示対象に無ければ何もしない。移動したら true。
    function gotoAimSheetDate(author) {
        var sheets = state.aimSheets || [];
        var sh = null;
        for (var i = 0; i < sheets.length; i++) { if (sheets[i].author === author) { sh = sheets[i]; break; } }
        if (!sh || !sh.date_key) return false;
        var key = String(sh.date_key).replace(/-/g, '_');
        var files = getFiles();
        for (var j = 0; j < files.length; j++) {
            if (fileToDateKey(files[j]) === key) {
                if (state.currentDateIndex === j) return false;
                state.currentDateIndex = j;
                return true;
            }
        }
        // 島図の表示対象より先の未来日がTARGETのシート → 最新実データ日の翌日（メモ日）に合わせる
        //（どちらも最新実データ日までの実績で判定するので結果は同じ）
        // （最新実データ日の翌日。表示対象の末尾=今日+1年より先のTARGETのときだけここに来る）
        if (files.length && key > fileToDateKey(files[0])) {
            var nextFile = (typeof getVirtualNextFile === 'function') ? getVirtualNextFile() : null;
            var nIdx = nextFile ? files.indexOf(nextFile) : -1;
            if (nIdx === -1 || state.currentDateIndex === nIdx) return false;
            state.currentDateIndex = nIdx;
            return true;
        }
        return false;
    }

    function enterAimMode() {
        var ctrl = document.getElementById('islandAimControls');
        if (ctrl) ctrl.hidden = false;
        var restored = false;
        var moved = false;
        try {
            if (!state.aimAuthor) {
                state.aimAuthor = localStorage.getItem(AIM_AUTHOR_KEY) || '';
                restored = !!state.aimAuthor;
            }
        } catch (e) {}
        state.aimStatus = 'loading';
        renderLegend();
        renderIslandMap();
        loadAimSheetList(false).then(function() {
            renderAimSheetSelect();
            // 前回選んだシートを復元したときも、そのTARGET日へ合わせる
            if (restored && state.aimAuthor) moved = gotoAimSheetDate(state.aimAuthor);
        }).catch(function(e) {
            console.warn('狙い目シート一覧の取得エラー:', e);
            state.aimSheets = [];
            renderAimSheetSelect();
        }).then(function() {
            if (state.viewMode !== 'aim') return;
            // 表示日が変わったときは台データも読み直す
            return moved ? render() : refreshAimMode();
        });
    }

    var _islandBadgeSheet = null;

    function ensureIslandBadgeSheet() {
        if (_islandBadgeSheet) return _islandBadgeSheet;
        if (typeof BottomSheet === 'undefined') return null;

        _islandBadgeSheet = BottomSheet.create('islandBadgeSheet', { title: '🐙💀 凹みバッジ設定' });
        _islandBadgeSheet.setContent(MachineBadge.renderSettingsHtml('islandMb'));

        MachineBadge.setupSettingsEvents('islandMb', function() {
            computeIslandBadges().then(function() {
                renderLegend();
                renderIslandMap();
            });
        });

        _islandBadgeSheet.onOpen(function() {
            MachineBadge.renderWindowInfo('islandMb');
        });

        return _islandBadgeSheet;
    }

    // ===================
    // 日付選択カレンダー（ボトムシート）
    // ===================

    var _islandDatePickerSheet = null;
    var _idpViewYear = null;
    var _idpViewMonth = null;

    function ensureIslandDatePickerSheet() {
        if (_islandDatePickerSheet) return _islandDatePickerSheet;
        if (typeof BottomSheet === 'undefined') return null;
        _islandDatePickerSheet = BottomSheet.create('islandDatePickerSheet', { title: '📅 日付を選択' });
        _islandDatePickerSheet.setContent('<div class="date-picker" id="islandDatePickerRoot"></div>');
        return _islandDatePickerSheet;
    }

    function getIslandDateIndex() {
        var map = {};
        getFiles().forEach(function(file) {
            var key = fileToDateKey(file);
            if (key) map[key] = file;
        });
        return map;
    }

    function initIslandDatePickerView() {
        var key = currentDateKey();
        var m = key && key.match(/^(\d{4})_(\d{2})_(\d{2})$/);
        if (m) {
            _idpViewYear = parseInt(m[1]);
            _idpViewMonth = parseInt(m[2]);
        } else {
            var now = new Date();
            _idpViewYear = now.getFullYear();
            _idpViewMonth = now.getMonth() + 1;
        }
    }

    function renderIslandDatePicker() {
        var root = document.getElementById('islandDatePickerRoot');
        if (!root) return;

        var dateMap = getIslandDateIndex();
        var y = _idpViewYear, mo = _idpViewMonth;

        var allKeys = Object.keys(dateMap);
        var minKey = allKeys.length ? allKeys.reduce(function(a, b) { return a < b ? a : b; }) : null;
        var maxKey = allKeys.length ? allKeys.reduce(function(a, b) { return a > b ? a : b; }) : null;
        var curFirst = y + '_' + pad2(mo) + '_01';
        var curLast  = y + '_' + pad2(mo) + '_31';
        var prevDisabled = minKey && curFirst <= minKey;
        var nextDisabled = maxKey && curLast  >= maxKey;

        var currentKey = currentDateKey();

        var weekdayNames = ['日', '月', '火', '水', '木', '金', '土'];
        var weekdaysHtml = weekdayNames.map(function(w, i) {
            var cls = i === 0 ? ' dow-sun' : (i === 6 ? ' dow-sat' : '');
            return '<div class="date-picker-weekday' + cls + '">' + w + '</div>';
        }).join('');

        var firstDow = new Date(y, mo - 1, 1).getDay();
        var daysInMonth = new Date(y, mo, 0).getDate();

        var cells = '';
        for (var i = 0; i < firstDow; i++) {
            cells += '<div class="date-picker-cell is-empty"></div>';
        }
        for (var d = 1; d <= daysInMonth; d++) {
            var key = y + '_' + pad2(mo) + '_' + pad2(d);
            var file = dateMap[key];
            var isCurrent = (key === currentKey);
            if (!file) {
                cells += '<div class="date-picker-cell no-data">' + d + '</div>';
            } else {
                var isV = isVirtual(file);
                var cls = 'date-picker-cell' + (isCurrent ? ' is-current' : '') + (isV ? ' is-virtual' : '')
                    + (key === todayDateKey() ? ' is-today' : '');
                var mark = isV ? '<span class="cell-mark">📝</span>' : '';
                cells += '<div class="' + cls + '" data-file="' + file + '">' + d + mark + '</div>';
            }
        }

        root.innerHTML =
            '<div class="date-picker-header">'
            +   '<button class="date-picker-nav" id="islandDatePickerPrev"' + (prevDisabled ? ' disabled' : '') + '>◀</button>'
            +   '<span class="date-picker-month-label">' + y + '年 ' + mo + '月</span>'
            +   '<button class="date-picker-nav" id="islandDatePickerNext"' + (nextDisabled ? ' disabled' : '') + '>▶</button>'
            + '</div>'
            + '<div class="date-picker-weekdays">' + weekdaysHtml + '</div>'
            + '<div class="date-picker-grid">' + cells + '</div>';

        var prevBtnEl = document.getElementById('islandDatePickerPrev');
        if (prevBtnEl && !prevDisabled) {
            prevBtnEl.addEventListener('click', function() {
                _idpViewMonth--;
                if (_idpViewMonth < 1) { _idpViewMonth = 12; _idpViewYear--; }
                renderIslandDatePicker();
            });
        }
        var nextBtnEl = document.getElementById('islandDatePickerNext');
        if (nextBtnEl && !nextDisabled) {
            nextBtnEl.addEventListener('click', function() {
                _idpViewMonth++;
                if (_idpViewMonth > 12) { _idpViewMonth = 1; _idpViewYear++; }
                renderIslandDatePicker();
            });
        }

        root.querySelectorAll('.date-picker-cell[data-file]').forEach(function(cell) {
            cell.addEventListener('click', function() {
                var file = this.dataset.file;
                if (!file) return;
                var idx = getFiles().indexOf(file);
                if (idx !== -1) {
                    state.currentDateIndex = idx;
                    render();
                }
                if (_islandDatePickerSheet) _islandDatePickerSheet.close();
            });
        });
    }

    function openIslandDatePicker() {
        var sheet = ensureIslandDatePickerSheet();
        if (!sheet) return;
        initIslandDatePickerView();
        renderIslandDatePicker();
        sheet.open();
    }

    // ===================
    // 機種名の省略
    // ===================

    function getShortMachineName(fullName) {
        if (!fullName) return '';
        if (state.machineShortNames[fullName]) {
            return state.machineShortNames[fullName];
        }
        return fullName.length > 5 ? fullName.substring(0, 5) : fullName;
    }

    // ===================
    // 描画
    // ===================

    async function render() {
        await loadUnitData();
        updateDateNav();
        if (state.viewMode === 'badge') {
            await computeIslandBadges();
        } else if (state.viewMode === 'aim') {
            state.aimStatus = 'loading';
            await computeAimTargets();
        }
        renderLegend();
        renderIslandMap();
    }

    function updateDateNav() {
        var sortedFiles = getFiles();
        var currentFile = sortedFiles[state.currentDateIndex];

        var label = document.getElementById('islandDateLabel');
        if (label && currentFile) {
            label.textContent = formatDateLabel(currentFile);
        }

        var prevBtn = document.getElementById('islandPrevDate');
        var nextBtn = document.getElementById('islandNextDate');
        if (prevBtn) prevBtn.disabled = state.currentDateIndex >= sortedFiles.length - 1;
        if (nextBtn) nextBtn.disabled = state.currentDateIndex <= 0;
    }

    function renderLegend() {
        var container = document.getElementById('islandLegendItems');
        if (!container) return;

        var html = '';

        if (state.viewMode === 'diff') {
            html = renderHeatmapLegend([
                { color: HEATMAP_COLORS.positive[7], label: '+3000↑' },
                { color: HEATMAP_COLORS.positive[4], label: '+1000' },
                { color: HEATMAP_COLORS.positive[1], label: '+1' },
                { color: HEATMAP_COLORS.zero, label: '±0' },
                { color: HEATMAP_COLORS.negative[1], label: '-1' },
                { color: HEATMAP_COLORS.negative[4], label: '-1000' },
                { color: HEATMAP_COLORS.negative[7], label: '-3000↓' }
            ]);
        } else if (state.viewMode === 'badge') {
            html = renderHeatmapLegend([
                { color: BADGE_COLORS.kubi[1], label: '死に台 1位（熱）' },
                { color: BADGE_COLORS.kubi[2], label: '死に台 2位' },
                { color: BADGE_COLORS.kubi[3], label: '死に台 3位' },
                { color: BADGE_COLORS.tako[1], label: 'タコだし 1位' },
                { color: BADGE_COLORS.tako[2], label: 'タコだし 2位' },
                { color: BADGE_COLORS.tako[3], label: 'タコだし 3位' }
            ]);
            html += '<span class="legend-hint">両方に該当する台は死に台側の色を優先表示／数値は累積差枚（設定は⚙️）</span>';
        } else if (state.viewMode === 'aim') {
            html = renderAimLegend();
        }

        container.innerHTML = html;
    }

    function renderAimLegend() {
        if (state.aimStatus === 'loading') return '<span class="legend-hint">狙い目シートを読み込み中...</span>';
        if (state.aimText && state.aimStatus === 'noaim') {
            return '<span class="legend-hint">📝 テキストの台番号がこの日のデータに見つかりません（📝で入力を見直してください）</span>';
        }
        if (state.aimStatus === 'nosheet') return '<span class="legend-hint">🎯 上のセレクトから狙い目シートを選んでください</span>';
        if (state.aimStatus === 'error') return '<span class="legend-hint">⚠️ 狙い目シートを読み込めませんでした（🔄で再試行）</span>';

        var zones = aimAvailable() ? AimSheet.getZones() : [];
        var html = renderHeatmapLegend(zones.map(function(z) {
            return { color: AIM_ZONE_COLORS[z.id] || '#888', label: z.label };
        }));
        var n = Object.keys(state.aimTargets).length;
        if (state.aimStatus === 'noaim') {
            html += '<span class="legend-hint">この日はシートの条件に該当する台がありません</span>';
        } else {
            if (state.aimText) {
                html += '<span class="legend-hint">📝 テキスト入力: ' + n + '台／色は入場順ゾーン・💀は行の左からの順（シートに切り替えるには上のセレクトから選択）</span>';
            } else {
                var baseText = isCurrentVirtual() ? '前日（最新実データ日）までの実績で判定'
                    : '前日までの実績で判定';
                html += '<span class="legend-hint">🎯 ' + n + '台／色は入場順ゾーン・💀は凹み順位／' + baseText + '</span>';
            }
        }
        return html;
    }

    function renderHeatmapLegend(items) {
        var html = '';
        items.forEach(function(item) {
            html += '<div class="legend-item">';
            html += '<span class="legend-color" style="background:' + item.color + '"></span>';
            html += '<span class="legend-label">' + item.label + '</span>';
            html += '</div>';
        });
        return html;
    }

    function renderIslandMap() {
        var container = document.getElementById('islandMap');
        if (!container || !state.config) return;

        var html = '';

        var areas = state.config.areas || [];

        if (areas.length > 0) {
            areas.forEach(function(area) {
                var areaIslands = state.config.islands.filter(function(island) {
                    return island.area === area.id;
                });

                if (areaIslands.length === 0) return;

                html += '<div class="island-area" data-area="' + area.id + '">';
                html += '<div class="island-area-title">' + area.name + '</div>';
                html += '<div class="island-list">';

                areaIslands.forEach(function(island) {
                    html += renderIsland(island);
                });

                html += '</div></div>';
            });
        } else {
            html += '<div class="island-list">';
            state.config.islands.forEach(function(island) {
                html += renderIsland(island);
            });
            html += '</div>';
        }

        container.innerHTML = html;
        container.classList.toggle('mode-badge', state.viewMode === 'badge');

        container.querySelectorAll('.island-unit').forEach(function(unitEl) {
            unitEl.addEventListener('click', function() {
                var unitNum = this.dataset.unit;
                if (unitNum) {
                    showUnitDetail(unitNum);
                }
            });
        });
    }

    function renderIsland(island) {
        var rowCount = island.rows.length;
        var typeClass = island.type === 'vertical' ? 'island-vertical' : '';
        var sizeClass = rowCount === 1 ? 'island-single' : 'island-double';

        var html = '<div class="island-block ' + typeClass + ' ' + sizeClass + '" data-island="' + island.id + '">';
        html += '<div class="island-rows">';

        island.rows.forEach(function(row) {
            html += renderIslandRow(row);
        });

        html += '</div></div>';

        return html;
    }

    function renderIslandRow(row) {
        var html = '<div class="island-row">';

        row.units.forEach(function(unitNum) {
            html += renderUnit(unitNum);
        });

        html += '</div>';
        return html;
    }

    // ===================
    // インジケーター判定（🐙タコだし / 💀死に台）
    // 同一台が両方の条件に該当する場合（3台設置機種など）は
    // 死に台（凹み＝我々の間で「熱い」）側を優先して色をつける
    // ===================
    function getIndicatorInfo(badge) {
        if (!badge || typeof MachineBadge === 'undefined') return null;

        var kubiRanks = MachineBadge.getKubiRanks();
        var takoRanks = MachineBadge.getTakoRanks();

        var showKubi = badge.kubi !== null && badge.kubi !== undefined &&
            MachineBadge.isShowKubi() && kubiRanks.indexOf(badge.kubi) !== -1;
        var showTako = badge.tako !== null && badge.tako !== undefined &&
            MachineBadge.isShowTako() && takoRanks.indexOf(badge.tako) !== -1;

        // 優先順位: 死に台 > タコだし
        if (showKubi) return { type: 'kubi', rank: badge.kubi };
        if (showTako) return { type: 'tako', rank: badge.tako };
        return null;
    }

    function renderUnit(unitNum) {
        if (unitNum === null || unitNum === 0) {
            return '<div class="island-unit spacer"></div>';
        }

        var unitStr = String(unitNum);
        var data = state.unitDataMap[unitStr] || null;

        var style = getUnitStyle(data);
        var subText = getUnitSubText(data);
        var machineName = data ? getShortMachineName(data['機種名']) : '';
        var dataClass = data ? '' : ' no-data';

        var aimInfo = null;
        if (data && state.viewMode === 'aim' && state.aimStatus !== 'loading') {
            aimInfo = state.aimTargets[unitStr] || null;
            dataClass += aimInfo ? ' isl-aim-target' : ' isl-aim-dim';
        }

        var html = '<div class="island-unit' + dataClass + '" data-unit="' + unitStr + '" style="' + style + '">';
        if (aimInfo && aimInfo.kubi) html += '<span class="unit-aim-mark">💀' + aimInfo.kubi + '</span>';
        html += '<div class="unit-number">' + unitStr + '</div>';
        html += '<div class="unit-machine">' + machineName + '</div>';
        if (subText) {
            html += '<div class="unit-sub unit-sub-neutral">' + subText + '</div>';
        }
        if (data) html += renderMemoMark(unitStr);
        html += '</div>';

        return html;
    }

    // 台タイル右上のメモ印（設定4/5/6 → 最大の設定を色付き数字、着席者のみなら 👤）
    function renderMemoMark(unitStr) {
        if (typeof SeatMemo === 'undefined') return '';
        var key = currentDateKey();
        if (!key) return '';
        var memo = SeatMemo.getMemo(key, unitStr);
        if (!memo) return '';
        var settings = (memo.setting || []).map(String).sort();
        var html = '';
        if (settings.length > 0) {
            html = '<span class="unit-memo-mark memo-set-' + settings[settings.length - 1] + '">'
                 + settings.join('') + '</span>';
        } else if (memo.person) {
            html = '<span class="unit-memo-mark unit-memo-person">👤</span>';
        }
        return html;
    }

    function getUnitStyle(data) {
        if (!data) return 'background: var(--bg-base); opacity: 0.4;';

        // 仮想日（差枚などの実データなし）: 差枚モードは無色。バッジモードは通常どおり前日基準で表示
        if (isCurrentVirtual() && state.viewMode === 'diff') {
            return 'background: #2a2a2a; color: #fff;';
        }

        var bgColor = '';
        var textColor = '';

        switch (state.viewMode) {
            case 'diff':
                var diff = parseInt(String(data['差枚']).replace(/[+,]/g, '')) || 0;
                bgColor = getColorByValue(diff);
                textColor = getBrightness(bgColor) > 100 ? '#000' : '#fff';
                break;

            case 'badge':
                var info = getIndicatorInfo(data['_machineBadge']);
                if (info) {
                    bgColor = BADGE_COLORS[info.type][info.rank];
                    textColor = getBrightness(bgColor) > 100 ? '#000' : '#fff';
                } else {
                    bgColor = '#2a2a2a';
                    textColor = '#fff';
                }
                break;

            case 'aim':
                var aim = state.aimTargets[String(data['台番号']).replace(/\D/g, '')];
                if (aim && state.aimStatus !== 'loading') {
                    bgColor = AIM_ZONE_COLORS[aim.zone] || '#888';
                    textColor = getBrightness(bgColor) > 140 ? '#000' : '#fff';
                } else {
                    bgColor = '#2a2a2a';
                    textColor = '#fff';
                }
                break;

            default:
                bgColor = '#3a3a3a';
                textColor = '#fff';
        }

        return 'background: ' + bgColor + '; color: ' + textColor + ';';
    }

    function getUnitSubText(data) {
        if (!data) return '';

        switch (state.viewMode) {
            case 'diff':
                if (isCurrentVirtual()) return '';
                var diff = parseInt(String(data['差枚']).replace(/[+,]/g, '')) || 0;
                return (diff >= 0 ? '+' : '') + diff.toLocaleString();

            case 'badge':
                var badge = data['_machineBadge'];
                if (!badge || badge.cumVal === null || badge.cumVal === undefined) return '-';
                // 数値色は個別指定せず、getUnitStyleが決めた文字色（白/黒）を継承する
                return (badge.cumVal >= 0 ? '+' : '') + badge.cumVal.toLocaleString();

            case 'aim':
                var aimT = state.aimTargets[String(data['台番号']).replace(/\D/g, '')];
                return (aimT && state.aimStatus !== 'loading') ? aimZoneLabel(aimT.zone) : '';

            default:
                return '';
        }
    }

    // ===================
    // 差枚モード用カラー計算
    // ===================

    function getColorByValue(value) {
        var thresholds = [200, 500, 1000, 1500, 2000, 2500, 3000];

        if (value === 0) return HEATMAP_COLORS.zero;

        if (value > 0) {
            for (var i = thresholds.length - 1; i >= 0; i--) {
                if (value >= thresholds[i]) {
                    return HEATMAP_COLORS.positive[i + 1];
                }
            }
            return HEATMAP_COLORS.positive[0];
        } else {
            var absValue = Math.abs(value);
            for (var j = thresholds.length - 1; j >= 0; j--) {
                if (absValue >= thresholds[j]) {
                    return HEATMAP_COLORS.negative[j + 1];
                }
            }
            return HEATMAP_COLORS.negative[0];
        }
    }

    function getBrightness(hexColor) {
        if (!hexColor || hexColor.charAt(0) !== '#') return 50;
        var hex = hexColor.replace('#', '');
        if (hex.length !== 6) return 50;
        var r = parseInt(hex.substr(0, 2), 16);
        var g = parseInt(hex.substr(2, 2), 16);
        var b = parseInt(hex.substr(4, 2), 16);
        return (r * 299 + g * 587 + b * 114) / 1000;
    }

    // ===================
    // 台詳細モーダル
    // ===================

    function showUnitDetail(unitNum) {
        var data = state.unitDataMap[unitNum];
        var modal = document.getElementById('islandUnitModal');
        var title = document.getElementById('islandUnitModalTitle');
        var body = document.getElementById('islandUnitModalBody');

        if (!modal || !title || !body) return;

        title.textContent = '台番号: ' + unitNum;

        if (!data) {
            body.innerHTML = '<div class="unit-detail-empty">この台のデータはありません</div>';
        } else {
            var html = '<div class="unit-detail-grid">';

            html += renderDetailRow('機種名', data['機種名'] || '-');

            if (isCurrentVirtual()) {
                // 仮想日: 実データなし。バッジ・位置・メモのみ
                if (data['_machineBadge'] && typeof MachineBadge !== 'undefined' && state.viewMode === 'badge') {
                    html += renderDetailRow('凹みバッジ', MachineBadge.renderBadgeInner(data['_machineBadge']));
                }
                if (typeof renderPositionTags === 'function') {
                    var vPos = renderPositionTags(unitNum, { compact: false });
                    if (vPos) html += renderDetailRow('位置', vPos);
                }
                html += renderAimDetailRow(unitNum);
                html += '</div>';
                html += renderMemoSection();
                body.innerHTML = html;
                mountMemoEditor(unitNum, data);
                modal.classList.add('active');
                state.selectedUnit = unitNum;
                return;
            }

            var diff = parseInt(String(data['差枚']).replace(/[+,]/g, '')) || 0;
            var diffClass = diff > 0 ? 'plus' : diff < 0 ? 'minus' : '';
            html += renderDetailRow('差枚', '<span class="' + diffClass + '">' + (diff >= 0 ? '+' : '') + diff.toLocaleString() + '枚</span>');

            var games = parseInt(String(data['G数']).replace(/,/g, '')) || 0;
            html += renderDetailRow('G数', games.toLocaleString() + ' G');

            var rate = data['機械割'];
            var rateClass = rate >= 100 ? 'plus' : 'minus';
            html += renderDetailRow('機械割', '<span class="' + rateClass + '">' + (rate ? rate.toFixed(2) + '%' : '-') + '</span>');

            html += renderDetailRow('BB', data['BB'] || '0');
            html += renderDetailRow('RB', data['RB'] || '0');
            html += renderDetailRow('ART', data['ART'] || '0');

            if (data['_machineBadge']) {
                html += renderDetailRow('凹みバッジ', MachineBadge.renderBadgeInner(data['_machineBadge']));
            }
            html += renderAimDetailRow(unitNum);

            var tags = data['_matchedTags'] || [];
            if (tags.length > 0 && typeof TagEngine !== 'undefined') {
                var tagHtml = tags.map(function(tagId) {
                    var tag = TagEngine.get(tagId);
                    if (!tag) return '';
                    return '<span class="unit-detail-tag" style="background:' + tag.color + '20; border-color:' + tag.color + '; color:' + tag.color + ';">' + tag.icon + ' ' + tag.name + '</span>';
                }).join(' ');
                html += renderDetailRow('タグ', tagHtml);
            }

            if (typeof renderPositionTags === 'function') {
                var positionTags = renderPositionTags(unitNum, { compact: false });
                if (positionTags) {
                    html += renderDetailRow('位置', positionTags);
                }
            }

            html += '</div>';
            html += renderMemoSection();
            body.innerHTML = html;
            mountMemoEditor(unitNum, data);
        }

        modal.classList.add('active');
        state.selectedUnit = unitNum;
    }

    // ポップアップ内のメモ欄（日別タブと同じメモを共有）
    function renderMemoSection() {
        if (typeof SeatMemo === 'undefined' || !SeatMemo.mountEditor) return '';
        return '<div class="unit-detail-memo">'
             +   '<div class="unit-detail-memo-title">📝 着席メモ <span class="unit-detail-memo-date">' + escapeText(dateLabelShort()) + '</span></div>'
             +   '<div id="islandUnitMemoForm"></div>'
             + '</div>';
    }

    function dateLabelShort() {
        var f = currentFileName();
        if (!f) return '';
        return isVirtual(f) ? formatDateLabel(f).replace('📝 ', '').replace(' メモ', '（メモ用）') : formatDateLabel(f);
    }

    function escapeText(str) {
        return String(str === null || str === undefined ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function mountMemoEditor(unitNum, data) {
        if (typeof SeatMemo === 'undefined' || !SeatMemo.mountEditor) return;
        var root = document.getElementById('islandUnitMemoForm');
        var key = currentDateKey();
        if (!root || !key) return;
        SeatMemo.mountEditor(root, key, unitNum, data ? (data['機種名'] || '') : '', {
            onDone: hideUnitDetail
        });
    }

    function renderAimDetailRow(unitNum) {
        if (state.viewMode !== 'aim') return '';
        var t = state.aimTargets[String(unitNum)];
        if (!t) return '';
        var cum = (t.cumVal !== null && t.cumVal !== undefined)
            ? '（累積 ' + (t.cumVal >= 0 ? '+' : '') + t.cumVal.toLocaleString() + '枚）' : '';
        var kubiText = t.kubi ? ' ／ 💀' + (state.aimText ? '' : '凹み') + t.kubi + (state.aimText ? '' : '位') : '';
        return renderDetailRow('🎯 狙い', escapeText(aimZoneLabel(t.zone)) + kubiText + escapeText(cum));
    }

    function renderDetailRow(label, value) {
        return '<div class="unit-detail-row">' +
               '<span class="unit-detail-label">' + label + '</span>' +
               '<span class="unit-detail-value">' + value + '</span>' +
               '</div>';
    }

    function hideUnitDetail() {
        var modal = document.getElementById('islandUnitModal');
        if (modal) {
            modal.classList.remove('active');
        }
        state.selectedUnit = null;
    }

    // ===================
    // イベントリスナー
    // ===================

    function switchViewMode(mode) {
        state.viewMode = mode;

        var settingsBtn = document.getElementById('islandBadgeSettingsBtn');
        if (settingsBtn) settingsBtn.hidden = (mode !== 'badge');
        var aimCtrl = document.getElementById('islandAimControls');
        if (aimCtrl) aimCtrl.hidden = (mode !== 'aim');

        if (mode === 'aim') {
            enterAimMode();
        } else if (mode === 'badge') {
            computeIslandBadges().then(function() {
                renderLegend();
                renderIslandMap();
            });
        } else {
            renderLegend();
            renderIslandMap();
        }
    }

    function setupEventListeners() {
        var prevBtn = document.getElementById('islandPrevDate');
        var nextBtn = document.getElementById('islandNextDate');

        if (prevBtn) {
            prevBtn.addEventListener('click', function() {
                var sortedFiles = getFiles();
                if (state.currentDateIndex < sortedFiles.length - 1) {
                    state.currentDateIndex++;
                    render();
                }
            });
        }

        if (nextBtn) {
            nextBtn.addEventListener('click', function() {
                if (state.currentDateIndex > 0) {
                    state.currentDateIndex--;
                    render();
                }
            });
        }

        var latestBtn = document.getElementById('islandLatestDate');
        if (latestBtn) {
            latestBtn.addEventListener('click', function() {
                var ti = findTodayIndex();
                if (state.currentDateIndex !== ti) {
                    state.currentDateIndex = ti;
                    render();
                }
            });
        }

        var dateTrigger = document.getElementById('islandDateTrigger');
        if (dateTrigger) {
            dateTrigger.addEventListener('click', openIslandDatePicker);
        }

        document.querySelectorAll('.island-mode-btn').forEach(function(btn) {
            btn.addEventListener('click', function() {
                document.querySelectorAll('.island-mode-btn').forEach(function(b) {
                    b.classList.remove('active');
                });
                this.classList.add('active');
                switchViewMode(this.dataset.mode);
            });
        });

        var badgeSettingsBtn = document.getElementById('islandBadgeSettingsBtn');
        if (badgeSettingsBtn) {
            badgeSettingsBtn.addEventListener('click', function() {
                var sheet = ensureIslandBadgeSheet();
                if (sheet) sheet.open();
            });
        }

        // 狙い台タブでシートを保存・削除したら、島図側のシート一覧/本体キャッシュを捨てる
        window.addEventListener('aimSheetsChanged', function() {
            state.aimSheets = null;
            state.aimSheetCache = {};
        });

        var aimSel = document.getElementById('islandAimSheetSelect');
        if (aimSel) {
            aimSel.addEventListener('change', function() {
                if (this.value) clearAimText();   // シートを選んだらテキストモードを抜ける
                state.aimAuthor = this.value;
                try { localStorage.setItem(AIM_AUTHOR_KEY, state.aimAuthor); } catch (e) {}
                // シートを選んだら、そのTARGET日へ表示日を自動で合わせる（日付が変わるなら表示全体を再描画）
                if (state.aimAuthor && gotoAimSheetDate(state.aimAuthor)) {
                    state.aimStatus = 'loading';
                    renderLegend();
                    render();
                } else {
                    refreshAimMode();
                }
            });
        }
        var aimTextBtn = document.getElementById('islandAimTextBtn');
        if (aimTextBtn) aimTextBtn.addEventListener('click', openAimTextDialog);
        var aimReload = document.getElementById('islandAimReloadBtn');
        if (aimReload) {
            aimReload.addEventListener('click', function() {
                // シート一覧・本体のキャッシュを捨ててクラウドから取り直す
                state.aimSheets = null;
                state.aimSheetCache = {};
                state.aimStatus = 'loading';
                renderLegend();
                loadAimSheetList(true).catch(function() { state.aimSheets = []; }).then(function() {
                    renderAimSheetSelect();
                    return refreshAimMode();
                });
            });
        }

        var closeBtn = document.getElementById('islandUnitModalClose');
        if (closeBtn) {
            closeBtn.addEventListener('click', hideUnitDetail);
        }

        var modal = document.getElementById('islandUnitModal');
        if (modal) {
            modal.addEventListener('click', function(e) {
                if (e.target === modal) {
                    hideUnitDetail();
                }
            });
        }

        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') {
                hideUnitDetail();
            }
        });
    }

    // ===================
    // 公開API
    // ===================

    return {
        init: init,
        render: render,
        setViewMode: function(mode) {
            switchViewMode(mode);
        },
        getState: function() {
            return state;
        }
    };

})();
