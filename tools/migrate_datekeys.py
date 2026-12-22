#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""日付キーを YYYY_MM_DD から YYYY-MM-DD へ移行するスクリプト。

使い方:
    python3 tools/migrate_datekeys.py --check     # 調査だけ。旧形式が残っていれば exit 1
    python3 tools/migrate_datekeys.py --apply     # バックアップを取って書き換える
    python3 tools/migrate_datekeys.py --apply --paths data events.json

対象:
    data/*.json  ... トップレベルの "YYYY_MM_DD": [ ... ] キーを "YYYY-MM-DD" に書き換える
    events.json  ... "date" / "start_date" / "end_date" / "date_key" などの値だけ書き換える

方針:
    * json.load -> json.dump の作り直しはしない（数十MB分の差分が出るため）。
      行を走査してキー行だけを置換し、書式はそのまま残す。
    * 書き換え後は JSON として読み直して検証。1つでも不整合があればファイルは変更しない。
    * 同じ日が両形式で存在するファイルは「衝突」として中止する（人が決める）。
    * --apply 時は data/backup_datekeys_<日時>/ に元ファイルを退避する。
    * data/backup* 配下は対象にしない。
"""
import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path

LEGACY_DAY = re.compile(r"^\d{4}_\d{2}_\d{2}$")
CANON_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ODD_DAY = re.compile(r"^\d{4}\D\d{1,2}\D\d{1,2}$")
TOP_KEY_LINE = re.compile(r'^(\s*)"([^"]+)"(\s*:)')
EVENT_DATE_STR = re.compile(
    r'("(?:[A-Za-z_]*[Dd]ate(?:[_-]?[Kk]ey)?)"\s*:\s*")(\d{4})_(\d{2})_(\d{2})(")'
)


def to_canon(key):
    return key.replace("_", "-")


def inspect_data_file(path):
    """トップレベルキーの内訳を返す。JSON として壊れていれば例外。"""
    with path.open(encoding="utf-8-sig") as fh:
        obj = json.load(fh)
    if not isinstance(obj, dict):
        raise ValueError("トップレベルがオブジェクトではない")
    keys = list(obj.keys())
    legacy = [k for k in keys if LEGACY_DAY.match(k)]
    canon = [k for k in keys if CANON_DAY.match(k)]
    odd = [k for k in keys if ODD_DAY.match(k) and k not in legacy and k not in canon]
    collisions = [k for k in legacy if to_canon(k) in obj]
    return {"legacy": legacy, "canon": canon, "odd": odd, "collisions": collisions}


def rewrite_data_file(path):
    """日付キー行だけを置換する。失敗時は元ファイルを一切変更しない。"""
    info = inspect_data_file(path)
    if info["collisions"]:
        raise RuntimeError("同じ日が両形式で存在します: " + ", ".join(info["collisions"][:5]))
    if not info["legacy"]:
        return 0
    targets = set(info["legacy"])
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix="." + path.name + ".", suffix=".tmp")
    os.close(fd)
    tmp = Path(tmp_name)
    replaced = 0
    try:
        with path.open(encoding="utf-8", newline="") as src, \
                tmp.open("w", encoding="utf-8", newline="") as dst:
            first = True
            for line in src:
                if first:
                    first = False
                    if line.startswith("\ufeff"):
                        dst.write("\ufeff")   # BOM があれば残す
                        line = line[1:]
                m = TOP_KEY_LINE.match(line)
                if m and m.group(2) in targets:
                    line = '%s"%s"%s%s' % (m.group(1), to_canon(m.group(2)), m.group(3), line[m.end():])
                    replaced += 1
                dst.write(line)
        with tmp.open(encoding="utf-8-sig") as fh:
            new_obj = json.load(fh)
        left = [k for k in new_obj if LEGACY_DAY.match(k)]
        if left:
            raise RuntimeError("置換されていないキーが残っています: " + ", ".join(left[:5]))
        if replaced != len(targets):
            raise RuntimeError("置換数が一致しません: 期待 %d / 実際 %d" % (len(targets), replaced))
        os.replace(str(tmp), str(path))
        return replaced
    finally:
        if tmp.exists():
            tmp.unlink()


def inspect_events_file(path):
    """events.json 内で旧形式(YYYY_MM_DD)のままの *date* キーの値を集める。"""
    with path.open(encoding="utf-8-sig") as fh:
        obj = json.load(fh)
    found = []

    def walk(node, key=None):
        if isinstance(node, dict):
            for k, v in node.items():
                walk(v, k)
        elif isinstance(node, list):
            for v in node:
                walk(v, key)
        elif isinstance(node, str) and key and "date" in key.lower() and LEGACY_DAY.match(node):
            found.append(node)

    walk(obj)
    return sorted(set(found))


def rewrite_events_file(path):
    raw = path.read_bytes()
    bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    count = 0

    def repl(m):
        nonlocal count
        count += 1
        return "%s%s-%s-%s%s" % (m.group(1), m.group(2), m.group(3), m.group(4), m.group(5))

    new_text = EVENT_DATE_STR.sub(repl, text)
    if count == 0:
        return 0
    json.loads(new_text)  # 検証
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(("\ufeff" if bom else "") + new_text, encoding="utf-8")
    os.replace(str(tmp), str(path))
    return count


def expand_targets(paths):
    data_files, event_files = [], []
    for p in paths:
        path = Path(p)
        if path.is_dir():
            cands = sorted(path.glob("*.json"))
        elif path.is_file():
            cands = [path]
        else:
            raise SystemExit("見つかりません: %s" % p)
        for c in cands:
            if c.name == "events.json" or c.name.startswith("events."):
                event_files.append(c)
            else:
                data_files.append(c)
    return data_files, event_files


def _md5(obj):
    import hashlib
    return hashlib.md5(
        json.dumps(obj, ensure_ascii=False, sort_keys=False).encode("utf-8")
    ).hexdigest()


def verify_against_backup(backup_root):
    """バックアップと現在のファイルを比較し、日付キー以外が変わっていないことを確認する。"""
    backup_root = Path(backup_root)
    if not backup_root.is_dir():
        raise SystemExit("バックアップが見つかりません: %s" % backup_root)
    files = sorted(p for p in backup_root.rglob("*") if p.is_file())
    if not files:
        raise SystemExit("バックアップが空です: %s" % backup_root)
    ok = True
    for b in files:
        rel = b.relative_to(backup_root)
        cur = Path(rel)
        if not cur.is_file():
            print("[NG] %s: 現在のファイルがありません" % rel)
            ok = False
            continue
        if cur.name == "events.json" or cur.name.startswith("events."):
            old_text = EVENT_DATE_STR.sub(
                lambda m: "%s%s-%s-%s%s" % (m.group(1), m.group(2), m.group(3), m.group(4), m.group(5)),
                b.read_text(encoding="utf-8-sig"),
            )
            if old_text == cur.read_text(encoding="utf-8-sig"):
                print("[OK] %s: 日付以外の差分なし" % rel)
            else:
                print("[NG] %s: 想定外の差分があります" % rel)
                ok = False
            continue
        with b.open(encoding="utf-8-sig") as fh:
            old = json.load(fh)
        with cur.open(encoding="utf-8-sig") as fh:
            new = json.load(fh)
        if not isinstance(old, dict) or not isinstance(new, dict):
            print("[NG] %s: オブジェクトではない" % rel)
            ok = False
            continue
        old_map = {}
        for k, v in old.items():
            old_map[to_canon(k) if LEGACY_DAY.match(k) else k] = v
        missing = [k for k in old_map if k not in new]
        extra = [k for k in new if k not in old_map]
        changed = [k for k in old_map if k in new and _md5(old_map[k]) != _md5(new[k])]
        if missing or extra or changed:
            print("[NG] %s: 欠落 %d / 余剰 %d / 内容変化 %d" % (rel, len(missing), len(extra), len(changed)))
            for k in (missing[:3] + extra[:3] + changed[:3]):
                print("      - %s" % k)
            ok = False
        else:
            print("[OK] %s: %d 日分のキーと内容が一致" % (rel, len(new)))
    return ok


def backup_file(path, backup_root):
    if backup_root is None:
        return
    try:
        rel = path.resolve().relative_to(Path.cwd().resolve())
    except ValueError:
        rel = Path(path.name)
    dst = backup_root / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(str(path), str(dst))


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="日付キーを YYYY_MM_DD から YYYY-MM-DD へ移行する",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("--check", action="store_true", help="調査のみ（書き換えない）")
    ap.add_argument("--apply", action="store_true", help="書き換える（既定でバックアップ作成）")
    ap.add_argument("--paths", nargs="+", default=None,
                    help="対象のファイル/ディレクトリ（既定: data events.json）")
    ap.add_argument("--no-backup", action="store_true", help="バックアップを作らない")
    ap.add_argument("--verify", metavar="BACKUP_DIR", default=None,
                    help="バックアップと現在のファイルを比較する（書き換えなし）")
    args = ap.parse_args(argv)

    if args.verify:
        return 0 if verify_against_backup(args.verify) else 1

    if args.check == args.apply:
        ap.error("--check か --apply のどちらか一方を指定してください")

    paths = args.paths or [p for p in ("data", "events.json") if Path(p).exists()]
    if not paths:
        raise SystemExit("対象が見つかりません（リポジトリ直下で実行してください）")
    data_files, event_files = expand_targets(paths)

    backup_root = None
    if args.apply and not args.no_backup:
        backup_root = Path("data") / ("backup_datekeys_" + time.strftime("%Y%m%d_%H%M%S"))
        backup_root.mkdir(parents=True, exist_ok=True)

    problems = []
    n_legacy_keys = 0
    n_canon_keys = 0
    n_legacy_events = 0
    n_renamed = 0

    for f in data_files:
        try:
            info = inspect_data_file(f)
        except Exception as exc:  # noqa: BLE001
            problems.append("%s: %s" % (f, exc))
            print("[ERROR] %s: %s" % (f, exc))
            continue
        n_legacy_keys += len(info["legacy"])
        n_canon_keys += len(info["canon"])
        line = "[scan] %-30s 旧形式=%-4d 新形式=%-4d" % (f, len(info["legacy"]), len(info["canon"]))
        if info["collisions"]:
            line += "  ⚠ 衝突: " + ", ".join(info["collisions"][:3])
            problems.append("%s: 衝突 %s" % (f, info["collisions"][:3]))
        if info["odd"]:
            line += "  ⚠ 形式不明: " + ", ".join(info["odd"][:3])
        print(line)
        if args.apply and info["legacy"] and not info["collisions"]:
            backup_file(f, backup_root)
            try:
                n = rewrite_data_file(f)
            except Exception as exc:  # noqa: BLE001
                problems.append("%s: %s" % (f, exc))
                print("        → 失敗（変更なし）: %s" % exc)
                continue
            n_renamed += n
            print("        → %d キーを YYYY-MM-DD に書き換え" % n)

    for f in event_files:
        try:
            legacy = inspect_events_file(f)
        except Exception as exc:  # noqa: BLE001
            problems.append("%s: %s" % (f, exc))
            print("[ERROR] %s: %s" % (f, exc))
            continue
        n_legacy_events += len(legacy)
        tail = ("例: " + ", ".join(legacy[:2])) if legacy else ""
        print("[scan] %-30s 旧形式の日付=%-4d %s" % (f, len(legacy), tail))
        if args.apply and legacy:
            backup_file(f, backup_root)
            try:
                n = rewrite_events_file(f)
            except Exception as exc:  # noqa: BLE001
                problems.append("%s: %s" % (f, exc))
                print("        → 失敗（変更なし）: %s" % exc)
                continue
            n_renamed += n
            print("        → %d 箇所を書き換え" % n)

    print("")
    print("合計: 旧形式の日付キー %d 件 / 新形式 %d 件 / events 旧形式 %d 件%s" % (
        n_legacy_keys, n_canon_keys, n_legacy_events,
        (" / 書き換え %d 件" % n_renamed) if args.apply else ""))
    if backup_root is not None:
        print("バックアップ: %s" % backup_root)
    if problems:
        print("問題 %d 件:" % len(problems))
        for p in problems:
            print("  - " + p)

    if problems:
        return 1
    if args.check and (n_legacy_keys or n_legacy_events):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
