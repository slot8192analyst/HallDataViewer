// ===================
// 日別タブの切り替え表示（機種別 / 凹み順位別）
//   日付と機種フィルターは台データと共通。filterAndRender の最後に update() が呼ばれる。
// ===================

var DailyViews = (function() {
    'use strict';

    var STORAGE_KEY = 'dailyViewSettings';
    var MAX_RANK_ROW = 5;       // 成績表で個別の行にする順位（以降は「6位以下」にまとめる）

    var settings = {
        view: 'units',          // 'units' | 'machine' | 'dent'
        days: null,             // 凹み期間（null は機種内バッジの集計期間に合わせる）
        period: 30,             // 「期間の傾向」の集計期間（データのある日数。0 = 全期間）
        minUnits: 5,            // 凹み順位の対象にする機種の最低台数
        maxRank: 5              // 該当台一覧に出す順位（0 = すべて）
    };
    try { Object.assign(settings, JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}); } catch (e) {}

    if (settings.period === 1) settings.period = 30;   // 廃止した「表示日のみ」が保存されている場合

    var current = { file: null, machines: [] };
    var sortState = {};         // { tableId: { key, dir } }
    var renderTimer = null;

    function save() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) {}
    }

    // ========== 集計の共通部品 ==========

    function toNum(v) {
        return parseInt(String(v).replace(/,/g, ''), 10) || 0;
    }

    function newStat() {
        return { count: 0, totalSa: 0, totalG: 0, win: 0, totalCum: 0 };
    }

    function addStat(stat, sa, games, cum) {
        stat.count++;
        stat.totalSa += sa;
        stat.totalG += games;
        stat.totalCum += cum || 0;
        if (sa > 0) stat.win++;
    }

    function statValues(s) {
        var n = s.count;
        return {
            count: n,
            avgSa: n ? Math.round(s.totalSa / n) : null,
            totalSa: n ? s.totalSa : null,
            winRate: n ? s.win / n * 100 : null,
            avgG: n ? Math.round(s.totalG / n) : null,
            rate: n ? calculateMechanicalRate(s.totalG, s.totalSa) : null,
            avgCum: n ? Math.round(s.totalCum / n) : null
        };
    }

    // ========== 機種別 ==========

    function computeMachineStats(rows, machines) {
        var groups = {};
        var total = newStat();
        rows.forEach(function(row) {
            var name = row['機種名'] || '';
            if (machines.length && machines.indexOf(name) === -1) return;
            (groups[name] = groups[name] || []).push(row);
        });

        var result = [];
        var variety = newStat();
        Object.keys(groups).forEach(function(name) {
            // 1台だけの機種はまとめる（機種フィルターで選んでいるときは個別に出す）
            var single = groups[name].length === 1 && !machines.length;
            var stat = single ? variety : newStat();
            groups[name].forEach(function(row) {
                var sa = toNum(row['差枚']), g = toNum(row['G数']);
                addStat(stat, sa, g);
                addStat(total, sa, g);
            });
            if (!single) result.push(Object.assign({ name: name }, statValues(stat)));
        });
        if (variety.count) {
            result.push(Object.assign({ name: 'バラエティ（1台機種）' }, statValues(variety)));
        }
        return { rows: result, total: Object.assign({ name: '全体' }, statValues(total)) };
    }

    // ========== 凹み順位 ==========

    // 店休日: データはあるが全台のG数が0の日（データ自体が無い日は、ファイル一覧に出ないので数えない）
    function isClosedDay(file) {
        var rows = dataCache[file];
        return !!rows && rows.length > 0 && rows.every(function(row) { return toNum(row['G数']) === 0; });
    }

    function dateKeyOf(file) {
        return isVirtualFile(file) ? virtualFileToDateKey(file) : getDateKeyFromFilename(file);
    }

    // カレンダー上の通し番号（日数の引き算用）
    function dayNumber(file) {
        var p = dateKeyOf(file).split('_');
        return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000;
    }

    /**
     * 凹み期間に使うファイル。対象日の前日から days 日前までのカレンダー範囲に固定し、
     * 範囲内にデータの無い日・店休日・除外日があっても、その分を遡って補わない。
     * 範囲がデータの開始日より前にはみ出す場合は null。
     */
    function dentWindow(allFiles, idx, days, firstDay) {
        var from = dayNumber(allFiles[idx]) - days;
        if (from < firstDay) return null;
        var files = [];
        for (var i = idx + 1; i < allFiles.length && dayNumber(allFiles[i]) >= from; i++) {
            if (!MachineBadge.isExcludedDate(dateKeyOf(allFiles[i]))) files.push(allFiles[i]);
        }
        return files;
    }

    /**
     * 1日分の凹み順位を付ける（常に前日基準）。
     * allFiles: 新しい順の表示用ファイル一覧（店休日を除く） / idx: 対象日の位置
     * 戻り値: null（凹み期間に集計できるデータが無い） または
     *         [{ machine, num, rank, cum, dataDays, row }]
     * 設置日数が足りない台も、期間内にある分の累積で順位に含める（1日も無い台は除く）。
     */
    function rankOneDay(allFiles, idx, rows, opts, getDiffMap) {
        var windowFiles = dentWindow(allFiles, idx, opts.days, opts.firstDay);
        if (!windowFiles || !windowFiles.length) return null;

        var maps = windowFiles.map(getDiffMap);
        var groups = {};
        rows.forEach(function(row) {
            var name = row['機種名'] || '';
            if (opts.machines.length && opts.machines.indexOf(name) === -1) return;
            var key = name + '_' + row['台番号'];
            var cum = 0, dataDays = 0;
            maps.forEach(function(map) {
                if (map[key] === undefined) return;
                cum += map[key];
                dataDays++;
            });
            if (!dataDays) return;
            (groups[name] = groups[name] || []).push({ machine: name, num: row['台番号'], cum: cum, dataDays: dataDays, row: row });
        });

        var result = [];
        Object.keys(groups).forEach(function(name) {
            var items = groups[name];
            if (items.length < opts.minUnits) return;
            items.sort(function(a, b) { return a.cum - b.cum; });
            // 全台が同じ累積なら順位を付けない（バッジと同じ扱い）
            if (items[0].cum === items[items.length - 1].cum) return;
            items.forEach(function(item, i) {
                item.rank = (i > 0 && item.cum === items[i - 1].cum) ? items[i - 1].rank : i + 1;
                result.push(item);
            });
        });
        return result;
    }

    // 順位を付けた台の一覧 → 順位ごとの成績と全体
    function summarize(ranked) {
        var ranks = [];
        for (var r = 0; r <= MAX_RANK_ROW; r++) ranks.push(newStat());
        var total = newStat();
        ranked.forEach(function(item) {
            var sa = toNum(item.row['差枚']), g = toNum(item.row['G数']);
            addStat(ranks[Math.min(item.rank, MAX_RANK_ROW + 1) - 1], sa, g, item.cum);
            addStat(total, sa, g, item.cum);
        });
        return {
            rows: ranks.map(function(stat, i) {
                var label = i < MAX_RANK_ROW ? '💀' + (i + 1) + '位' : (MAX_RANK_ROW + 1) + '位以下';
                return Object.assign({ order: i, name: label }, statValues(stat));
            }),
            total: Object.assign({ name: '対象台の全体' }, statValues(total))
        };
    }

    /**
     * 表示日の当日結果・該当台と、期間の傾向を返す。
     * opts: { file, days, period, minUnits, machines }
     */
    function computeDentStats(opts) {
        // 店休日は凹み期間にも集計期間にも数えない（表示中の日だけは位置の基準として残す）
        var everyFile = getDisplayFiles();
        opts.firstDay = dayNumber(everyFile[everyFile.length - 1]);
        var allFiles = everyFile.filter(function(file) {
            return file === opts.file || !isClosedDay(file);
        });
        var start = allFiles.indexOf(opts.file);
        var diffMaps = {};
        function getDiffMap(file) {
            if (!diffMaps[file]) {
                var map = diffMaps[file] = {};
                (dataCache[file] || []).forEach(function(row) {
                    map[(row['機種名'] || '') + '_' + row['台番号']] = toNum(row['差枚']);
                });
            }
            return diffMaps[file];
        }

        var virtual = isVirtualFile(opts.file);
        var closed = isClosedDay(opts.file);
        var noResult = virtual || closed;       // 当日の結果が無い日

        // 表示日の該当台（仮想日は台の並びだけ最新日から借り、結果は空）
        var listRows = virtual ? buildVirtualRows() : (dataCache[opts.file] || []);
        var dayList = rankOneDay(allFiles, start, listRows, opts, getDiffMap);

        // 期間の傾向（結果のある日だけ。仮想日と店休日は除く）
        var first = noResult ? start + 1 : start;
        // 集計期間もカレンダー上の範囲で固定する
        var lastDay = dayNumber(opts.file) - (noResult ? 1 : 0);
        var fromDay = opts.period ? lastDay - opts.period + 1 : opts.firstDay;
        var usedDays = [];
        var periodItems = [];
        for (var i = first; i < allFiles.length && dayNumber(allFiles[i]) >= fromDay; i++) {
            var ranked = i === start ? dayList
                : rankOneDay(allFiles, i, dataCache[allFiles[i]] || [], opts, getDiffMap);
            if (!ranked) continue;
            usedDays.push(allFiles[i]);
            periodItems = periodItems.concat(ranked);
        }

        return {
            day: summarize(noResult ? [] : (dayList || [])),
            trend: summarize(periodItems),
            usedDays: usedDays,
            list: dayList || [],
            windowFiles: dentWindow(allFiles, start, opts.days, opts.firstDay) || [],
            listAvailable: !!dayList,
            virtual: virtual,
            closed: closed,
            noResult: noResult
        };
    }

    /**
     * 指定した日それぞれの凹み順位（傾向分析ページ用）。
     * opts: { days, minUnits, machines } / 戻り値: [{ file, items }]（items は集計不可なら null）
     */
    function rankDates(files, opts) {
        var everyFile = getDisplayFiles();
        var o = Object.assign({ firstDay: dayNumber(everyFile[everyFile.length - 1]) }, opts);
        var allFiles = everyFile.filter(function(file) { return !isClosedDay(file); });
        var diffMaps = {};
        function getDiffMap(file) {
            if (!diffMaps[file]) {
                var map = diffMaps[file] = {};
                (dataCache[file] || []).forEach(function(row) {
                    map[(row['機種名'] || '') + '_' + row['台番号']] = toNum(row['差枚']);
                });
            }
            return diffMaps[file];
        }
        return files.map(function(file) {
            var idx = allFiles.indexOf(file);
            return { file: file, items: idx < 0 ? null
                : rankOneDay(allFiles, idx, dataCache[file] || [], o, getDiffMap) };
        });
    }

    // ========== 表の描画 ==========

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function cell(value, type) {
        if (value === null || value === undefined) return '<td>-</td>';
        if (type === 'diff') {
            var cls = value > 0 ? 'plus' : value < 0 ? 'minus' : '';
            return '<td class="' + cls + '">' + (value >= 0 ? '+' : '') + value.toLocaleString() + '</td>';
        }
        if (type === 'rate') return '<td class="' + getMechanicalRateClass(value) + '">' + formatMechanicalRate(value) + '</td>';
        if (type === 'pct') return '<td>' + value.toFixed(1) + '%</td>';
        if (type === 'int') return '<td>' + value.toLocaleString() + '</td>';
        return '<td class="dv-name">' + esc(value) + '</td>';
    }

    /**
     * cols: [{ key, label, type }] / pinned: 先頭に固定する合計行
     * 見出しタップで並び替え
     */
    function renderTable(id, cols, rows, pinned, defaultSort) {
        var table = document.getElementById(id);
        if (!table) return;
        var sort = sortState[id] || defaultSort;
        var sorted = rows.slice();
        if (sort) {
            sorted.sort(function(a, b) {
                var x = a[sort.key], y = b[sort.key];
                if (x === y) return 0;
                if (x === null || x === undefined) return 1;
                if (y === null || y === undefined) return -1;
                var diff = (typeof x === 'number' && typeof y === 'number')
                    ? x - y : String(x).localeCompare(String(y), 'ja', { numeric: true });
                return diff * sort.dir;
            });
        }

        function tr(row, cls) {
            return '<tr' + (cls ? ' class="' + cls + '"' : '') + '>'
                + cols.map(function(c) { return cell(row[c.key], c.type); }).join('') + '</tr>';
        }

        table.innerHTML = '<thead><tr>' + cols.map(function(c) {
            var mark = sort && sort.key === c.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : '';
            return '<th data-key="' + c.key + '">' + c.label + mark + '</th>';
        }).join('') + '</tr></thead><tbody>'
            + (pinned ? tr(pinned, 'dv-total') : '')
            + (sorted.length ? sorted.map(function(r) { return tr(r); }).join('')
                : '<tr><td class="dv-empty" colspan="' + cols.length + '">該当なし</td></tr>')
            + '</tbody>';

        table.querySelectorAll('th').forEach(function(th) {
            th.addEventListener('click', function() {
                var key = th.dataset.key;
                var dir = sort && sort.key === key ? -sort.dir : (key === cols[0].key ? 1 : -1);
                sortState[id] = { key: key, dir: dir };
                renderTable(id, cols, rows, pinned, defaultSort);
            });
        });
    }

    var STAT_COLS = [
        { key: 'avgSa', label: '平均差枚', type: 'diff' },
        { key: 'totalSa', label: '総差枚', type: 'diff' },
        { key: 'winRate', label: '勝率', type: 'pct' },
        { key: 'avgG', label: '平均G数', type: 'int' },
        { key: 'rate', label: '機械割', type: 'rate' }
    ];

    function setText(id, text) {
        var el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function renderMachineView() {
        var virtual = isVirtualFile(current.file);
        var rows = virtual ? [] : (dataCache[current.file] || []);
        var stats = computeMachineStats(rows, current.machines);
        setText('dvMachineNote', virtual
            ? 'この日はまだデータがありません。'
            : '表示日の集計です。見出しをタップすると並び替えます。');
        renderTable('dvMachineTable',
            [{ key: 'name', label: '機種名' }, { key: 'count', label: '台数', type: 'int' }].concat(STAT_COLS),
            stats.rows, stats.total.count ? stats.total : null, { key: 'avgSa', dir: -1 });
    }

    function dayLabel(file) {
        return formatDate(file);
    }

    function renderDentView() {
        var days = settings.days || MachineBadge.getBadgeDays();
        var opts = {
            file: current.file, days: days, period: settings.period,
            minUnits: settings.minUnits, machines: current.machines
        };
        var res = computeDentStats(opts);
        document.getElementById('dvDentDays').value = String(days);

        var dateText = res.virtual
            ? formatVirtualDateLabel(virtualFileToDateKey(current.file)) : dayLabel(current.file);

        var notes = ['前日までの' + days + '日間（うち集計できるのは' + res.windowFiles.length
            + '日）の累積差枚が低い順に、機種内で順位を付けています。データの無い日や店休日があっても遡りません。'];
        if (MachineBadge.isExEvent() || MachineBadge.isExTail05()) {
            notes.push('凹み期間はバッジ設定の除外日（'
                + [MachineBadge.isExEvent() ? 'イベント日' : '', MachineBadge.isExTail05() ? '末尾0・5の日' : ''].filter(Boolean).join('・')
                + '）を除いて数えます。');
        }
        if (HallData.store.loadingState && !HallData.store.loadingState.fullLoadComplete) {
            notes.push('⏳ 過去データを読み込み中です。完了すると再集計します。');
        }
        setText('dvDentNote', notes.join(' '));

        function summaryCols(prefix) {
            return [{ key: 'name', label: '順位' }, { key: 'count', label: prefix === '当日' ? '台数' : '延べ台数', type: 'int' },
                    { key: 'avgCum', label: '凹み期間の平均累積', type: 'diff' }].concat(STAT_COLS.map(function(c) {
                return { key: c.key, label: prefix + c.label, type: c.type };
            }));
        }

        setText('dvDentDayTitle', dateText + ' の順位ごとの当日結果');
        setText('dvDentDayNote', res.closed ? 'この日は店休日（全台G数0）です。'
            : res.virtual ? 'この日はまだ結果がありません。'
            : (res.listAvailable ? '' : '凹み期間に集計できるデータがありません。'));
        renderTable('dvDentSummary', summaryCols('当日'), res.day.rows, res.day.total, null);

        setText('dvDentTrendNote', res.usedDays.length
            ? '各日の当日結果を順位ごとに合計しています。対象: ' + dayLabel(res.usedDays[res.usedDays.length - 1])
                + ' 〜 ' + dayLabel(res.usedDays[0]) + '（' + res.usedDays.length + '日分）'
            : '集計できる日がありません。');
        renderTable('dvDentTrend', summaryCols(''), res.trend.rows, res.trend.total, null);

        var maxRank = settings.maxRank;
        var list = res.list.filter(function(item) {
            return !maxRank || item.rank <= maxRank;
        }).map(function(item) {
            var sa = res.noResult ? null : toNum(item.row['差枚']);
            var g = res.noResult ? null : toNum(item.row['G数']);
            return {
                rank: item.rank, name: item.machine, num: toNum(item.num), cum: item.cum, dataDays: item.dataDays,
                sa: sa, games: g, rate: res.noResult ? null : calculateMechanicalRate(g, sa)
            };
        });
        list.sort(function(a, b) { return a.rank - b.rank || a.cum - b.cum; });

        setText('dvDentListTitle', dateText + ' の該当台' + (res.listAvailable ? '（' + list.length + '台）' : '（集計できるデータなし）'));
        renderTable('dvDentList',
            [{ key: 'rank', label: '順位', type: 'int' }, { key: 'name', label: '機種名' },
             { key: 'num', label: '台番号', type: 'int' }, { key: 'cum', label: '累積差枚', type: 'diff' },
             { key: 'dataDays', label: '累積日数', type: 'int' },
             { key: 'sa', label: '当日差枚', type: 'diff' }, { key: 'games', label: 'G数', type: 'int' },
             { key: 'rate', label: '機械割', type: 'rate' }],
            list, null, null);
    }

    // ========== 表示の切り替え ==========

    function render() {
        clearTimeout(renderTimer);
        if (!current.file || settings.view === 'units') return;
        if (settings.view === 'machine') {
            renderMachineView();
            return;
        }
        // 全期間は時間がかかるので、先に画面を更新してから集計する
        setText('dvDentNote', '集計中...');
        renderTimer = setTimeout(renderDentView, 30);
    }

    function applyView() {
        document.querySelectorAll('#dailyViewTabs button').forEach(function(btn) {
            var active = btn.dataset.view === settings.view;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.querySelectorAll('[data-view-panel]').forEach(function(panel) {
            panel.hidden = panel.dataset.viewPanel !== settings.view;
        });
    }

    function fillOptions(select, from, to, suffix) {
        for (var n = from; n <= to; n++) select.add(new Option(n + suffix, n));
    }

    // partial の挿入後に一度だけイベントを張る
    function setup() {
        var tabs = document.getElementById('dailyViewTabs');
        if (!tabs || tabs.dataset.ready) return;
        tabs.dataset.ready = '1';

        tabs.addEventListener('click', function(e) {
            var btn = e.target.closest('button[data-view]');
            if (!btn) return;
            settings.view = btn.dataset.view;
            save();
            applyView();
            render();
        });

        fillOptions(document.getElementById('dvDentDays'), 1, 15, '日');
        fillOptions(document.getElementById('dvDentMinUnits'), 2, 10, '台以上');

        [['dvDentPeriod', 'period'], ['dvDentMinUnits', 'minUnits'],
         ['dvDentMaxRank', 'maxRank'], ['dvDentDays', 'days']].forEach(function(pair) {
            var el = document.getElementById(pair[0]);
            if (pair[1] !== 'days') el.value = String(settings[pair[1]]);
            el.addEventListener('change', function() {
                settings[pair[1]] = parseInt(el.value, 10);
                save();
                render();
            });
        });

        applyView();
    }

    function update(file, machines) {
        current = { file: file, machines: machines || [] };
        setup();
        render();
    }

    return {
        update: update,
        computeDentStats: computeDentStats,
        rankDates: rankDates,
        isClosedDay: isClosedDay,
        stats: { toNum: toNum, newStat: newStat, addStat: addStat, values: statValues },
        computeMachineStats: computeMachineStats
    };
})();
