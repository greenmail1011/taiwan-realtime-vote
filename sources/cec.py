"""中選會計票網站來源（正式版）。

11:00 中選會官網切換到中華電信建置的計票網站後，
從瀏覽器開發者工具的 Network 找出它載入的資料檔（JSON），
把網址填進 config.json 的 cec.url，並在 parse() 裡把格式轉成標準格式。

標準格式（每個縣市一筆）：
{
  "county": "新竹市",
  "stations_counted": 123, "stations_total": 340, "electors": 360000,
  "data_time": "2026-11-28T18:30:00+08:00",
  "candidates": [{"no": 1, "name": "...", "party": "...", "votes": 0, "elected": false}]
}
"""
import json
import urllib.request

UA = "Mozilla/5.0 (realtime-vote-dashboard; polite polling)"


def http_get_json(url, timeout=10):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8-sig"))


class CecSource:
    def __init__(self, cfg, world=None):
        self.id = cfg["id"]
        self.label = cfg.get("label", "中選會")
        self.official = True
        self.url = cfg.get("url", "")

    def fetch(self):
        if not self.url:
            raise RuntimeError("尚未設定中選會資料網址（config.json → url）")
        raw = http_get_json(self.url)
        return self.parse(raw)

    def parse(self, raw):
        # TODO: 11:00 確認中華電信計票網站的實際資料格式後填入
        raise NotImplementedError("中選會資料格式待確認")


class JsonUrlSource:
    """讀取已經是標準格式的 JSON 網址（例如自己的報票員、Google 試算表轉出的 JSON）。
    格式：{"data_time": "...", "counties": [標準格式...], "referendum": {...} 或 null}
    """

    def __init__(self, cfg, world=None):
        self.id = cfg["id"]
        self.label = cfg.get("label", self.id)
        self.official = bool(cfg.get("official", False))
        self.url = cfg["url"]

    def fetch(self):
        return http_get_json(self.url)
