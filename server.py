#!/usr/bin/env python3
"""台灣最即時開票系統：多來源輪詢 + 每縣市取進度最新 + 看板伺服器。

用法：
    python3 server.py              # 依 config.json 啟動，開 http://localhost:8000
    python3 server.py --reset      # 假資料從 16:00 重新開始

只用 Python 標準函式庫，不需安裝任何套件。
"""
import argparse
import json
import os
import sys
import threading
import time
import urllib.request
from datetime import datetime, timezone, timedelta
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

from sources.mock import World, MockSource          # noqa: E402
from sources.cec import CecSource, JsonUrlSource    # noqa: E402

TPE = timezone(timedelta(hours=8))
PUBLIC = os.path.join(ROOT, "public")


def now_iso():
    return datetime.now(TPE).strftime("%Y-%m-%dT%H:%M:%S+08:00")


def norm_county(name):
    return (name or "").replace("台", "臺").strip()


def progress(rec):
    t = rec.get("stations_total") or 0
    return (rec.get("stations_counted") or 0) / t if t else 0.0


class Hub:
    """保存每個來源最近一次成功的結果，並合成看板要的快照。"""

    def __init__(self, cfg):
        self.cfg = cfg
        self.lock = threading.Lock()
        self.state = {}      # source_id -> dict(meta, last_ok, error, payload)
        self.sources = []
        self.sim_clock = None
        world = None
        if any(s.get("type") == "mock" and s.get("enabled") for s in cfg["sources"]):
            counties = json.load(open(os.path.join(ROOT, "data", "counties.json"), encoding="utf-8"))["counties"]
            world = World(counties, cfg.get("mock_duration_seconds", 480))
        self.mock = world is not None
        for s in cfg["sources"]:
            if not s.get("enabled"):
                continue
            kind = s.get("type")
            src = {"mock": MockSource, "cec": CecSource, "json": JsonUrlSource}[kind](s, world)
            src.poll = float(s.get("poll_seconds", cfg.get("poll_seconds", 30)))
            self.sources.append(src)
            self.state[src.id] = {"id": src.id, "label": src.label, "official": src.official,
                                  "last_ok": None, "last_try": None, "error": None, "payload": None}

    # ---- 輪詢 ----
    def run_source(self, src):
        while True:
            st = self.state[src.id]
            try:
                payload = src.fetch()
                with self.lock:
                    st.update(payload=payload, last_ok=now_iso(), error=None)
                    if payload.get("sim_clock"):
                        self.sim_clock = payload["sim_clock"]
            except Exception as e:   # 單一來源壞掉不影響其他來源
                with self.lock:
                    st["error"] = f"{type(e).__name__}: {e}"
            st["last_try"] = now_iso()
            time.sleep(src.poll)

    def start(self):
        for src in self.sources:
            threading.Thread(target=self.run_source, args=(src,), daemon=True).start()

    # ---- 聚合 ----
    @staticmethod
    def pick_best(recs):
        """進度最高者優先；進度相同時官方優先；再比資料時間。"""
        if not recs:
            return None
        return max(recs, key=lambda r: (round(progress(r), 6), r["official"], r.get("data_time") or ""))

    def snapshot(self):
        with self.lock:
            states = [dict(s) for s in self.state.values()]
        by_county, refs = {}, []
        for st in states:
            p = st["payload"]
            if not p:
                continue
            for rec in p.get("counties", []):
                r = dict(rec, county=norm_county(rec["county"]), source=st["id"],
                         source_label=st["label"], official=st["official"])
                if not st["official"]:   # 當選只認官方
                    r["candidates"] = [dict(c, elected=False) for c in r["candidates"]]
                by_county.setdefault(r["county"], []).append(r)
            if p.get("referendum"):
                refs.append(dict(p["referendum"], source=st["id"], source_label=st["label"],
                                 official=st["official"]))

        counties = {}
        tot = {"best": [0, 0], "official": [0, 0]}
        for name, recs in by_county.items():
            off = [r for r in recs if r["official"]]
            best = self.pick_best(recs)
            official = self.pick_best(off)
            counties[name] = {"best": best, "official": official, "all": recs}
            for k, r in (("best", best), ("official", official)):
                if r:
                    tot[k][0] += r["stations_counted"]
                    tot[k][1] += r["stations_total"]
        ref = None
        if refs:
            ref = {"best": self.pick_best(refs),
                   "official": self.pick_best([r for r in refs if r["official"]]),
                   "all": refs}
        return {
            "generated_at": now_iso(),
            "mock": self.mock,
            "sim_clock": self.sim_clock,
            "sources": [{k: s[k] for k in ("id", "label", "official", "last_ok", "last_try", "error")}
                        for s in states],
            "national": {k: {"stations_counted": v[0], "stations_total": v[1]} for k, v in tot.items()},
            "counties": counties,
            "referendum": ref,
        }


class Publisher:
    """把快照推到 Firebase Realtime Database，雲端網頁用即時推播接收。

    secrets.json（不會進 git）：
      {"firebase_db_url": "https://xxx.firebasedatabase.app", "firebase_secret": "資料庫密鑰"}
    """

    def __init__(self, hub, cfg):
        self.hub = hub
        pc = cfg.get("publish", {})
        self.every = float(pc.get("every_seconds", 5))
        self.path = pc.get("path", "vote2026/latest").strip("/")
        sec_file = os.path.join(ROOT, "secrets.json")
        sec = json.load(open(sec_file, encoding="utf-8")) if os.path.exists(sec_file) else {}
        self.url = (os.environ.get("FIREBASE_DB_URL") or sec.get("firebase_db_url") or "").rstrip("/")
        self.secret = os.environ.get("FIREBASE_SECRET") or sec.get("firebase_secret") or ""
        self.enabled = bool(pc.get("enabled", True) and self.url and self.secret)
        self.status = {"enabled": self.enabled, "last_ok": None, "error": None}
        self._last_body = None
        self._last_push = 0

    def push_once(self):
        snap = self.hub.snapshot()
        key = json.dumps({k: v for k, v in snap.items() if k != "generated_at"}, ensure_ascii=False, sort_keys=True)
        if key == self._last_body and time.time() - self._last_push < 30:
            return False   # 沒變就不推，但每 30 秒至少推一次當心跳
        body = json.dumps(snap, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(f"{self.url}/{self.path}.json?auth={self.secret}", data=body, method="PUT",
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=15) as r:
            r.read()
        self._last_body, self._last_push = key, time.time()
        return True

    def run(self):
        while True:
            try:
                if self.push_once():
                    self.status.update(last_ok=now_iso(), error=None)
            except Exception as e:
                msg = str(e).replace(self.secret, "***") if self.secret else str(e)
                self.status["error"] = f"{type(e).__name__}: {msg}"
                print("上傳 Firebase 失敗：", self.status["error"], flush=True)
            time.sleep(self.every)

    def start(self):
        if self.enabled:
            threading.Thread(target=self.run, daemon=True).start()


def make_handler(hub):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=PUBLIC, **kw)

        def do_GET(self):
            if self.path.split("?")[0] == "/data/latest.json":
                body = json.dumps(hub.snapshot(), ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()

        def log_message(self, fmt, *args):
            pass   # 安靜一點

    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=os.path.join(ROOT, "config.json"))
    ap.add_argument("--port", type=int)
    ap.add_argument("--dump", action="store_true", help="跑幾秒後印出快照（測試用）")
    args = ap.parse_args()
    cfg = json.load(open(args.config, encoding="utf-8"))
    hub = Hub(cfg)
    hub.start()
    if args.dump:
        time.sleep(2)
        print(json.dumps(hub.snapshot(), ensure_ascii=False, indent=1)[:3000])
        return
    pub = Publisher(hub, cfg)
    pub.start()
    if pub.enabled:
        print(f"上傳 Firebase：{pub.url}/{pub.path}（每 {pub.every:g} 秒，有變動才送）")
    else:
        print("未上傳雲端：請在 secrets.json 填入 firebase_secret（Firebase 專案設定 → 服務帳戶 → 資料庫密鑰）")
    port = args.port or cfg.get("port", 8000)
    srv = None
    for p in range(port, port + 10):          # 8000 被佔用就往後找
        try:
            srv = ThreadingHTTPServer(("0.0.0.0", p), make_handler(hub))
            port = p
            break
        except OSError:
            continue
    print("啟用來源：" + "、".join(s.label for s in hub.sources))
    if srv is None:
        print("本機預覽的連接埠都被佔用，只上傳雲端（Ctrl+C 結束）")
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            return
    print(f"本機預覽：http://localhost:{port}   （Ctrl+C 結束）")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
