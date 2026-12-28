// ===================
// メイン初期化・タブ切り替え
// ===================

function setupFilterPanelToggle(toggleId, contentId) {
    const toggle = document.getElementById(toggleId);
    const content = document.getElementById(contentId);
    
    if (!toggle || !content) return;
    
    toggle.addEventListener('click', () => {
        const icon = toggle.querySelector('.toggle-icon');
        const isOpen = content.classList.contains('open');

        if (isOpen) {
            content.classList.remove('open');
            toggle.classList.remove('open');
            if (icon) icon.textContent = '▼';
        } else {
            content.classList.add('open');
            toggle.classList.add('open');
            if (icon) icon.textContent = '▲';
        }
    });
}

var tagmatchTabInitialized = false;

function setupTabEventListeners() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
            
            var tabName = btn.dataset.tab;  // ← ここで定義
            document.getElementById(tabName).classList.add('active');

            if (tabName === 'calendar') {
                renderCalendar();
            } else if (tabName === 'analysis') {
                loadTrendData();
            } else if (tabName === 'tagmatch') {
                if (!tagmatchTabInitialized) {
                    setupTagMatchEventListeners();
                    tagmatchTabInitialized = true;
                }
            } else if (tabName === 'island') {
                // 島図タブの初期化
                if (typeof IslandMap !== 'undefined' && typeof IslandMap.init === 'function') {
                    IslandMap.init();
                }
            } else if (tabName === 'memo') {
                // メモタブの初期化
                if (typeof SeatMemo !== 'undefined') {
                    SeatMemo.setupEvents(); // 内部で初回のみ登録
                    SeatMemo.init();
                }
            }
        });
    });
}

// 読み込み失敗時：常設のエラー欄（index.html）を出し、再読み込みできるようにする
function showLoadError() {
    hideLoadingScreen();
    const box = document.getElementById('load-error');
    if (!box) return;
    box.hidden = false;
    document.getElementById('load-error-reload').focus();
}

async function start() {
    document.getElementById('load-error-reload')
        .addEventListener('click', () => location.reload());
    try {
        await init();
    } catch (error) {
        console.error('初期化に失敗しました:', error);
        showLoadError();
    }
}

async function init() {
    console.log('アプリケーション初期化開始...');

    // DailyState を最初に初期化（localStorage / URL から状態復元）
    if (typeof DailyState !== 'undefined') {
        DailyState.init();
    }
    
    const success = await loadInitialData();
    
    if (!success || CSV_FILES.length === 0) {
        showLoadError();
        return;
    }

    const sortedFiles = sortFilesByDate(CSV_FILES, true);
    const latestParsed = parseDateFromFilename(sortedFiles[0]);
    if (latestParsed) {
        calendarYear = latestParsed.year;
        calendarMonth = latestParsed.month;
    } else {
        const now = new Date();
        calendarYear = now.getFullYear();
        calendarMonth = now.getMonth() + 1;
    }

    // 前回の選択日・URL指定の日が最新月より前なら、表示前にその月も読み込む
    // （未読込のままだと最新日に置き換わってしまうため）
    if (typeof DailyState !== 'undefined') {
        const saved = /^data\/(\d{4}_\d{2})_\d{2}\.csv$/.exec(DailyState.get().dateFile || '');
        if (saved) {
            await loadMonthlyJSON('data/' + saved[1] + '.json');
            CSV_FILES = sortFilesByDate(CSV_FILES, true);
            syncToStore();
            currentDateIndex = Math.max(0, getDisplayFiles().indexOf(DailyState.get().dateFile));
        }
    }

    // DailyState にデフォルト日付を設定（URL 指定がなければ最新日）
    if (typeof DailyState !== 'undefined') {
        DailyState.applyDefaultDate();
    }

    await loadEventData();

    populateDateSelectors();
    populateMachineFilters();

    updateLoadingProgress(100, 100, '表示準備中...');

    Router.start();
    
    // FloatingNav 初期化（スクロール連動ハンバーガー + ハーフモーダル）
    if (typeof FloatingNav !== 'undefined') {
        FloatingNav.init();
    }

    hideLoadingScreen();
    console.log('初期表示完了');
    
    setTimeout(() => {
        loadRemainingDataInBackground();
    }, 500);
}

document.addEventListener('DOMContentLoaded', start);

function populateMachineFilters() {
}
