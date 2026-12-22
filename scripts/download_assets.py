"""Download local endgame tablebases (Syzygy 3-4-5) and opening book data."""

from __future__ import annotations

import concurrent.futures
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SYZYGY_DIR = ROOT / "data" / "syzygy"
OPENINGS_DIR = ROOT / "data" / "openings"
SYZYGY_URLS = [
    ("wdl", "https://tablebase.lichess.ovh/tables/standard/3-4-5-wdl/"),
    ("dtz", "https://tablebase.lichess.ovh/tables/standard/3-4-5-dtz/"),
]
USER_AGENT = "chess-review-local/1.0 (+local-personal-use)"

ECO_BASE = "https://raw.githubusercontent.com/lichess-org/chess-openings/master"
POLYGLOT_CANDIDATES = [
    ("baron30.bin", "https://raw.githubusercontent.com/ChrisWhittington/polyglot-books/master/baron30.bin"),
    ("komodo.bin", "https://raw.githubusercontent.com/michaeldv/donna_opening_books/master/komodo.bin"),
    ("gm2001.bin", "https://raw.githubusercontent.com/michaeldv/donna_opening_books/master/gm2001.bin"),
]


def _urlopen(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(req, timeout=timeout)


def download_eco_openings() -> None:
    OPENINGS_DIR.mkdir(parents=True, exist_ok=True)
    for ch in ["a", "b", "c", "d", "e"]:
        dest = OPENINGS_DIR / f"{ch}.tsv"
        if dest.exists() and dest.stat().st_size > 1000:
            print(f"[ECO] Already exists: {dest.name} ({dest.stat().st_size:,} B)")
            continue
        url = f"{ECO_BASE}/{ch}.tsv"
        with _urlopen(url) as resp, open(dest, "wb") as f:
            f.write(resp.read())
        print(f"[ECO] Downloaded {dest.name} ({dest.stat().st_size:,} B)")


def download_polyglot_book() -> None:
    OPENINGS_DIR.mkdir(parents=True, exist_ok=True)
    dest = OPENINGS_DIR / "master_book.bin"
    if dest.exists() and dest.stat().st_size > 100_000:
        print(f"[BOOK] Already exists: {dest.name} ({dest.stat().st_size:,} B)")
        return
    for name, url in POLYGLOT_CANDIDATES:
        try:
            print(f"[BOOK] Trying {name} from {url} ...")
            tmp = dest.with_suffix(".tmp")
            with _urlopen(url, timeout=60) as resp, open(tmp, "wb") as f:
                while chunk := resp.read(256 * 1024):
                    f.write(chunk)
            if tmp.stat().st_size > 50_000:
                tmp.replace(dest)
                print(f"[BOOK] Downloaded {name} -> {dest.name} ({dest.stat().st_size:,} B)")
                return
            tmp.unlink(missing_ok=True)
        except Exception as exc:
            print(f"[BOOK] Failed {name}: {exc}")
    print("[BOOK] Warning: could not download Polyglot book; ECO TSVs will still be used.")


def _download_one_tb(base_url: str, filename: str) -> tuple[str, int, str]:
    url = base_url + filename
    dest = SYZYGY_DIR / filename
    tmp = dest.with_suffix(dest.suffix + ".part")

    for attempt in range(1, 5):
        try:
            existing = dest.stat().st_size if dest.exists() else 0
            if existing > 0:
                head_req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(head_req, timeout=20) as resp:
                    expected = int(resp.headers.get("Content-Length", "0"))
                if expected > 0 and existing == expected:
                    return (filename, existing, "skip")

            with _urlopen(url, timeout=180) as resp:
                expected = int(resp.headers.get("Content-Length", "0"))
                written = 0
                with open(tmp, "wb") as f:
                    while chunk := resp.read(256 * 1024):
                        f.write(chunk)
                        written += len(chunk)

            if expected > 0 and written != expected:
                raise IOError(f"Size mismatch: got {written}, expected {expected}")
            tmp.replace(dest)
            return (filename, written, "ok")
        except Exception as exc:
            tmp.unlink(missing_ok=True)
            if attempt == 4:
                return (filename, 0, f"err:{exc}")
            time.sleep(1.5 * attempt)
    return (filename, 0, "err:unknown")


def download_syzygy(workers: int = 8) -> int:
    SYZYGY_DIR.mkdir(parents=True, exist_ok=True)
    items: list[tuple[str, str]] = []
    for label, base_url in SYZYGY_URLS:
        print(f"[SYZYGY] Fetching {label} listing from {base_url} ...", flush=True)
        with _urlopen(base_url, timeout=30) as resp:
            html = resp.read().decode("utf-8", errors="ignore")
        files = sorted(set(re.findall(r'href="([^"#/]+?\.(?:rtbw|rtbz))"', html)))
        print(f"[SYZYGY] Found {len(files)} {label} files.", flush=True)
        for fn in files:
            items.append((base_url, fn))

    if not items:
        print("[SYZYGY] ERROR: No .rtbw/.rtbz files found!", file=sys.stderr)
        return 1

    print(f"[SYZYGY] Downloading {len(items)} total files with {workers} workers into {SYZYGY_DIR} ...", flush=True)
    t0 = time.time()
    ok = skip = err = 0
    total_bytes = 0
    errors: list[tuple[str, str]] = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(_download_one_tb, bu, fn): fn for bu, fn in items}
        for idx, fut in enumerate(concurrent.futures.as_completed(futures), 1):
            fn, sz, status = fut.result()
            total_bytes += sz
            if status == "ok":
                ok += 1
            elif status == "skip":
                skip += 1
            else:
                err += 1
                errors.append((fn, status))
            if idx % 30 == 0 or idx == len(items) or status.startswith("err"):
                elapsed = time.time() - t0
                mb = total_bytes / (1024 * 1024)
                print(f"[SYZYGY] {idx}/{len(items)} | ok={ok} skip={skip} err={err} | {mb:.1f} MiB | {elapsed:.1f}s", flush=True)

    if errors:
        print(f"[SYZYGY] Errors ({len(errors)}):", file=sys.stderr)
        for fn, st in errors[:10]:
            print(f"  - {fn}: {st}", file=sys.stderr)
        return 1

    print(f"[SYZYGY] Complete! {len(items)} files verified ({total_bytes / (1024*1024):.1f} MiB).", flush=True)
    return 0


if __name__ == "__main__":
    download_eco_openings()
    download_polyglot_book()
    raise SystemExit(download_syzygy(workers=8))
