// ===================
// 着席メモ（SeatMemo）
//
// 「誰が座っていたか（着席者）」「設定がどれだったか（4/5/6）」を 日付×台番号 で1件メモする。
// 設定は 4・5・6 のバッジをクリックして有効/無効を切り替える（有効なものだけ保存＝サーバへ送る）。
// 日別タブ（モーダル）とヒートマップ（台ポップアップ内）で同じメモ・同じ入力UIを共有する。
// 保存: localStorage（常時・ソースオブトゥルース）＋ Cloudflare D1（任意・同期できれば上乗せ）。
//
// 入力UIは「日別タブのメモ列セルをクリック → 小さなモーダルを開く」方式。
// （旧・独立メモタブ／日付ホイールピッカーは廃止）
// メモは日別タブの「メモ」列に バッジ で表示される。
// ===================

var SeatMemo = (function() {

    var MEMO_API_URL = 'https://aim-api.slot8192analyst.workers.dev/api/memo';

    var STORAGE_KEY = 'seatMemoState';

    var SETTINGS = ['4', '5', '6'];

    // memos[dateKey][daiban] = { machine, person, setting:[..], author, updatedAt }
    var memos = {};
    var author = '';   // 旧仕様の記録者（入力UIは廃止。互換のため空文字で送る）
    var initialized = false;
    var changeListeners = [];
    var cloudPulled = false;

    var modalBuilt = false;

    // ========== ストレージ（ローカル） ==========

    function loadLocal() {
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                var parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') memos = parsed;
            }
        } catch (e) {}
    }

    function saveLocal() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(memos)); } catch (e) {}
    }

    // ========== メモ操作（ローカル） ==========

    function getForDate(dateKey) {
        return memos[dateKey] || {};
    }

    function getMemo(dateKey, daiban) {
        return (memos[dateKey] && memos[dateKey][daiban]) ? memos[dateKey][daiban] : null;
    }

    function upsertMemo(dateKey, daiban, payload) {
        if (!dateKey || !daiban) return;
        if (!memos[dateKey]) memos[dateKey] = {};
        memos[dateKey][daiban] = {
            machine:   payload.machine || '',
            person:    payload.person  || '',
            setting:   payload.setting || [],
            author:    '',
            updatedAt: Date.now()
        };
        saveLocal();
        cloudPush(dateKey, daiban, memos[dateKey][daiban]);
    }

    function deleteMemo(dateKey, daiban) {
        if (memos[dateKey] && memos[dateKey][daiban]) {
            delete memos[dateKey][daiban];
            if (Object.keys(memos[dateKey]).length === 0) delete memos[dateKey];
            saveLocal();
            cloudDelete(dateKey, daiban);
        }
    }

    // ========== バッジ生成（日別タブ・メモ列で共用） ==========

    // 設定バッジ（色分け: 6=赤 → 1=青）
    function settingBadgesHtml(settingArr) {
        if (!settingArr || settingArr.length === 0) return '';
        return settingArr.map(function(s) {
            return '<span class="memo-badge memo-setting-badge memo-set-' + escapeAttr(s) + '">' + escapeHtml(s) + '</span>';
        }).join('');
    }

    // 人物バッジ
    function personBadgeHtml(person) {
        if (!person) return '';
        return '<span class="memo-badge memo-person-badge">👤' + escapeHtml(person) + '</span>';
    }

    // メモ全体をバッジHTMLで（日別タブのメモ列で使用）
    function badgeHtml(memo) {
        if (!memo) return '';
        var html = '';
        html += personBadgeHtml(memo.person);
        if (memo.setting && memo.setting.length > 0) {
            html += '<span class="memo-setting-badges">' + settingBadgesHtml(memo.setting) + '</span>';
        }
        return html;
    }

    // テキスト要約（CSVコピー等のフォールバック用に残す）
    function summaryText(memo) {
        if (!memo) return '';
        var parts = [];
        if (memo.person)  parts.push('👤' + memo.person);
        if (memo.setting && memo.setting.length > 0) parts.push('設定' + memo.setting.join(','));
        return parts.join(' / ');
    }

    // ========== クラウド（D1 / Workers・任意） ==========

    function cloudEnabled() { return !!MEMO_API_URL; }

    function cloudPush(dateKey, daiban, memo) {
        if (!cloudEnabled()) return;
        fetch(MEMO_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                dateKey: dateKey,
                daiban: daiban,
                machine: memo.machine,
                person: memo.person,
                setting: memo.setting,
                author: memo.author
            })
        }).catch(function() {});
    }

    function cloudDelete(dateKey, daiban) {
        if (!cloudEnabled()) return;
        fetch(MEMO_API_URL + '?dateKey=' + encodeURIComponent(dateKey) + '&daiban=' + encodeURIComponent(daiban),
            { method: 'DELETE' }
        ).catch(function() {});
    }

    function cloudPull() {
        if (!cloudEnabled()) return Promise.resolve(false);
        return fetch(MEMO_API_URL)
            .then(function(r) { return r.json(); })
            .then(function(res) {
                var rows = (res && res.memos) ? res.memos : [];
                rows.forEach(function(row) {
                    var dk = row.date_key, db = row.daiban;
                    if (!dk || !db) return;
                    if (!memos[dk]) memos[dk] = {};
                    var local = memos[dk][db];
                    var remote = {
                        machine:   row.machine || '',
                        person:    row.person  || '',
                        setting:   parseSetting(row.setting),
                        author:    row.author  || '',
                        updatedAt: row.updated_at || 0
                    };
                    if (!local || (remote.updatedAt >= (local.updatedAt || 0))) {
                        memos[dk][db] = remote;
                    }
                });
                saveLocal();
                return true;
            })
            .catch(function() { return false; });
    }

    function parseSetting(s) {
        if (Array.isArray(s)) return s.map(String);
        if (typeof s === 'string' && s) return s.split(',').filter(Boolean);
        return [];
    }

    // ========== 入力フォーム（日別モーダル・ヒートマップ共用） ==========

    /**
     * 指定の要素 root にメモ入力フォーム（着席者＋設定4/5/6バッジ＋保存/削除）を描画する。
     * @param {Element} root
     * @param {string} dateKey - 日付キー（YYYY_MM_DD）。仮想日キーでも可
     * @param {string} daiban  - 台番号
     * @param {string} machine - 機種名（保存に使用）
     * @param {Object} [opts]  - { onDone: function(kind) }  kind: 'save' | 'delete'
     */
    function mountEditor(root, dateKey, daiban, machine, opts) {
        if (!root || !dateKey || !daiban) return;
        if (!initialized) { loadLocal(); initialized = true; }
        opts = opts || {};
        daiban = String(daiban);

        var existing = getMemo(dateKey, daiban);
        var selected = {};
        if (existing && existing.setting) {
            existing.setting.forEach(function(s) {
                s = String(s);
                if (SETTINGS.indexOf(s) !== -1) selected[s] = true;
            });
        }
        var machineName = machine || (existing ? existing.machine : '') || '';

        root.innerHTML =
              '<div class="memo-edit-row">'
            +   '<label class="memo-field-label">着席者</label>'
            +   '<input type="text" class="memo-edit-person" placeholder="例: 常連の○○さん（空欄可）" maxlength="40">'
            + '</div>'
            + '<div class="memo-edit-row">'
            +   '<label class="memo-field-label">設定</label>'
            +   '<div class="memo-setting-toggles">'
            +     SETTINGS.map(function(s) {
                        return '<button type="button" class="memo-badge memo-setting-badge memo-setting-toggle memo-set-' + s
                            + (selected[s] ? ' is-on' : '') + '" data-setting="' + s + '"'
                            + ' aria-pressed="' + (selected[s] ? 'true' : 'false') + '">' + s + '</button>';
                    }).join('')
            +   '</div>'
            +   '<span class="memo-toggle-hint">タップで有効/無効</span>'
            + '</div>'
            + '<div class="memo-edit-actions">'
            +   (existing ? '<button type="button" class="btn-reset memo-edit-delete">🗑️ 削除</button>' : '')
            +   '<button type="button" class="modal-btn primary memo-edit-save">💾 保存</button>'
            + '</div>';

        var personInput = root.querySelector('.memo-edit-person');
        if (personInput) personInput.value = existing ? (existing.person || '') : '';

        root.querySelectorAll('.memo-setting-toggle').forEach(function(btn) {
            btn.addEventListener('click', function() {
                var s = this.dataset.setting;
                if (selected[s]) delete selected[s]; else selected[s] = true;
                var on = !!selected[s];
                this.classList.toggle('is-on', on);
                this.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
        });

        var saveBtn = root.querySelector('.memo-edit-save');
        if (saveBtn) saveBtn.addEventListener('click', function() {
            var personVal = personInput ? personInput.value.trim() : '';
            var settingArr = Object.keys(selected).sort();

            if (!personVal && settingArr.length === 0) {
                // 何も有効でない → 保存しない（既存メモがあれば削除扱い）
                if (existing) {
                    deleteMemo(dateKey, daiban);
                    afterChange('🗑️ ' + daiban + '番のメモを削除しました');
                    if (opts.onDone) opts.onDone('delete');
                } else {
                    toast('「着席者」か「設定（4/5/6）」のどちらかを入力してください');
                }
                return;
            }

            upsertMemo(dateKey, daiban, {
                machine: machineName,
                person: personVal,
                setting: settingArr
            });
            afterChange('💾 メモを保存しました（' + daiban + '番）');
            if (opts.onDone) opts.onDone('save');
        });

        var delBtn = root.querySelector('.memo-edit-delete');
        if (delBtn) delBtn.addEventListener('click', function() {
            if (!confirm(daiban + '番のメモを削除しますか？')) return;
            deleteMemo(dateKey, daiban);
            afterChange('🗑️ ' + daiban + '番のメモを削除しました');
            if (opts.onDone) opts.onDone('delete');
        });
    }

    // ========== 入力モーダル（日別タブ用・動的生成） ==========

    function buildModal() {
        if (modalBuilt) return;
        modalBuilt = true;

        var modal = document.createElement('div');
        modal.className = 'app-modal memo-edit-modal';
        modal.id = 'memoEditModal';
        modal.innerHTML =
            '<div class="app-modal-content memo-edit-content">'
            +   '<div class="app-modal-header">'
            +     '<h3>📝 着席メモ</h3>'
            +     '<button class="close-btn" id="memoEditClose">×</button>'
            +   '</div>'
            +   '<div class="app-modal-body">'
            +     '<div class="memo-edit-target" id="memoEditTarget"></div>'
            +     '<div id="memoEditForm"></div>'
            +   '</div>'
            + '</div>';
        document.body.appendChild(modal);

        // 背景クリックで閉じる
        modal.addEventListener('click', function(e) {
            if (e.target === modal) closeEditor();
        });
        document.getElementById('memoEditClose').addEventListener('click', closeEditor);

        // Escで閉じる
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') {
                var m = document.getElementById('memoEditModal');
                if (m && m.classList.contains('open')) closeEditor();
            }
        });
    }

    /**
     * メモ入力モーダルを開く。
     * @param {string} dateKey - 日付キー（YYYY_MM_DD）。仮想日キーでも可
     * @param {string} daiban  - 台番号
     * @param {string} machine - 機種名（任意・表示と保存に使用）
     */
    function openEditor(dateKey, daiban, machine) {
        if (!dateKey || !daiban) return;
        if (!initialized) { loadLocal(); initialized = true; }
        buildModal();

        var existing = getMemo(dateKey, String(daiban));

        // 対象表示
        var targetEl = document.getElementById('memoEditTarget');
        if (targetEl) {
            var machineLabel = (existing && existing.machine) ? existing.machine : (machine || '');
            targetEl.innerHTML =
                '<span class="memo-edit-daiban">' + escapeHtml(String(daiban)) + '番</span>'
                + (machineLabel ? '<span class="memo-edit-machine">' + escapeHtml(machineLabel) + '</span>' : '')
                + '<span class="memo-edit-date">' + escapeHtml(dateKeyToLabel(dateKey)) + '</span>';
        }

        mountEditor(document.getElementById('memoEditForm'), dateKey, daiban, machine, {
            onDone: closeEditor
        });

        var modal = document.getElementById('memoEditModal');
        if (modal) modal.classList.add('open');
    }

    function closeEditor() {
        var modal = document.getElementById('memoEditModal');
        if (modal) modal.classList.remove('open');
    }

    // 保存・削除後の共通処理：トースト＋日別テーブル再描画＋購読者（ヒートマップ等）へ通知
    function afterChange(msg) {
        toast(msg);
        if (typeof filterAndRender === 'function' && document.getElementById('data-table')) {
            filterAndRender();
        }
        notifyChange();
    }

    // メモ変更の購読（ヒートマップが再描画に使う）
    function onChange(fn) {
        if (typeof fn === 'function') changeListeners.push(fn);
    }

    function notifyChange() {
        changeListeners.forEach(function(fn) { try { fn(); } catch (e) {} });
    }

    // ========== 日付ラベル ==========

    // 日付キー（YYYY_MM_DD）→ 表示ラベル
    function dateKeyToLabel(dateKey) {
        if (!dateKey) return '';
        var parts = String(dateKey).split('_');
        if (parts.length === 3) {
            var label = parts[1] + '/' + parts[2];
            // 曜日が付けられれば付ける
            var file = 'data/' + dateKey + '.csv';
            if (typeof getDayOfWeek === 'function' && typeof getDayOfWeekName === 'function') {
                try {
                    var dow = getDayOfWeekName(getDayOfWeek(file));
                    if (dow) label += '（' + dow + '）';
                } catch (e) {}
            }
            return label;
        }
        return String(dateKey).replace(/_/g, '/');
    }

    // ========== 初期化 ==========

    // ページ初期化（日別タブ初回表示時などに呼ぶ）。
    // クラウドから一度だけ取得して、取得できたら日別テーブルを再描画。
    function init() {
        if (!initialized) { loadLocal(); initialized = true; }
        if (!cloudPulled) {
            cloudPulled = true;
            cloudPull().then(function(ok) {
                if (!ok) return;
                if (typeof filterAndRender === 'function' && document.getElementById('data-table')) filterAndRender();
                notifyChange();
            });
        }
    }

    function toast(msg) {
        if (typeof showCopyToast === 'function') { showCopyToast(msg); return; }
        console.log(msg);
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

    return {
        init: init,
        openEditor: openEditor,
        mountEditor: mountEditor,
        onChange: onChange,
        getForDate: getForDate,
        getMemo: getMemo,
        summaryText: summaryText,
        badgeHtml: badgeHtml,
        settingBadgesHtml: settingBadgesHtml,
        personBadgeHtml: personBadgeHtml
    };
})();
