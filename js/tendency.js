// ===================
// 傾向分析ページ
//   指定した複数の日付について、凹み順位別・月別・機種別に集計する。
//   順位の付け方は日別タブの「凹み順位別」(DailyViews) と同じ。
// ===================

var Tendency = (function() {
    'use strict';

    var STORAGE_KEY = 'tendencyState';
    var PAGE_SIZE = 50;
    var RANKS = ['💀1位', '💀2位', '💀3位', '💀4位', '💀5位', '6位以下', '対象台全体'];
    var TOTAL = 6;
    // 色覚に配慮した配色（Okabe-Ito）。線種と点の形も変えて、色だけに頼らない
    var COLORS = ['#56B4E9', '#E69F00', '#009E73', '#F0E442', '#CC79A7', '#D55E00', '#999999'];
    var DASHES = [[], [8, 4], [2, 3], [10, 3, 2, 3], [5, 5], [1, 4], []];
    var POINTS = ['circle', 'triangle', 'rect', 'rectRot', 'star', 'crossRot', 'rectRounded'];
    var METRICS = { avgSa: '平均差枚', winRate: '勝率', rate: '機械割' };
    var SPECIALS = { monthDay: '月日ぞろ目', doubleDigit: '日ぞろ目', hasEvent: 'イベントあり' };
    var WEEK = ['日', '月', '火', '水', '木', '金', '土'];

    var state = {
        dates: null,            // null は「直近30日」（未操作）
        days: 0, minUnits: 5, machines: [], metric: 'avgSa', tab: 'rank',
        unit: 'month', ma: 0, raw: false, series: [0, 1, 2, TOTAL],
        month: '', compare: TOTAL, pick: ''
    };
    var undoStack = [], calMonth = '', focusKey = '';
    var data = null, charts = {}, tables = {}, timer = null, machineSelect = null, lastParam = null;

    function $(id) { return document.getElementById(id); }
    function S() { return DailyViews.stats; }
    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function keyOf(file) { return getDateKeyFromFilename(file); }
    function fileOf(key) { return 'data/' + key + '.csv'; }
    function loading() { return !!(HallData.store.loadingState && !HallData.store.loadingState.fullLoadComplete); }
    function dateObj(key) { var p = key.split('_'); return new Date(+p[0], +p[1] - 1, +p[2]); }
    function dateLabel(key) {
        return new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
            .format(dateObj(key));
    }
    function monthLabel(m) { var p = m.split('_'); return p[0] + '年' + (+p[1]) + '月'; }

    // 店休日を除く、読み込み済みの日付キー（新しい順）
    function openKeys() {
        return sortFilesByDate(CSV_FILES, true)
            .filter(function(f) { return !DailyViews.isClosedDay(f); }).map(keyOf);
    }

    function selectedKeys() {
        var open = openKeys();
        if (state.dates === null) return open.slice(0, 30);
        var set = new Set(state.dates);
        return open.filter(function(k) { return set.has(k); });
    }

    // ========== 状態の保存（URL と localStorage） ==========

    // 日付は月ごとのビット列にして URL を短くする
    function packDates(keys) {
        var months = {};
        keys.forEach(function(k) {
            var m = k.slice(0, 4) + k.slice(5, 7);
            months[m] = (months[m] || 0) + Math.pow(2, +k.slice(8) - 1);
        });
        return Object.keys(months).map(function(m) { return m + '-' + months[m].toString(36); }).join('.');
    }

    function unpackDates(text) {
        var keys = [];
        String(text).split('.').forEach(function(part) {
            var p = /^(\d{4})(\d{2})-([0-9a-z]+)$/.exec(part);
            if (!p) return;
            var bits = parseInt(p[3], 36);
            for (var d = 1; d <= 31; d++) {
                if (Math.floor(bits / Math.pow(2, d - 1)) % 2) keys.push(p[1] + '_' + p[2] + '_' + String(d).padStart(2, '0'));
            }
        });
        return keys;
    }

    function serialize() {
        var q = new URLSearchParams();
        if (state.dates !== null) q.set('d', packDates(state.dates));
        ['days', 'minUnits', 'metric', 'tab', 'unit', 'ma', 'compare', 'month', 'pick'].forEach(function(k) { q.set(k, state[k]); });
        q.set('raw', state.raw ? 1 : 0);
        q.set('series', state.series.join(','));
        state.machines.forEach(function(m) { q.append('machine', m); });
        return q.toString();
    }

    function restore(text) {
        var q = new URLSearchParams(text);
        state.dates = q.has('d') ? unpackDates(q.get('d')) : null;
        ['days', 'minUnits', 'ma', 'compare'].forEach(function(k) {
            if (q.has(k)) state[k] = parseInt(q.get(k), 10) || 0;
        });
        if (METRICS[q.get('metric')]) state.metric = q.get('metric');
        if (['rank', 'trend', 'machine'].indexOf(q.get('tab')) !== -1) state.tab = q.get('tab');
        if (['month', 'day'].indexOf(q.get('unit')) !== -1) state.unit = q.get('unit');
        state.month = q.get('month') || '';
        state.pick = q.get('pick') || '';
        state.raw = q.get('raw') === '1';
        if (q.has('series')) state.series = q.get('series').split(',').filter(Boolean).map(Number);
        state.machines = q.getAll('machine');
    }

    function save() {
        var text = serialize();
        try { localStorage.setItem(STORAGE_KEY, text); } catch (e) {}
        if (location.hash.indexOf('#tendency') === 0) {
            lastParam = text;
            history.replaceState(null, '', '#tendency/' + encodeURIComponent(text));
        }
    }

    // ========== 日付の指定 ==========

    function setDates(keys, message) {
        undoStack.push(state.dates);
        if (undoStack.length > 30) undoStack.shift();
        state.dates = keys;
        refresh();
        if (message) $('tdLive').textContent = message;
    }

    function toggleDates(keys, on, message) {
        // 未読込の月の選択も残すため、読み込み済みに絞る前の一覧を元にする
        var set = new Set(state.dates === null ? selectedKeys() : state.dates);
        keys.forEach(function(k) { if (on) set.add(k); else set.delete(k); });
        setDates(Array.from(set), message);
    }

    function chips(id, name, items, type) {
        $(id).innerHTML = items.map(function(item) {
            return '<label class="td-chip"><input type="' + (type || 'checkbox') + '" name="' + name + '" value="'
                + esc(item[0]) + '"><span>' + esc(item[1]) + '</span></label>';
        }).join('') || '<span class="td-note">イベントの登録がありません。</span>';
    }

    function applyFilter() {
        var form = $('tdFilterForm');
        var fd = new FormData(form);
        var from = String(fd.get('from') || '').replace(/-/g, '_');
        var to = String(fd.get('to') || '').replace(/-/g, '_');
        var weekdays = fd.getAll('weekday'), suffixes = fd.getAll('suffix');
        var specials = fd.getAll('special'), events = fd.getAll('event');
        var and = fd.get('logic') === 'and';
        var keys = openKeys();
        var recent = parseInt(fd.get('recent'), 10);
        if (recent) keys = keys.slice(0, recent);

        keys = keys.filter(function(key) {
            if ((from && key < from) || (to && key > to)) return false;
            var d = dateObj(key), month = d.getMonth() + 1, day = d.getDate();
            var dayEvents = getEventsForDate(key);
            var conditions = [];
            if (weekdays.length) conditions.push(weekdays.indexOf(String(d.getDay())) !== -1);
            if (suffixes.length) conditions.push(suffixes.indexOf(String(day % 10)) !== -1);
            if (specials.length) conditions.push(specials.some(function(s) {
                if (s === 'monthDay') return month === day;
                if (s === 'doubleDigit') return day === 11 || day === 22;
                return dayEvents.some(hasEventOrPerformers);
            }));
            if (events.length) conditions.push(dayEvents.some(function(e) {
                return [].concat(e.name).some(function(n) { return events.indexOf(String(n).trim()) !== -1; });
            }));
            if (!conditions.length) return true;
            return and ? conditions.every(Boolean) : conditions.some(Boolean);
        });

        if (keys.length) calMonth = keys[0].slice(0, 7);
        setDates(keys, keys.length + '日を選択しました');
    }

    function eventText(key) {
        return getEventsForDate(key).filter(isValidEvent).map(function(e) {
            return getEventDisplayName(e).name;
        }).filter(Boolean).join('、');
    }

    function renderCalendar() {
        var all = sortFilesByDate(CSV_FILES, true);
        var months = Array.from(new Set(all.map(function(f) { return keyOf(f).slice(0, 7); })));
        if (months.indexOf(calMonth) === -1) calMonth = months[0];
        $('tdMonth').innerHTML = months.map(function(m) {
            return '<option value="' + m + '"' + (m === calMonth ? ' selected' : '') + '>' + monthLabel(m) + '</option>';
        }).join('');
        var i = months.indexOf(calMonth);
        $('tdPrevMonth').disabled = i >= months.length - 1;
        $('tdNextMonth').disabled = i <= 0;

        var have = new Set(all.map(keyOf)), open = new Set(openKeys()), selected = new Set(selectedKeys());
        var p = calMonth.split('_'), y = +p[0], m = +p[1];
        var last = new Date(y, m, 0).getDate();
        var enabled = [];
        for (var d = 1; d <= last; d++) {
            var k = calMonth + '_' + String(d).padStart(2, '0');
            if (open.has(k)) enabled.push(k);
        }
        if (enabled.indexOf(focusKey) === -1) focusKey = enabled[0] || '';

        var html = '<span></span>'.repeat(new Date(y, m - 1, 1).getDay());
        for (d = 1; d <= last; d++) {
            var key = calMonth + '_' + String(d).padStart(2, '0');
            var ev = eventText(key);
            var closed = have.has(key) && !open.has(key);
            var label = dateLabel(key) + (closed ? ' 店休日' : !have.has(key) ? ' データなし' : '') + (ev ? ' ' + ev : '');
            html += '<button type="button" class="td-day" data-key="' + key + '" tabindex="' + (key === focusKey ? 0 : -1)
                + '" aria-pressed="' + selected.has(key) + '" aria-label="' + esc(label) + '" title="' + esc(label) + '"'
                + (open.has(key) ? '' : ' disabled') + '>' + d
                + '<small aria-hidden="true">' + (closed ? '休' : ev ? '●' : '') + '</small></button>';
        }
        $('tdDays').innerHTML = html;
    }

    function shiftMonth(step) {
        var select = $('tdMonth');
        var next = select.options[select.selectedIndex - step];   // 選択肢は新しい順
        if (!next) return false;
        calMonth = next.value;
        renderCalendar();
        return true;
    }

    function onDayKey(e) {
        var btn = e.target.closest('.td-day');
        if (!btn) return;
        var buttons = Array.from($('tdDays').querySelectorAll('.td-day'));
        var i = buttons.indexOf(btn), weekday = dateObj(btn.dataset.key).getDay();
        var move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday }[e.key];
        if (e.key === 'PageUp' || e.key === 'PageDown') {
            e.preventDefault();
            if (shiftMonth(e.key === 'PageUp' ? -1 : 1)) {
                var first = $('tdDays').querySelector('.td-day[tabindex="0"]');
                if (first) first.focus();
            }
            return;
        }
        if (move === undefined) return;
        e.preventDefault();
        var target = buttons[i + move];
        if (!target || target.disabled) return;
        btn.tabIndex = -1;
        target.tabIndex = 0;
        focusKey = target.dataset.key;
        target.focus();
    }

    // ========== 集計 ==========

    function bucket() { return RANKS.map(function() { return S().newStat(); }); }
    function get(obj, key, make) { return obj[key] || (obj[key] = make()); }

    function mergeStats(list) {
        var sum = S().newStat();
        list.forEach(function(s) {
            Object.keys(sum).forEach(function(k) { sum[k] += s[k]; });
        });
        return sum;
    }

    function compute() {
        var keys = selectedKeys().slice().reverse();      // 古い順
        var days = state.days || MachineBadge.getBadgeDays();
        var filter = state.machines;
        var ranked = DailyViews.rankDates(keys.map(fileOf), { days: days, minUnits: state.minUnits, machines: filter });
        var res = { keys: keys, days: days, all: bucket(), byDay: {}, byMonth: {}, machines: {}, months: [], unranked: 0 };

        function machine(name) {
            return get(res.machines, name, function() { return { ranks: {}, plain: {} }; });
        }

        ranked.forEach(function(day, i) {
            var key = keys[i], month = key.slice(0, 7);
            if (res.months.indexOf(month) === -1) res.months.push(month);
            var dayBucket = get(res.byDay, key, bucket);
            var monthBucket = get(res.byMonth, month, bucket);
            if (!day.items || !day.items.length) res.unranked++;

            (day.items || []).forEach(function(item) {
                var sa = S().toNum(item.row['差枚']), g = S().toNum(item.row['G数']);
                var m = machine(item.machine);
                var targets = [res.all, dayBucket, monthBucket,
                    get(m.ranks, '', bucket), get(m.ranks, month, bucket)];
                var r = Math.min(item.rank, TOTAL) - 1;
                targets.forEach(function(b) {
                    S().addStat(b[r], sa, g, item.cum);
                    S().addStat(b[TOTAL], sa, g, item.cum);
                });
            });

            var rows = dataCache[fileOf(key)] || [];
            var counts = getMachineCountsFromData(rows);
            rows.forEach(function(row) {
                var name = row['機種名'] || '';
                if (filter.length && filter.indexOf(name) === -1) return;
                // 1台だけの機種はまとめる（日別タブの「機種別」と同じ）
                if (!filter.length && counts[name] === 1) name = 'バラエティ（1台機種）';
                var m = machine(name);
                ['', month].forEach(function(period) {
                    S().addStat(get(m.plain, period, S().newStat), S().toNum(row['差枚']), S().toNum(row['G数']));
                });
            });
        });
        return res;
    }

    // ========== 表・コピー ==========

    function fmt(value, type) {
        if (value === null || value === undefined) return '-';
        if (type === 'int' || type === 'diff') {
            return new Intl.NumberFormat('ja-JP', { signDisplay: type === 'diff' ? 'exceptZero' : 'auto' }).format(value);
        }
        if (type === 'pct') return value.toFixed(1) + '%';
        if (type === 'rate') return value.toFixed(2) + '%';
        return String(value);
    }

    function metricType() { return { avgSa: 'diff', winRate: 'pct', rate: 'rate' }[state.metric]; }

    var STAT_COLS = [
        { key: 'count', label: '延べ台数', type: 'int' },
        { key: 'avgSa', label: '平均差枚', type: 'diff' },
        { key: 'totalSa', label: '総差枚', type: 'diff' },
        { key: 'winRate', label: '勝率', type: 'pct' },
        { key: 'avgG', label: '平均G数', type: 'int' },
        { key: 'rate', label: '機械割', type: 'rate' }
    ];
    var RANK_COLS = [{ key: 'name', label: '順位' }, STAT_COLS[0],
        { key: 'avgCum', label: '凹み期間の平均累積', type: 'diff' }].concat(STAT_COLS.slice(1));

    function rankRows(b) {
        return b.map(function(s, i) {
            return Object.assign({ name: RANKS[i], order: i, total: i === TOTAL }, S().values(s));
        });
    }

    // 行: 期間や機種 / 列: 順位
    function matrixCols(label) {
        return [{ key: 'name', label: label }].concat(RANKS.map(function(r, i) {
            return { key: 'r' + i, label: r, type: metricType() };
        }));
    }
    function matrixRow(name, order, b) {
        var row = { name: name, order: order };
        b.forEach(function(s, i) {
            row['r' + i] = S().values(s)[state.metric];
            row['n' + i] = s.count;
        });
        return row;
    }

    function sortedRows(model) {
        var sort = model.sort;
        var rows = model.rows.slice();
        if (!sort) return rows;
        return rows.sort(function(a, b) {
            if (!!a.total !== !!b.total) return a.total ? 1 : -1;
            var key = sort.key === 'name' && a.order !== undefined ? 'order' : sort.key;
            var x = a[key], y = b[key];
            if (x === y) return 0;
            if (x === null || x === undefined) return 1;
            if (y === null || y === undefined) return -1;
            return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'ja', { numeric: true })) * sort.dir;
        });
    }

    function table(id, cols, rows, defaultSort) {
        var old = tables[id] || {};
        tables[id] = { cols: cols, rows: rows, sort: old.sort || defaultSort, limit: old.limit || PAGE_SIZE };
        drawTable(id);
    }

    function drawTable(id) {
        var model = tables[id];
        var block = document.querySelector('[data-block="' + id + '"]');
        var rows = sortedRows(model);
        if (!block.firstChild) {
            var title = esc(block.dataset.title);
            block.innerHTML = '<div class="td-block-head"><h4>' + title + '</h4><div>'
                + '<button type="button" class="td-btn" data-copy="text" aria-label="' + title + 'をテキストでコピー">📋 テキスト</button>'
                + '<button type="button" class="td-btn" data-copy="tsv" aria-label="' + title + 'をタブ区切りでコピー">📋 表計算用</button>'
                + '</div></div><div class="td-scroll"></div><button type="button" class="td-btn td-more"></button>';
        }
        block.querySelector('.td-scroll').innerHTML = '<table class="td-table" aria-label="' + esc(block.dataset.title) + '"><thead><tr>'
            + model.cols.map(function(c) {
                var on = model.sort && model.sort.key === c.key;
                return '<th scope="col"' + (on ? ' aria-sort="' + (model.sort.dir > 0 ? 'ascending' : 'descending') + '"' : '')
                    + '><button type="button" data-sort="' + c.key + '">' + esc(c.label)
                    + (on ? (model.sort.dir > 0 ? ' ▲' : ' ▼') : '') + '</button></th>';
            }).join('') + '</tr></thead><tbody>'
            + (rows.length ? rows.slice(0, model.limit).map(function(row) {
                return '<tr' + (row.total ? ' class="td-total"' : '') + '>' + model.cols.map(function(c, i) {
                    var v = row[c.key];
                    if (i === 0) return '<th scope="row">' + esc(v) + '</th>';
                    var cls = c.type === 'diff' && v ? (v > 0 ? 'plus' : 'minus') : c.type === 'rate' ? getMechanicalRateClass(v) : '';
                    var n = row['n' + c.key.slice(1)];
                    return '<td class="' + cls + '">' + fmt(v, c.type) + (n ? '<small class="td-n">' + n + '台</small>' : '') + '</td>';
                }).join('') + '</tr>';
            }).join('') : '<tr><td colspan="' + model.cols.length + '">該当するデータがありません。日付や条件を変えてください。</td></tr>')
            + '</tbody></table>';
        var more = block.querySelector('.td-more');
        more.hidden = rows.length <= model.limit;
        more.textContent = 'さらに表示（残り' + (rows.length - model.limit) + '件）';
    }

    function headerLine() {
        var keys = data.keys;
        return '対象' + keys.length + '日（' + dateLabel(keys[0]) + ' 〜 ' + dateLabel(keys[keys.length - 1]) + '） / 凹み期間'
            + data.days + '日 / ' + state.minUnits + '台以上'
            + (state.machines.length ? ' / 機種: ' + state.machines.join('、') : '');
    }

    function copyText(id, kind) {
        var model = tables[id], rows = sortedRows(model), cols = model.cols;
        var title = document.querySelector('[data-block="' + id + '"]').dataset.title;
        if (id.indexOf('pick') === 0) title += '（' + $('tdPick').value + '）';
        if ((id === 'machine' || id === 'matrix') && state.month) title += '（' + monthLabel(state.month) + '）';
        if (id === 'daily' || id === 'matrix' || (id === 'trend')) title += '（' + METRICS[state.metric] + '）';
        if (id === 'trend' && state.ma) title += '（移動平均' + state.ma + (state.unit === 'month' ? 'か月' : '日') + '）';
        var out;
        if (kind === 'tsv') {
            out = [cols.map(function(c) { return c.label; }).join('\t')].concat(rows.map(function(r) {
                return cols.map(function(c) {
                    var v = r[c.key];
                    if (v === null || v === undefined) return '';
                    return c.type === 'pct' || c.type === 'rate' ? fmt(v, c.type) : String(v);
                }).join('\t');
            })).join('\n');
        } else {
            var isStats = cols.some(function(c) { return c.key === 'count'; });
            out = ['【' + title + '】' + headerLine()].concat(rows.map(function(r) {
                if (isStats) {
                    if (!r.count) return r.name + ': データなし';
                    return r.name + ': 平均' + fmt(r.avgSa, 'diff') + '枚 / 勝率' + fmt(r.winRate, 'pct')
                        + ' / 機械割' + fmt(r.rate, 'rate') + ' (延べ' + fmt(r.count, 'int') + '台)';
                }
                return r.name + ': ' + cols.slice(1).map(function(c) {
                    var n = r['n' + c.key.slice(1)];
                    return c.label + ' ' + fmt(r[c.key], c.type) + (c.type === 'diff' && r[c.key] !== null ? '枚' : '')
                        + (n ? '(' + n + '台)' : '');
                }).join(' / ');
            })).join('\n');
        }
        function done(ok) {
            var message = ok ? rows.length + '行をコピーしました' : 'コピーに失敗しました。ブラウザの権限を確認してください。';
            showCopyToast(message, !ok);
            $('tdLive').textContent = message;
        }
        if (!navigator.clipboard) { done(false); return; }
        navigator.clipboard.writeText(out).then(function() { done(true); }, function() { done(false); });
    }

    // ========== グラフ ==========

    function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

    function chart(id, config, label) {
        if (charts[id]) { charts[id].destroy(); delete charts[id]; }
        var canvas = $(id);
        canvas.setAttribute('aria-label', label + '。数値は表で確認できます。');
        if (typeof Chart === 'undefined') { canvas.parentNode.textContent = 'グラフを読み込めませんでした。再読み込みしてください。'; return; }
        var text = css('--text-secondary'), grid = css('--border-color');
        var o = config.options = Object.assign({ responsive: true, maintainAspectRatio: false }, config.options);
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) o.animation = false;
        o.plugins = Object.assign({ legend: { labels: { color: text, usePointStyle: true } },
            title: { display: true, text: label, color: css('--text-primary') } }, o.plugins);
        var scales = o.scales = o.scales || {};
        ['x', 'y'].forEach(function(a) {
            scales[a] = Object.assign({}, scales[a]);
            scales[a].ticks = Object.assign({ color: text }, scales[a].ticks);
            scales[a].grid = { color: grid };
        });
        charts[id] = new Chart(canvas, config);
    }

    function barChart(id, labels, values, label, horizontal) {
        chart(id, {
            type: 'bar',
            data: { labels: labels, datasets: [{
                label: METRICS[state.metric], data: values,
                backgroundColor: values.map(function(v) {
                    var base = state.metric === 'avgSa' ? 0 : state.metric === 'rate' ? 100 : null;
                    return base !== null && v < base ? '#E69F00' : '#56B4E9';
                })
            }] },
            options: { indexAxis: horizontal ? 'y' : 'x', plugins: { legend: { display: false } },
                // 長い機種名は軸では省略する（全体はタップ時の吹き出しと表で確認できる）
                scales: horizontal ? { y: { ticks: { autoSkip: false, callback: function(value) {
                    var name = this.getLabelForValue(value);
                    var max = this.chart.width < 500 ? 11 : 30;
                    return name.length > max ? name.slice(0, max) + '…' : name;
                } } } } : {} }
        }, label);
    }

    function line(label, values, i, faint) {
        return { label: label, data: values, borderColor: COLORS[i] + (faint ? '66' : ''), backgroundColor: COLORS[i],
            borderDash: faint ? [2, 2] : DASHES[i], borderWidth: faint ? 1 : 2, pointStyle: POINTS[i],
            pointRadius: values.length > 60 ? 0 : 4, spanGaps: true };
    }

    // ========== 各タブの描画 ==========

    function renderRank() {
        table('rank', RANK_COLS, rankRows(data.all));
        barChart('tdRankChart', RANKS, data.all.map(function(s) { return S().values(s)[state.metric]; }),
            '順位ごとの' + METRICS[state.metric]);
        table('daily', matrixCols('日付'), data.keys.map(function(k) {
            return matrixRow(dateLabel(k), +k.replace(/_/g, ''), data.byDay[k]);
        }), { key: 'name', dir: -1 });
    }

    function renderTrend() {
        var monthly = state.unit === 'month';
        var points = monthly ? data.months : data.keys;
        var buckets = points.map(function(p) { return monthly ? data.byMonth[p] : data.byDay[p]; });
        var labels = points.map(monthly ? monthLabel : dateLabel);
        var sizes = monthly ? [0, 2, 3, 6] : [0, 5, 10, 30];
        if (sizes.indexOf(state.ma) === -1) state.ma = 0;
        $('tdMa').innerHTML = sizes.map(function(n) {
            return '<option value="' + n + '"' + (n === state.ma ? ' selected' : '') + '>'
                + (n ? n + (monthly ? 'か月' : '日') : 'なし') + '</option>';
        }).join('');
        $('tdRaw').disabled = !state.ma;

        // 移動平均は、直近 n 点の台データをまとめて計算する
        function averaged(i) {
            return RANKS.map(function(_, r) {
                if (i < state.ma - 1) return S().newStat();
                return mergeStats(buckets.slice(i - state.ma + 1, i + 1).map(function(b) { return b[r]; }));
            });
        }
        var smooth = state.ma ? buckets.map(function(_, i) { return averaged(i); }) : buckets;
        var sets = [];
        state.series.forEach(function(r) {
            function values(list) { return list.map(function(b) { return S().values(b[r])[state.metric]; }); }
            sets.push(line(RANKS[r] + (state.ma ? '（移動平均）' : ''), values(smooth), r));
            if (state.ma && state.raw) sets.push(line(RANKS[r] + '（元の値）', values(buckets), r, true));
        });
        $('tdTrendNote').textContent = (state.ma
            ? '移動平均は、選択した' + (monthly ? '月' : '日') + 'を順に並べた直近' + state.ma + '点分の台データをまとめて計算します（選んでいない期間は詰めます）。'
                + (points.length < state.ma ? '点の数が足りないため、線は表示されません。期間を広げるか、移動平均を短くしてください。' : '')
            : points.length < 2 ? '推移を見るには、2つ以上の' + (monthly ? '月' : '日') + 'にまたがって日付を選んでください。' : '');
        chart('tdTrendChart', { type: 'line', data: { labels: labels, datasets: sets },
            options: { interaction: { mode: 'index', intersect: false } } },
            '凹み順位別の' + METRICS[state.metric] + 'の推移');
        table('trend', matrixCols(monthly ? '月' : '日付'), points.map(function(p, i) {
            return matrixRow(labels[i], +p.replace(/_/g, ''), smooth[i]);
        }), { key: 'name', dir: -1 });
        if (state.ma) $('tdTrendNote').textContent += ' 下の表も移動平均の値です。';
    }

    function renderMachine() {
        // 読み込み中はまだ対象の月や機種が揃わないので、指定を消さない
        if (!loading() && data.months.indexOf(state.month) === -1) state.month = '';
        $('tdMachineMonth').innerHTML = '<option value="">選択した全期間</option>' + data.months.slice().reverse().map(function(m) {
            return '<option value="' + m + '"' + (m === state.month ? ' selected' : '') + '>' + monthLabel(m) + '</option>';
        }).join('');
        $('tdCompare').value = String(state.compare);

        var names = Object.keys(data.machines);
        var plain = names.filter(function(n) { return data.machines[n].plain[state.month]; }).map(function(n) {
            return Object.assign({ name: n }, S().values(data.machines[n].plain[state.month]));
        });
        table('machine', [{ key: 'name', label: '機種名' }].concat(STAT_COLS), plain, { key: 'avgSa', dir: -1 });

        var ranked = names.filter(function(n) { return data.machines[n].ranks[state.month]; });
        var matrix = ranked.map(function(n) { return matrixRow(n, undefined, data.machines[n].ranks[state.month]); });
        table('matrix', matrixCols('機種名'), matrix, { key: 'r0', dir: -1 });

        // -1 は全台、それ以外は凹み順位
        var source = state.compare < 0 ? plain.map(function(r) { return { name: r.name, v: r[state.metric] }; })
            : matrix.map(function(r) { return { name: r.name, v: r['r' + state.compare] }; });
        source = source.filter(function(r) { return r.v !== null; }).sort(function(a, b) { return b.v - a.v; });
        var top = source.slice(0, 15);
        $('tdMachineChartNote').textContent = source.length > top.length
            ? 'グラフは上位15機種です。全' + source.length + '機種は表で確認できます。'
            : source.length ? '' : 'この条件でグラフにできる機種がありません。';
        $('tdMachineChart').parentNode.style.height = Math.max(200, top.length * 28 + 70) + 'px';
        barChart('tdMachineChart', top.map(function(r) { return r.name; }), top.map(function(r) { return r.v; }),
            '機種別の' + METRICS[state.metric] + '（' + (state.compare < 0 ? '全台' : RANKS[state.compare]) + '）', true);

        var picks = names.slice().sort(function(a, b) { return a.localeCompare(b, 'ja'); });
        var pick = picks.indexOf(state.pick) === -1 ? ranked[0] || picks[0] || '' : state.pick;
        if (!loading()) state.pick = pick;
        $('tdPick').innerHTML = picks.map(function(n) {
            return '<option value="' + esc(n) + '"' + (n === pick ? ' selected' : '') + '>' + esc(n) + '</option>';
        }).join('');
        var m = data.machines[pick] || { ranks: {}, plain: {} };
        var b = m.ranks[state.month] || bucket();
        barChart('tdPickRankChart', RANKS, b.map(function(s) { return S().values(s)[state.metric]; }),
            pick + ' の順位ごとの' + METRICS[state.metric]);
        table('pickRank', RANK_COLS, m.ranks[state.month] ? rankRows(b) : []);
        var months = data.months.filter(function(x) { return m.plain[x]; });
        chart('tdPickMonthChart', { type: 'line', data: { labels: months.map(monthLabel), datasets: [
            line('全台', months.map(function(x) { return S().values(m.plain[x])[state.metric]; }), 0),
            line('💀1位', months.map(function(x) { return m.ranks[x] ? S().values(m.ranks[x][0])[state.metric] : null; }), 1)
        ] } }, pick + ' の月ごとの' + METRICS[state.metric]);
        table('pickMonth', [{ key: 'name', label: '月' }].concat(STAT_COLS), months.map(function(x) {
            return Object.assign({ name: monthLabel(x), order: +x.replace('_', '') }, S().values(m.plain[x]));
        }), { key: 'name', dir: -1 });
    }

    function renderTab() {
        document.querySelectorAll('.td-tabs [role="tab"]').forEach(function(tab) {
            var on = tab.dataset.tab === state.tab;
            tab.setAttribute('aria-selected', on);
            tab.tabIndex = on ? 0 : -1;
            $(tab.getAttribute('aria-controls')).hidden = !on;
        });
        if (!data || !data.keys.length) return;
        ({ rank: renderRank, trend: renderTrend, machine: renderMachine })[state.tab]();
    }

    function machineOptions() {
        var counts = {};
        // 新しい日から見て、最初に出てきた日の台数を使う
        selectedKeys().forEach(function(k) {
            var c = getMachineCountsFromData(dataCache[fileOf(k)] || []);
            Object.keys(c).forEach(function(n) { if (!counts[n]) counts[n] = c[n]; });
        });
        state.machines.forEach(function(n) { if (!counts[n]) counts[n] = 0; });
        return sortMachineOptionsByCount(Object.keys(counts).map(function(n) {
            return { value: n, label: n, count: counts[n] };
        }));
    }

    // 日付や条件が変わったとき: 画面を先に更新してから集計する
    function refresh() {
        renderCalendar();
        $('tdUndo').disabled = !undoStack.length;
        var keys = selectedKeys();
        $('tdSelection').textContent = keys.length
            ? keys.length + '日を選択中（' + dateLabel(keys[keys.length - 1]) + ' 〜 ' + dateLabel(keys[0]) + '）'
                + (state.dates === null ? '・初期値は直近30日' : '')
            : '日付が選択されていません。';
        save();

        clearTimeout(timer);
        $('tdEmpty').hidden = keys.length > 0;
        $('tdEmptyText').textContent = 'カレンダーの日付をタップするか、条件で一括指定してください。';
        if (!keys.length) {
            data = null;
            $('tdBody').hidden = true;
            $('tdStatus').textContent = '';
            $('tdStatus').classList.remove('td-busy');
            return;
        }
        $('tdStatus').textContent = '集計中…';
        $('tdStatus').classList.add('td-busy');
        timer = setTimeout(function() {
            data = compute();
            $('tdStatus').classList.remove('td-busy');
            $('tdStatus').textContent = [
                loading() ? '過去データを読み込み中です。完了すると再集計します。' : '',
                data.unranked ? data.unranked + '日は凹み順位を付けられないため、順位別の集計に含みません。' : ''
            ].join('');
            $('tdBody').hidden = false;
            renderTab();
        }, 30);
    }

    function setupMachineFilter() {
        var options = machineOptions();
        if (machineSelect) {
            machineSelect.updateOptions(options);
            machineSelect.setSelectedValues(state.machines);
            return;
        }
        machineSelect = initMultiSelectMachineFilter('tdMachineFilter', options, '全機種', function(values) {
            state.machines = values;
            refresh();
        });
        machineSelect.setSelectedValues(state.machines);
    }

    // ========== イベント ==========

    function init() {
        chips('tdWeekdays', 'weekday', WEEK.map(function(w, i) { return [i, w]; }));
        chips('tdSuffixes', 'suffix', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(function(n) { return [n, n]; }));
        chips('tdSpecials', 'special', Object.keys(SPECIALS).map(function(k) { return [k, SPECIALS[k]]; }));
        chips('tdEvents', 'event', getAllEventNames().map(function(n) { return [n, n]; }));
        chips('tdSeries', 'series', RANKS.map(function(r, i) { return [i, r]; }));
        for (var n = 1; n <= 15; n++) $('tdDentDays').add(new Option(n + '日', n));
        for (n = 2; n <= 10; n++) $('tdMinUnits').add(new Option(n + '台以上', n));
        $('tdCompare').add(new Option('全台', -1));
        RANKS.forEach(function(r, i) { $('tdCompare').add(new Option(r, i)); });

        $('tdSkip').addEventListener('click', function(e) {
            e.preventDefault();
            $('tdResults').focus();
        });
        $('tdFilterForm').addEventListener('submit', function(e) { e.preventDefault(); applyFilter(); });
        $('tdMonth').addEventListener('change', function() { calMonth = this.value; renderCalendar(); });
        $('tdPrevMonth').addEventListener('click', function() { shiftMonth(-1); });
        $('tdNextMonth').addEventListener('click', function() { shiftMonth(1); });
        $('tdDays').addEventListener('keydown', onDayKey);
        $('tdDays').addEventListener('click', function(e) {
            var btn = e.target.closest('.td-day');
            if (!btn) return;
            focusKey = btn.dataset.key;
            toggleDates([focusKey], btn.getAttribute('aria-pressed') !== 'true');
            var again = $('tdDays').querySelector('[data-key="' + focusKey + '"]');
            if (again) again.focus();
        });
        function monthKeys() { return openKeys().filter(function(k) { return k.indexOf(calMonth) === 0; }); }
        $('tdMonthAll').addEventListener('click', function() { toggleDates(monthKeys(), true, 'この月を選択しました'); });
        $('tdMonthNone').addEventListener('click', function() { toggleDates(monthKeys(), false, 'この月を解除しました'); });
        $('tdClear').addEventListener('click', function() { setDates([], '全解除しました。「元に戻す」で取り消せます。'); });
        $('tdRecent30').addEventListener('click', function() { setDates(openKeys().slice(0, 30), '直近30日を選択しました'); });
        $('tdUndo').addEventListener('click', function() {
            if (!undoStack.length) return;
            state.dates = undoStack.pop();
            refresh();
        });

        [['tdDentDays', 'days', true], ['tdMinUnits', 'minUnits', true], ['tdMetric', 'metric'],
         ['tdUnit', 'unit'], ['tdMa', 'ma'], ['tdMachineMonth', 'month'], ['tdCompare', 'compare'], ['tdPick', 'pick']
        ].forEach(function(item) {
            $(item[0]).addEventListener('change', function() {
                var key = item[1];
                state[key] = ['metric', 'unit', 'month', 'pick'].indexOf(key) === -1 ? parseInt(this.value, 10) : this.value;
                if (key === 'unit') { state.ma = 0; delete tables.trend; }
                if (item[2]) { refresh(); return; }
                renderTab();
                save();
            });
        });
        $('tdRaw').addEventListener('change', function() { state.raw = this.checked; renderTab(); save(); });
        $('tdSeries').addEventListener('change', function() {
            state.series = Array.from(this.querySelectorAll('input:checked')).map(function(c) { return +c.value; });
            renderTab();
            save();
        });

        var tablist = document.querySelector('.td-tabs');
        function selectTab(tab) { state.tab = tab.dataset.tab; renderTab(); save(); }
        tablist.addEventListener('click', function(e) {
            var tab = e.target.closest('[role="tab"]');
            if (tab) selectTab(tab);
        });
        tablist.addEventListener('keydown', function(e) {
            var tabs = Array.from(tablist.children), i = tabs.indexOf(e.target);
            var next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
            if (i < 0 || next === undefined) return;
            e.preventDefault();
            var tab = tabs[(next + tabs.length) % tabs.length];
            selectTab(tab);
            tab.focus();
        });

        $('tdResults').addEventListener('click', function(e) {
            var btn = e.target.closest('button');
            var block = btn && btn.closest('[data-block]');
            if (!block) return;
            var id = block.dataset.block, model = tables[id];
            if (btn.dataset.copy) copyText(id, btn.dataset.copy);
            else if (btn.classList.contains('td-more')) { model.limit += PAGE_SIZE; drawTable(id); }
            else if (btn.dataset.sort) {
                var key = btn.dataset.sort;
                var dir = model.sort && model.sort.key === key ? -model.sort.dir : (key === 'name' ? 1 : -1);
                model.sort = { key: key, dir: dir };
                drawTable(id);
                block.querySelector('[data-sort="' + key + '"]').focus();
            }
        });
    }

    function show(param) {
        if (param && param !== lastParam) {
            restore(param);
        } else if (lastParam === null) {
            try { restore(localStorage.getItem(STORAGE_KEY) || ''); } catch (e) {}
        }
        lastParam = serialize();

        $('tdDentDays').value = String(state.days || MachineBadge.getBadgeDays());
        $('tdMinUnits').value = String(state.minUnits);
        $('tdMetric').value = state.metric;
        $('tdUnit').value = state.unit;
        $('tdRaw').checked = state.raw;
        document.querySelectorAll('#tdSeries input').forEach(function(c) { c.checked = state.series.indexOf(+c.value) !== -1; });

        var apply = $('tdApply');
        apply.disabled = loading();
        apply.classList.toggle('td-busy', loading());

        if (!calMonth) {
            var keys = selectedKeys();
            if (keys.length) calMonth = keys[0].slice(0, 7);
        }
        setupMachineFilter();
        renderTab();          // タブの表示状態を先に合わせる
        refresh();
    }

    return { init: init, show: show };
})();
