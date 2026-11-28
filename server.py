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
            src.is_mock = kind == "mock"
            self.state[src.id] = {"id": src.id, "label": src.label, "official": src.official, "is_mock": src.is_mock,
                                  "lean": s.get("lean"),
                                  "last_ok": None, "last_try": None, "error": None, "payload": None}

    # ---- 輪詢 ----
    def run_source(self, src):
        while True:
            st = self.state[src.id]
            if getattr(src, "is_mock", False) and self.live():
                time.sleep(5)
                continue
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
        """同一類來源中，進度最高者；進度相同比資料時間。"""
        if not recs:
            return None
        return max(recs, key=lambda r: (round(progress(r), 6), r.get("data_time") or ""))

    @staticmethod
    def cross_check(recs):
        """把多家電視台合成一筆「範圍」紀錄：票數取平均、得票率給最低～最高，
        各台領先者不同就標記為拉鋸。不取任何一台的最大值，避免偏向報得最兇的那一台。"""
        n = len(recs)
        by_no = {}
        for r in recs:
            tot = sum(c["votes"] for c in r["candidates"]) or 1
            for c in r["candidates"]:
                d = by_no.setdefault(c["no"], dict(c, vs=[], ss=[]))
                d["vs"].append(c["votes"]); d["ss"].append(c["votes"] / tot)
        leaders = {max(r["candidates"], key=lambda c: c["votes"])["no"]
                   for r in recs if any(c["votes"] for c in r["candidates"])}
        cands = [{"no": d["no"], "name": d["name"], "party": d["party"], "elected": False,
                  "votes": round(sum(d["vs"]) / n), "share_min": min(d["ss"]), "share_max": max(d["ss"])}
                 for d in sorted(by_no.values(), key=lambda d: d["no"])]
        base = recs[0]
        return dict(base, source="cross", official=False, estimate=True,
                    source_label="電視台交叉比對" if n > 1 else recs[0]["source_label"] + "（單一來源）",
                    sources=[r["source_label"] for r in recs], contested=len(leaders) > 1,
                    stations_counted=round(sum(r["stations_counted"] for r in recs) / n),
                    data_time=max(r.get("data_time") or "" for r in recs), candidates=cands)

    @staticmethod
    def source_stats(by_county, states):
        """評比每家非官方來源：
        速度＝開票進度平均領先中選會幾個百分點；
        準確＝中選會開到三成以上的縣市，各候選人得票率與中選會的平均差距，以及領先者是否相同。"""
        out = []
        for st in states:
            if st["official"] or not st.get("payload"):
                continue
            leads, diffs, agree, n_acc = [], [], 0, 0
            for recs in by_county.values():
                mine = next((r for r in recs if r["source"] == st["id"]), None)
                off = [r for r in recs if r["official"]]
                if not mine or not off:
                    continue
                cec = max(off, key=progress)
                leads.append(progress(mine) - progress(cec))
                if progress(cec) >= 0.3:
                    tm = sum(c["votes"] for c in mine["candidates"]) or 1
                    tc = sum(c["votes"] for c in cec["candidates"]) or 1
                    sc = {c["no"]: c["votes"] / tc for c in cec["candidates"]}
                    d = [abs(c["votes"] / tm - sc.get(c["no"], 0)) for c in mine["candidates"]]
                    diffs.append(sum(d) / len(d))
                    lm = max(mine["candidates"], key=lambda c: c["votes"])["no"]
                    lc = max(cec["candidates"], key=lambda c: c["votes"])["no"]
                    agree += lm == lc
                    n_acc += 1
            out.append({"id": st["id"], "label": st["label"], "lean": st.get("lean"),
                        "counties": len(leads),
                        "lead_pp": round(100 * sum(leads) / len(leads), 1) if leads else None,
                        "diff_pp": round(100 * sum(diffs) / len(diffs), 2) if diffs else None,
                        "agree": f"{agree}/{n_acc}" if n_acc else None})
        return out

    def choose(self, recs, cross_fn):
        """中選會優先；中選會進度還不到電視台的九成時，改顯示電視台交叉比對的範圍。"""
        ratio = float(self.cfg.get("switch_to_official_ratio", 0.9))
        off = self.pick_best([r for r in recs if r["official"]])
        tv = [r for r in recs if not r["official"] and r.get("stations_counted")]   # 還沒開票的台不列入範圍
        if not tv:
            return off
        tv_prog = max(progress(r) for r in tv)
        if off and (progress(off) >= ratio * tv_prog or progress(off) >= 0.999):
            return off
        if tv_prog == 0:
            return off
        return cross_fn(tv)

    @staticmethod
    def cross_ref(recs):
        n = len(recs)
        tot = [(r["agree"] + r["disagree"]) or 1 for r in recs]
        return dict(recs[0], source="cross", official=False, estimate=True,
                    source_label="電視台交叉比對" if n > 1 else recs[0]["source_label"] + "（單一來源）",
                    agree=round(sum(r["agree"] for r in recs) / n), disagree=round(sum(r["disagree"] for r in recs) / n),
                    agree_share_min=min(r["agree"] / t for r, t in zip(recs, tot)),
                    agree_share_max=max(r["agree"] / t for r, t in zip(recs, tot)),
                    stations_counted=round(sum(r["stations_counted"] for r in recs) / n),
                    data_time=max(r.get("data_time") or "" for r in recs))

    def live(self):
        """到了 go_live_at（16:00 開票）就停用所有模擬來源。"""
        t = self.cfg.get("go_live_at")
        return bool(t) and datetime.now(TPE) >= datetime.fromisoformat(t)

    def snapshot(self):
        with self.lock:
            states = [dict(s) for s in self.state.values()]
        by_county, refs = {}, []
        live = self.live()
        if live:
            states = [st for st in states if not st.get("is_mock")]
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
            best = self.choose(recs, self.cross_check)
            official = self.pick_best(off)
            counties[name] = {"best": best, "official": official, "all": recs}
            for k, r in (("best", best), ("official", official)):
                if r:
                    tot[k][0] += r["stations_counted"]
                    tot[k][1] += r["stations_total"]
        ref = None
        if refs:
            ref = {"best": self.choose(refs, self.cross_ref),
                   "official": self.pick_best([r for r in refs if r["official"]]),
                   "all": refs}
        return {
            "generated_at": now_iso(),
            "mock": self.mock and not live,
            "live": live,
            "sim_clock": self.sim_clock,
            "sources": [{k: s[k] for k in ("id", "label", "official", "last_ok", "last_try", "error")}
                        for s in states],
            "national": {k: {"stations_counted": v[0], "stations_total": v[1]} for k, v in tot.items()},
            "source_stats": self.source_stats(by_county, states),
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
