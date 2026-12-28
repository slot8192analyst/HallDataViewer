# CODEMAP — 軽量コード地図（自動生成・手編集禁止）

生成: 2026-12-28 14:26 JST / `python3 tools/gen_codemap.py`

## 使い方（AIも人間もまずここを読む）

このファイルは**サマリだけ**（約2,500トークン）。詳細索引は Markdown に書かず
`.codemap/index.tsv` に置いてある。**読まずに grep する**のが正しい使い方。

```bash
tools/find.sh renderDailyTable   # 関数/CSS/idの定義位置を1行で返す
tools/find.sh 'バッジ'            # セクション見出しの部分一致もOK
tools/peek.sh dates 2026_08      # データの中身をトークン0で確認
```

引いた行番号を使って **範囲読み** する:
`Read('js/daily.js', offset=1420, limit=80)`

---

## 1. 読み込みコスト表（丸ごと読むと何トークン消えるか）

| ファイル | 行 | tok | 判定 |
|---|--:|--:|:--:|
| `js/aim.js` | 2455 | ~37,691 | ⛔全読み禁止 |
| `js/daily.js` | 2380 | ~32,011 | ⛔全読み禁止 |
| `js/utils.js` | 2122 | ~23,305 | ⛔全読み禁止 |
| `js/analysis.js` | 1232 | ~20,870 | ⛔全読み禁止 |
| `js/island.js` | 1330 | ~18,179 | ⚠️部分のみ |
| `ARCHITECTURE.md` | 467 | ~15,687 | ⚠️部分のみ |
| `js/promotion.js` | 997 | ~14,546 | ⚠️部分のみ |
| `js/tendency.js` | 804 | ~13,937 | ⚠️部分のみ |
| `css/components.css` | 1693 | ~13,080 | ⚠️部分のみ |
| `js/calendar.js` | 973 | ~12,118 | ⚠️部分のみ |
| `js/machinebadge.js` | 723 | ~11,442 | ⚠️部分のみ |
| `events.json` | 1170 | ~11,380 | ⚠️部分のみ |
| `css/style.css` | 1370 | ~10,898 | ⚠️部分のみ |
| `js/hstag.js` | 849 | ~10,729 | ⚠️部分のみ |
| `css/daily.css` | 1220 | ~10,021 | ⚠️部分のみ |
| `css/aim.css` | 798 | ~8,622 | ⚠️部分のみ |
| `css/analysis.css` | 960 | ~8,251 | ⚠️部分のみ |
| `js/daily-views.js` | 503 | ~7,516 | ✅ |
| `css/calendar.css` | 1027 | ~6,884 | ✅ |
| `js/data.js` | 564 | ~6,466 | ✅ |
| `js/memo.js` | 428 | ~5,708 | ✅ |
| `DESIGN.md` | 334 | ~4,860 | ✅ |
| `css/island.css` | 686 | ~4,685 | ✅ |
| `CODEMAP.md` | 227 | ~4,655 | ✅ |
| `js/daily-state.js` | 355 | ~4,366 | ✅ |
| `js/router.js` | 344 | ~4,286 | ✅ |
| `css/promotion.css` | 397 | ~3,657 | ✅ |
| `index.html` | 208 | ~3,564 | ✅ |
| `css/machinebadge.css` | 422 | ~3,491 | ✅ |
| `js/board.js` | 229 | ~3,420 | ✅ |
| `partials/daily.html` | 220 | ~3,178 | ✅ |
| `partials/analysis.html` | 194 | ~2,892 | ✅ |
| `partials/aim.html` | 118 | ~2,681 | ✅ |
| `css/memo.css` | 205 | ~2,485 | ✅ |
| `partials/tendency.html` | 128 | ~2,485 | ✅ |
| `js/floating-nav.js` | 214 | ~2,467 | ✅ |
| `css/tendency.css` | 88 | ~2,395 | ✅ |
| `js/chart.js` | 190 | ~2,358 | ✅ |
| `css/theme.css` | 132 | ~1,624 | ✅ |
| `js/app.js` | 133 | ~1,520 | ✅ |
| `js/bottomsheet.js` | 97 | ~1,179 | ✅ |
| `partials/island.html` | 64 | ~923 | ✅ |
| `partials/calendar.html` | 50 | ~808 | ✅ |
| `partials/promotion/promotion.html` | 34 | ~688 | ✅ |
| `css/daily-views.css` | 101 | ~659 | ✅ |
| `js/config.js` | 43 | ~425 | ✅ |
| `files.json` | 28 | ~207 | ✅ |
| `partials/promotion/zombie.html` | 3 | ~61 | ✅ |
| `partials/promotion/yokai.html` | 3 | ~60 | ✅ |
| `partials/promotion/tenun.html` | 3 | ~59 | ✅ |
| `partials/promotion/ougi.html` | 3 | ~59 | ✅ |
| `partials/promotion/tokutei.html` | 2 | ~28 | ✅ |

**⛔ `data/*.json`（27ファイル） = 40.6MB / 概算 14,182,747 トークン**

→ この中身を開くと1回で月間クレジットが消える。**絶対に Read しない。**
　 集計は `jq` / `tools/peek.sh` を使う（トークン0）。スキーマは §3 にある。

---

## 2. js/ の構成（関数の位置は `tools/find.sh` で引く）

**`js/aim.js`** 2455行/~37,691tok ⛔ 関数149個
　L1 狙い台ページ（AimSheet） / L117 状態 / L207 ストレージ（ローカル） / L238 クラウド（D1 / Workers） / L445 基準日の解決 / データロード / L513 作成: データ構築 / L585 区分振り分け（共通） / L645 作成: 描画 / L725 設定パネル（凹み設定 + 機種ごとの凹み日数） / L961 ドラッグ統合 / L1146 カードのタップメニュー / L1214 ドロップ確定 / L1272 チップ除外トグル / L1299 画像出力（3ゾーンのみ。未配置は含めない） …他8件

**`js/analysis.js`** 1232行/~20,870tok ⛔ 関数77個 — 公開 `window.trendDisplayData`
　L1 データトレンドタブ（パフォーマンス最適化版） / L25 パフォーマンス: キャッシュ管理 / L51 データ列の設定 / L149 位置フィルター / L175 日付イベント情報 / L203 日付フィルター関連 / L295 フィルターパネル / L385 日付選択モーダル / L427 機種フィルター / L443 列表示・グラフ設定 / L481 メインデータ読み込み（3段階キャッシュ） / L588 Stage 1: 生データ収集 / L646 Stage 2: 集計 / L752 フィルター・ソート …他10件

**`js/app.js`** 133行/~1,520tok 関数4個
　L1 メイン初期化・タブ切り替え

**`js/board.js`** 229行/~3,420tok 関数16個 — 公開 `window.Board`
　L1 取材掲示板モジュール（board.js）

**`js/bottomsheet.js`** 97行/~1,179tok 関数9個
　L1 ボトムシート（ハーフモーダル）共通モジュール

**`js/calendar.js`** 973行/~12,118tok ⚠️ 関数29個
　L1 カレンダータブ / L7 カレンダーから日別データへ遷移 / L364 週間おすすめ機種の処理 / L435 カレンダー描画 / L597 スマホ用リスト表示 / L783 月間累積差枚推移グラフ

**`js/chart.js`** 190行/~2,358tok 関数10個
　L1 グラフ描画モジュール

**`js/config.js`** 43行/~425tok 関数0個
　L1 サイト設定 / L24 設定を適用

**`js/daily-state.js`** 355行/~4,366tok 関数19個
　L1 日別タブ 状態管理モジュール

**`js/daily-views.js`** 503行/~7,516tok 関数30個
　L1 日別タブの切り替え表示（機種別 / 凹み順位別） / L31 集計の共通部品 / L62 機種別 / L92 凹み順位 / L270 表の描画 / L428 表示の切り替え

**`js/daily.js`** 2380行/~32,011tok ⛔ 関数85個
　L1 日別データタブ / L19 数値フィルター（グループAND/OR方式） / L348 プレビュー更新 / L436 日別タブ状態管理 / L450 機械割計算 / L482 汎用モーダル開閉 / L496 機種フィルター / L540 列選択 / L618 機種内バッジ設定（モーダル内） / L795 表示列（統合グループ対応） / L909 日付ナビゲーション / L994 タグカウント表示 / L1011 テーブル スケルトン / スピナー / L1047 メインフィルター＆描画 …他7件

**`js/data.js`** 564行/~6,466tok 関数31個
　L1 データ読み込み・管理 / L36 仮想翌日（稼働中メモ用） / L143 ローディング制御 / L200 データ読み込み

**`js/floating-nav.js`** 214行/~2,467tok 関数12個 — 公開 `window.FloatingNav`
　L1 floating-nav.js

**`js/hstag.js`** 849行/~10,729tok ⚠️ 関数41個
　L1 汎用タグ判定エンジン（複数タグ定義対応） / L7 定数 / L68 状態 / L78 ストレージ / L134 タグ定義CRUD / L180 グループ・条件操作 / L247 プリセット / L271 判定ロジック / L381 UI描画 / L548 UIイベント / L695 UI登録 / L708 初期化 / L714 公開API / L801 後方互換性のためのラッパー関数

**`js/island.js`** 1330行/~18,179tok ⚠️ 関数64個
　L1 島図タブ / L59 表示対象ファイル（日別タブと同じく、メモ用の仮想最新日を先頭に含む） / L148 初期化 / L204 データ取得 / L241 凹みバッジ（🐙タコだし / 💀死に台） / L304 狙いモード（狙い目シート） / L529 日付選択カレンダー（ボトムシート） / L660 機種名の省略 / L672 描画 / L850 インジケーター判定（🐙タコだし / 💀死に台） / L994 差枚モード用カラー計算 / L1031 台詳細モーダル / L1173 イベントリスナー / L1315 公開API

**`js/machinebadge.js`** 723行/~11,442tok ⚠️ 関数31個
　L1 機種内バッジシステム / L21 設定 / L49 ストレージ / L93 日付・除外判定ヘルパ / L144 累積計算 / L241 コアランク計算 / L280 日別タブ用: 累積でバッジ付与 / L379 トレンドタブ用: aggregated結果に対してバッジ付与 / L413 HTML描画 / L457 設定UI / L673 ゲッター / L692 初期化 / L696 公開API

**`js/memo.js`** 428行/~5,708tok 関数27個
　L1 着席メモ（SeatMemo） / L31 ストレージ（ローカル） / L47 メモ操作（ローカル） / L80 バッジ生成（日別タブ・メモ列で共用） / L116 クラウド（D1 / Workers・任意） / L177 入力フォーム（日別モーダル・ヒートマップ共用） / L272 入力モーダル（日別タブ用・動的生成） / L363 日付ラベル / L384 初期化 / L405 ヘルパ

**`js/promotion.js`** 997行/~14,546tok ⚠️ 関数44個 — 公開 `window.Promotion`
　L1 取材ページ共通モジュール（promotion.js） / L57 events 取得（ストア優先 → 無ければ自前 fetch してキャッシュ） / L96 日付・キャッシュ・データ抽出 / L149 集計ヘルパー / L182 その日の全台ランキング集計 / L253 描画エントリ（events を取得してから描く） / L275 開催日一覧（カード ＋ 対象機種マトリクス） / L365 対象機種マトリクス（縦:機種 × 横:開催日） / L449 全体マトリクス（4取材を1枚に統合） / L620 詳細ページ（テーブル＋サマリーバー） / L647 その日の全台ランキング描画 / L776 特定日ページ（tokutei） / L980 ユーティリティ

**`js/router.js`** 344行/~4,286tok 関数24個 — 公開 `window.Router`
　L1 ハッシュルーター（完全版 / パラメータ対応 #page/param） / L107 取材（promotion）

**`js/tendency.js`** 804行/~13,937tok ⚠️ 関数57個
　L1 傾向分析ページ / L59 状態の保存（URL と localStorage） / L119 日付の指定 / L252 集計 / L311 表・コピー / L458 グラフ / L507 各タブの描画 / L682 イベント

**`js/utils.js`** 2122行/~23,305tok ⛔ 関数109個 — 公開 `window.HallData`
　L1 名前空間とグローバル状態管理 / L73 統一ソート関数 / L319 後方互換性のためのエイリアス / L372 ユーティリティ関数 / L443 テーブル描画 / L492 検索可能セレクトボックス / L733 共通コピー・ダウンロード機能 / L921 複数選択可能な機種フィルター / L972 機種リスト描画 / L1162 イベントリスナー / L1288 機種ごとの台数を取得 / L1329 イベント関連（共通） / L1559 イベントバッジ描画（統一版） / L1674 日付セレクター用イベント表示（共通） …他3件

---

## 3. css/ 一覧（セレクタ位置は `tools/find.sh .クラス名`）

- `css/aim.css` 798行/~8,622tok （セレクタ210個）
- `css/analysis.css` 960行/~8,251tok （セレクタ178個）
- `css/calendar.css` 1027行/~6,884tok （セレクタ178個）
- `css/components.css` 1693行/~13,080tok （セレクタ235個）
- `css/daily-views.css` 101行/~659tok （セレクタ19個）
- `css/daily.css` 1220行/~10,021tok （セレクタ188個）
- `css/island.css` 686行/~4,685tok （セレクタ103個）
- `css/machinebadge.css` 422行/~3,491tok （セレクタ63個）
- `css/memo.css` 205行/~2,485tok （セレクタ66個）
- `css/promotion.css` 397行/~3,657tok （セレクタ95個）
- `css/style.css` 1370行/~10,898tok （セレクタ136個）
- `css/tendency.css` 88行/~2,395tok （セレクタ91個）
- `css/theme.css` 132行/~1,624tok （セレクタ0個）

---

## 4. partials/ 一覧（id の位置は `tools/find.sh '#myId'`）

- `index.html` 208行/~3,564tok （id 22個）
- `partials/aim.html` 118行/~2,681tok （id 30個）
- `partials/analysis.html` 194行/~2,892tok （id 41個）
- `partials/calendar.html` 50行/~808tok （id 8個）
- `partials/daily.html` 220行/~3,178tok （id 63個）
- `partials/island.html` 64行/~923tok （id 17個）
- `partials/tendency.html` 128行/~2,485tok （id 50個）
- `partials/promotion/ougi.html` 3行/~59tok （id 0個）
- `partials/promotion/promotion.html` 34行/~688tok （id 0個）
- `partials/promotion/tenun.html` 3行/~59tok （id 0個）
- `partials/promotion/tokutei.html` 2行/~28tok （id 0個）
- `partials/promotion/yokai.html` 3行/~60tok （id 0個）
- `partials/promotion/zombie.html` 3行/~61tok （id 0個）

---

## 5. データスキーマ（これを読めば data/*.json を開く必要はない）

取得元 `data/2026_12.json` の実レコード:

```
data/YYYY_MM.json = {
  "YYYY_MM_DD": [        // 日付キー → その日の全台レコード配列
    { "機種名", "台番号", "G数", "差枚", "BB", "RB", "ART", "合成確率", "BB確率", "RB確率", "ART確率" },
    ...
  ], ...
}
```

**全フィールドが文字列**。数値も `"9668"`、確率は `"1/123.9"` 形式。

### データ確認コマンド（トークン0）

```bash
tools/peek.sh dates 2026_08          # 日付キー一覧
tools/peek.sh sample 2026_08         # 1レコードのサンプル
tools/peek.sh machines 2026_08       # 機種名一覧
tools/peek.sh count 2026_08_16       # その日の台数
tools/peek.sh fields 2026_08         # フィールド名一覧
```

---

## 6. 改修フロー（この順序が最安）

| 手順 | コマンド | 概算tok |
|---|---|--:|
| 1. 地図を読む | `Read CODEMAP.md` | ~2,500 |
| 2. 位置を引く | `tools/find.sh 関数名` | ~50 |
| 3. 周辺だけ読む | `Read(f, offset=L-10, limit=80)` | ~1,000 |
| 4. 部分置換 | `Edit`（全体 `Write` 禁止） | ~500 |
| 5. 地図更新 | `python3 tools/gen_codemap.py` | 0 |
| 6. コミット | `git commit` | 0 |
| **合計** | | **~4,000** |

### 禁止事項（これが7,000クレジットの原因）

- `Read('js/utils.js')` など**全文読み** → 1回3万tok
- `Write` でファイル全体を上書き → 入力+出力で二重課金
- `data/*.json` を開く → 数十万tok
- `ARCHITECTURE.md` 全文読み → 1.6万tok。必要な章だけ `sed -n '80,140p'`
- `grep -r` を絞らずに実行 → ヒット行が全部コンテキストに乗る
- 1セッションで無関係な複数機能を触る → 文脈が累積して毎ターン再課金

