"""中選會計票網站來源（正式版，2026-11-28 開票後確認格式）。

中選會（中華電信建置）計票網站不是 JSON API，而是每個查詢頁一個「HTML 片段」檔，
前端用 AJAX 載入後塞進頁面；伺服器每分鐘更新一次（頁尾「資料更新時間: 11/28 16:16 (每分鐘更新)」）。

- 縣市長／直轄市長「候選人得票數」（每縣市一檔）：
    https://vote.cec.gov.tw/2026-local/zh-TW/TC/{縣市代碼5碼}000000000000.html
    例：臺北市 63000 → TC/63000000000000000.html；連江縣 09007 → TC/09007000000000000.html
    內容：已送投票所數/總投票所數: 0/1790、一個 table.tablesaw（號次、姓名、性別、得票數、得票率%、推薦之政黨），
    頁尾資料更新時間。當選者有 .electmark 標記（CSS 已定義，開票完才會出現，格式以實際為準）。
- 全國性公民投票第22案（全國）：
    https://vote.cec.gov.tw/2026-ref/zh-TW/F1/00000000000000000.html
    內容：已送投票所數/總投票所數、同意票數／不同意票數、有效票數／無效票數／投票數、投票權人總數。
- 縣市代碼來自選單樹 /2026-local/assets/def/tree-compiled.2026-local.min.json 的 _AREAROOT。

fetch() 逐一抓 22 個縣市＋公投（請求之間間隔 request_gap_seconds），用 ETag／Last-Modified
做條件式請求（沒變就回 304，不重抓內容），單一縣市失敗就沿用上一次的結果。
parse(raw) 只做 HTML → 標準格式，raw = {"year": 2026, "counties": {代碼: html}, "referendum": html 或 None}。

標準格式（每個縣市一筆）：
{
  "county": "新竹市",
  "stations_counted": 123, "stations_total": 340, "electors": None,
  "data_time": "2026-11-28T18:30:00+08:00",
  "candidates": [{"no": 1, "name": "...", "party": "...", "votes": 0, "elected": false}]
}
（候選人得票數頁沒有選舉人數，electors 給 None；看板只有公投門檻用到選舉人數。）
"""
import datetime
import json
import re
import time
import urllib.error
import urllib.request
from html.parser import HTMLParser

UA = "Mozilla/5.0 (realtime-vote-dashboard; polite polling)"

# 縣市代碼（中選會選單樹 _AREAROOT 的 serial.c），順序同中選會選單
COUNTY_CODES = {
    "63000": "臺北市", "65000": "新北市", "68000": "桃園市", "66000": "臺中市",
    "67000": "臺南市", "64000": "高雄市", "10004": "新竹縣", "10005": "苗栗縣",
    "10007": "彰化縣", "10008": "南投縣", "10009": "雲林縣", "10010": "嘉義縣",
    "10013": "屏東縣", "10002": "宜蘭縣", "10015": "花蓮縣", "10014": "臺東縣",
    "10016": "澎湖縣", "09020": "金門縣", "09007": "連江縣", "10017": "基隆市",
    "10018": "新竹市", "10020": "嘉義市",
}

DEFAULT_URL = "https://vote.cec.gov.tw/2026-local/zh-TW/TC/{code}000000000000.html"
DEFAULT_REF_URL = "https://vote.cec.gov.tw/2026-ref/zh-TW/F1/00000000000000000.html"

# 中選會的政黨寫法 → 看板用的寫法
PARTY_ALIAS = {"無黨籍及未經政黨推薦": "無黨籍", "無": "無黨籍", "": "無黨籍"}

TW = datetime.timezone(datetime.timedelta(hours=8))


def http_get_json(url, timeout=10):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8-sig"))


# ---------------- HTML 解析 ----------------
def _num(s):
    s = (s or "").replace(",", "").replace("%", "").strip()
    if not s:
        return 0
    try:
        return int(s)
    except ValueError:
        return float(s)


def _text(s):
    return re.sub(r"\s+", " ", (s or "").replace("\xa0", " ")).strip()


class _PageParser(HTMLParser):
    """抓出：標題（vote-table-header-title 裡的 <b>）、所有 table（表頭＋每列儲存格文字＋當選標記）、全文文字。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables = []          # [{"headers": [...], "rows": [{"cells": [...], "mark": bool}]}]
        self.title = ""
        self.text = []
        self._tbl = None
        self._row = None
        self._cell = None
        self._in_thead = False
        self._in_title = 0        # 在 vote-table-header-title 裡的深度
        self._in_b = False
        self._mark_depth = 0      # 在 .electmark 裡
        self._stack = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = a.get("class") or ""
        self._stack.append((tag, "electmark" in cls, "vote-table-header-title" in cls))
        if "vote-table-header-title" in cls:
            self._in_title += 1
        if "electmark" in cls:
            self._mark_depth += 1
        if tag == "b" and self._in_title:
            self._in_b = True
        if tag == "table":
            self._tbl = {"headers": [], "rows": []}
        elif tag == "thead":
            self._in_thead = True
        elif tag == "tr" and self._tbl is not None and not self._in_thead:
            self._row = {"cells": [], "mark": False}
        elif tag in ("td", "th") and self._tbl is not None:
            self._cell = []
        elif tag == "img" and self._row is not None:
            s = (a.get("src") or "") + " " + (a.get("alt") or "") + " " + (a.get("title") or "")
            if re.search(r"elect|當選", s, re.I):
                self._row["mark"] = True

    def handle_endtag(self, tag):
        # 退到對應的開始標籤（HTML 可能有沒關的標籤）
        while self._stack:
            t, was_mark, was_title = self._stack.pop()
            if was_mark:
                self._mark_depth -= 1
            if was_title:
                self._in_title -= 1
            if t == tag:
                break
        if tag == "b":
            self._in_b = False
        if tag in ("td", "th") and self._cell is not None and self._tbl is not None:
            txt = _text("".join(self._cell))
            if self._in_thead:
                self._tbl["headers"].append(txt)
            elif self._row is not None:
                self._row["cells"].append(txt)
            self._cell = None
        elif tag == "tr" and self._row is not None:
            if self._row["cells"]:
                self._tbl["rows"].append(self._row)
            self._row = None
        elif tag == "thead":
            self._in_thead = False
        elif tag == "table" and self._tbl is not None:
            self.tables.append(self._tbl)
            self._tbl = None

    def handle_data(self, data):
        self.text.append(data)
        if self._in_b:
            self.title += data
        if self._cell is not None:
            self._cell.append(data)
        if self._mark_depth > 0 and self._row is not None and data.strip():
            self._row["mark"] = True


def _parse_page(html):
    p = _PageParser()
    p.feed(html)
    p.close()
    text = _text(" ".join(p.text))
    return p, text


def _stations(text):
    m = re.search(r"已送投票所數\s*/\s*總投票所數\s*[:：]\s*([\d,]+)\s*/\s*([\d,]+)", text)
    if not m:
        raise ValueError("找不到「已送投票所數/總投票所數」")
    return _num(m.group(1)), _num(m.group(2))


def _data_time(text, year):
    m = re.search(r"資料更新時間\s*[:：]\s*(\d{1,2})/(\d{1,2})\s+(\d{1,2}):(\d{2})", text)
    if not m:
        return None
    mo, d, h, mi = (int(x) for x in m.groups())
    return datetime.datetime(year, mo, d, h, mi, tzinfo=TW).isoformat()


def _col(headers, *names):
    for i, h in enumerate(headers):
        if any(n in h for n in names):
            return i
    return None


def parse_county_page(html, year, county_hint=None):
    p, text = _parse_page(html)
    counted, total = _stations(text)
    tbl = next((t for t in p.tables if any("姓名" in h for h in t["headers"])), None)
    if tbl is None:
        raise ValueError("找不到候選人得票數表格")
    h = tbl["headers"]
    i_no, i_name = _col(h, "號次"), _col(h, "姓名")
    i_votes, i_party = _col(h, "得票數"), _col(h, "政黨")
    i_mark = _col(h, "當選")
    if None in (i_no, i_name, i_votes):
        raise ValueError(f"表頭格式不符：{h}")
    cands = []
    for r in tbl["rows"]:
        c = r["cells"]
        if len(c) <= max(i_no, i_name, i_votes):
            continue
        party = c[i_party] if i_party is not None and i_party < len(c) else ""
        elected = bool(r["mark"]) or (i_mark is not None and i_mark < len(c) and c[i_mark] != "")
        cands.append({
            "no": int(_num(c[i_no])),
            "name": c[i_name],
            "party": PARTY_ALIAS.get(party, party),
            "votes": int(_num(c[i_votes])),
            "elected": elected,
        })
    if not cands:
        raise ValueError("候選人列表是空的")
    title_county = (p.title.split() or [""])[0].replace("台", "臺")
    county = (county_hint or title_county).replace("台", "臺")
    if not county:
        raise ValueError("無法判斷縣市名稱")
    if county_hint and title_county and title_county != county:
        raise ValueError(f"縣市不符：代碼對應 {county}，頁面標題是 {title_county}")
    return {
        "county": county,
        "stations_counted": counted,
        "stations_total": total,
        "electors": None,
        "data_time": _data_time(text, year),
        "candidates": sorted(cands, key=lambda x: x["no"]),
    }


def parse_referendum_page(html, year):
    p, text = _parse_page(html)
    counted, total = _stations(text)
    vals = {}
    for t in p.tables:
        if t["rows"]:
            for k, v in zip(t["headers"], t["rows"][0]["cells"]):
                vals[k] = v
    need = ("同意票數", "不同意票數", "投票權人總數")
    if not all(k in vals for k in need):
        raise ValueError(f"公投表格欄位不符：{list(vals)}")
    m = re.search(r"第\s*(\d+)\s*案", p.title)
    title = f"全國性公民投票第{m.group(1)}案" if m else _text(p.title)
    return {
        "title": title,
        "stations_counted": counted,
        "stations_total": total,
        "electors": int(_num(vals["投票權人總數"])),
        "agree": int(_num(vals["同意票數"])),
        "disagree": int(_num(vals["不同意票數"])),
        "data_time": _data_time(text, year),
    }


# ---------------- 來源 ----------------
class CecSource:
    def __init__(self, cfg, world=None):
        self.id = cfg["id"]
        self.label = cfg.get("label", "中選會")
        self.official = True
        self.url = cfg.get("url") or DEFAULT_URL            # 含 {code}
        self.ref_url = cfg.get("ref_url", DEFAULT_REF_URL)  # 空字串＝不抓公投
        self.gap = float(cfg.get("request_gap_seconds", 0.4))
        self.timeout = float(cfg.get("timeout_seconds", 10))
        self.codes = cfg.get("county_codes") or COUNTY_CODES
        self._cache = {}     # url -> {"etag", "lm", "body"}
        self._last = {}      # code -> 上次成功解析的紀錄

    def _get(self, url):
        c = self._cache.get(url, {})
        h = {"User-Agent": UA, "Cache-Control": "no-cache"}
        if c.get("etag"):
            h["If-None-Match"] = c["etag"]
        if c.get("lm"):
            h["If-Modified-Since"] = c["lm"]
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=self.timeout) as r:
                body = r.read().decode("utf-8-sig", errors="replace")
                self._cache[url] = {"etag": r.headers.get("ETag"), "lm": r.headers.get("Last-Modified"), "body": body}
                return body
        except urllib.error.HTTPError as e:
            if e.code == 304 and "body" in c:
                return c["body"]
            raise

    def fetch(self):
        raw = {"year": datetime.datetime.now(TW).year, "counties": {}, "referendum": None, "errors": {}}
        for i, code in enumerate(self.codes):
            if i:
                time.sleep(self.gap)
            try:
                raw["counties"][code] = self._get(self.url.format(code=code))
            except Exception as e:
                raw["errors"][code] = f"{type(e).__name__}: {e}"
        if self.ref_url:
            time.sleep(self.gap)
            try:
                raw["referendum"] = self._get(self.ref_url)
            except Exception as e:
                raw["errors"]["ref"] = f"{type(e).__name__}: {e}"
        return self.parse(raw)

    def parse(self, raw):
        year = raw.get("year") or datetime.datetime.now(TW).year
        records, errors = [], dict(raw.get("errors") or {})
        for code, name in self.codes.items():
            html = raw.get("counties", {}).get(code)
            if html is not None:
                try:
                    self._last[code] = parse_county_page(html, year, county_hint=name)
                except Exception as e:
                    errors[code] = f"{type(e).__name__}: {e}"
            if code in self._last:      # 這次失敗就沿用上次成功的
                records.append(self._last[code])
        if not records:
            raise RuntimeError(f"中選會資料全部讀取失敗：{errors}")
        ref = None
        if raw.get("referendum"):
            try:
                ref = self._last["ref"] = parse_referendum_page(raw["referendum"], year)
            except Exception as e:
                errors["ref"] = f"{type(e).__name__}: {e}"
        ref = ref or self._last.get("ref")
        times = [r["data_time"] for r in records if r.get("data_time")]
        out = {"data_time": max(times) if times else None, "counties": records, "referendum": ref}
        if errors:
            out["errors"] = errors
        return out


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
