"""假資料來源：模擬 16:00 開票到 23:30 開完。

三種 variant 模擬真實情況：
  cec  中選會：前期稍慢、每 10 分鐘（模擬時間）更新一次，數字準確，開完才標當選
  tv   電視台：前期快、會灌票（票數膨脹），不涵蓋離島
  web  網路媒體：只做六都，延遲介於兩者之間

所有 variant 共用同一份「真實結果」，所以最後都會收斂到同一組數字。
"""
import math
import random
import time
from datetime import datetime, timedelta

PARTIES = ["中國國民黨", "民主進步黨", "台灣民眾黨", "無黨籍"]
SIM_HOURS = 7.5  # 16:00 -> 23:30
OUTLYING = {"澎湖縣", "金門縣", "連江縣"}
MUNICIPALITIES = {"臺北市", "新北市", "桃園市", "臺中市", "臺南市", "高雄市"}
REFERENDUM_ELECTORS = 19576028


class World:
    """一場假選舉的「真實結果」與開票速度，所有假來源共用。"""

    def __init__(self, counties, duration_seconds, seed=1128):
        self.start_real = time.time()
        self.duration = float(duration_seconds)
        rnd = random.Random(seed)
        self.counties = {}
        for c in counties:
            name = c["name"]
            electors = c["electors"]
            stations = max(5, round(electors / 1070))
            n_cand = rnd.choice([2, 2, 3, 3, 4]) if name != "連江縣" else 2
            parties = rnd.sample(PARTIES[:3], min(n_cand, 3))
            while len(parties) < n_cand:
                parties.append("無黨籍")
            raw = [rnd.uniform(0.6, 1.0) for _ in range(n_cand)]
            raw[0] *= rnd.uniform(1.0, 1.6)
            s = sum(raw)
            shares = [x / s for x in raw]
            turnout = rnd.uniform(0.55, 0.68)
            self.counties[name] = {
                "name": name,
                "electors": electors,
                "stations": stations,
                "valid": round(electors * turnout * 0.985),
                "candidates": [
                    {"no": i + 1, "name": "候選人" + "甲乙丙丁"[i], "party": parties[i]}
                    for i in range(n_cand)
                ],
                "shares": shares,
                "amp": [rnd.uniform(0.03, 0.10) for _ in range(n_cand)],
                "phase": [rnd.uniform(0, 6.28) for _ in range(n_cand)],
                "delay": rnd.uniform(0.0, 0.25),
                # 小縣市開得快
                "speed": min(1.6, 0.95 + 180000 / electors * 0.12) * rnd.uniform(0.9, 1.1),
            }
        agree = rnd.uniform(0.42, 0.58)
        self.referendum = {
            "electors": REFERENDUM_ELECTORS,
            "stations": sum(c["stations"] for c in self.counties.values()),
            "valid": round(REFERENDUM_ELECTORS * 0.50),
            "agree_share": agree,
        }

    # ---- 時間 ----
    def sim_hours(self, now=None):
        now = time.time() if now is None else now
        return min(SIM_HOURS, max(0.0, (now - self.start_real) / self.duration * SIM_HOURS))

    @staticmethod
    def clock(h):
        base = datetime.now().replace(hour=16, minute=0, second=0, microsecond=0)
        return (base + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%S+08:00")

    # ---- 進度與票數 ----
    @staticmethod
    def progress(c, h):
        x = h - c["delay"]
        if x <= 0:
            return 0.0
        p = 1 - math.exp(-((0.32 * c["speed"] * x) ** 2.2))  # 接近歷屆：19:30 約七成、21:30 約九成九
        return 1.0 if p > 0.995 else p

    @staticmethod
    def shares_at(c, p):
        out = []
        for i, s in enumerate(c["shares"]):
            wobble = c["amp"][i] * (1 - p) ** 1.5 * math.sin(c["phase"][i] + 7 * p)
            out.append(max(0.01, s + wobble))
        t = sum(out)
        return [x / t for x in out]


class MockSource:
    def __init__(self, cfg, world):
        self.id = cfg["id"]
        self.label = cfg.get("label", self.id)
        self.official = bool(cfg.get("official", False))
        self.variant = cfg.get("variant", "cec")
        self.lean = cfg.get("lean")              # 電視台傾向：早期會偏向這個政黨
        self.lag = float(cfg.get("lag", 0))      # 報票延遲（小時）
        self.world = world

    def _effective_hours(self, h):
        if self.variant == "cec":
            h = h - 0.35 * math.exp(-h / 1.2)        # 前期落後約 20 分鐘
            step = 10 / 60                           # 每 10 分鐘更新
        elif self.variant == "tv":
            h = h - self.lag * math.exp(-h / 1.5)
            step = 1 / 60                            # 幾乎即時
        else:
            h = h - 0.15 * math.exp(-h / 1.5)
            step = 3 / 60
        h = max(0.0, h)
        return math.floor(h / step) * step

    def fetch(self):
        w = self.world
        h_now = w.sim_hours()
        h = self._effective_hours(h_now)
        data_time = w.clock(h)
        records = []
        for name, c in w.counties.items():
            if self.variant == "tv" and name in OUTLYING:
                continue
            if self.variant == "web" and name not in MUNICIPALITIES:
                continue
            p = w.progress(c, h)
            counted = round(p * c["stations"]) if p < 1 else c["stations"]
            shares = w.shares_at(c, p)
            if self.variant == "tv" and self.lean:  # 早期偏向某黨，越開越收斂
                shares = [x * (1 + 0.14 * (1 - p) ** 1.5 if c["candidates"][i]["party"] == self.lean else 1)
                          for i, x in enumerate(shares)]
                t = sum(shares); shares = [x / t for x in shares]
            inflate = 1.0
            if self.variant == "tv":
                inflate = 1 + 0.35 * (1 - p) ** 2
                counted = min(c["stations"], round(counted * (1 + 0.12 * (1 - p))))
            elif self.variant == "web":
                inflate = 1 + 0.08 * (1 - p) ** 2
            votes = [round(c["valid"] * p * s * inflate) for s in shares]
            done = self.official and counted >= c["stations"]
            top = max(range(len(votes)), key=lambda i: votes[i]) if any(votes) else -1
            records.append({
                "county": name,
                "stations_counted": counted,
                "stations_total": c["stations"],
                "electors": c["electors"],
                "data_time": data_time,
                "candidates": [
                    dict(cand, votes=votes[i], elected=bool(done and i == top))
                    for i, cand in enumerate(c["candidates"])
                ],
            })

        ref = None
        if self.variant in ("cec", "tv"):
            r = w.referendum
            rh = max(0.0, h - 1.0)                  # 先開選舉票，再開公投
            p = 1 - math.exp(-((0.4 * rh) ** 2.2)) if rh > 0 else 0.0
            p = 1.0 if p > 0.995 else p
            inflate = 1 + (0.3 * (1 - p) ** 2 if self.variant == "tv" else 0)
            a = r["agree_share"] + 0.05 * (1 - p) * math.sin(3 + 5 * p)
            valid = r["valid"] * p * inflate
            ref = {
                "title": "全國性公民投票第22案",
                "stations_counted": round(p * r["stations"]),
                "stations_total": r["stations"],
                "electors": r["electors"],
                "agree": round(valid * a),
                "disagree": round(valid * (1 - a)),
                "data_time": data_time,
            }
        return {"data_time": data_time, "counties": records, "referendum": ref,
                "sim_clock": w.clock(h_now)}
