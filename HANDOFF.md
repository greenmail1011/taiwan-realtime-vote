# 交接：台灣最即時開票系統（2026-11-28 16:30 更新）

## 現況（已完成、已上線）
- 公開網址：https://greenmail1011.github.io/taiwan-realtime-vote/
- GitHub：greenmail1011/taiwan-realtime-vote（公開；推到 main 會由 Actions 自動部署 `public/` 到 Pages。若 deploy 失敗顯示 "No artifacts named github-pages"，到 Actions 按 Re-run 即可）
- Mac 資料夾：~/Desktop/MS/台灣最即時開票系統（不是 git repo；修改要同步放進資料夾＋推 GitHub）
- Firebase：帳號 greenmail101101@gmail.com，專案 taiwan-realtime-vote
  - Realtime Database（新加坡）：https://taiwan-realtime-vote-default-rtdb.asia-southeast1.firebasedatabase.app
  - 規則：`vote2026` 公開可讀、其餘鎖住；Mac 用資料庫密鑰寫入（密鑰在 Mac 的 `secrets.json`，不進 git，不要在聊天中出現）
- 執行：`cd ~/Desktop/MS/台灣最即時開票系統 && caffeinate -i python3 server.py`
  - 8000 被佔用會自動換 8001…；有密鑰時每 5 秒（有變動才送）PUT 到 `vote2026/latest`

## 架構
- `server.py`：多來源輪詢 → 每縣市挑選（`choose`）：中選會優先；中選會進度 < 電視台的 90%（`switch_to_official_ratio`）時，改顯示電視台「交叉比對」（`cross_check`：票數取各台平均、得票率給最低～最高、各台領先者不同標 `contested` 拉鋸）。**不可取各台最大值**（會放大偏差）。→ 快照 → 本機 `/data/latest.json` ＋ 上傳 Firebase
- `go_live_at`（config，16:00）：到時間自動停用所有 mock 來源，快照帶 `live: true`；沒有真實資料時網頁顯示綠色「開票中，等待中選會資料」
- `sources/mock.py`：假資料（中選會慢但準；電視台A偏藍、B偏綠，快但灌票、不含離島；`lean` 參數控制偏向），啟動後約 8 分鐘從 16:00 開到 23:30
- `sources/cec.py`：`CecSource`（parse() 待寫）、`JsonUrlSource`（讀標準格式 JSON）
- `config.json`：啟用來源、poll 秒數、publish 設定
- 前端 `public/`：深色主題、平面地圖（使用者不要立體）、政黨色：國民黨藍 #2b5fd9、民進黨綠 #1fa34a、民眾黨白 #ffffff、無黨籍橘 #e08a2e、拉鋸紫 #b07cd6；輪播每 6 秒換縣市（選到的縣市原地彈起放大＋金框閃動、其他變暗、票數滾動），點選暫停 30 秒；縣市名 15px 粗體；模擬資料時頂部紅色大橫幅＋地圖浮水印；D3 地圖（taiwan-atlas counties-mercator，台→臺正規化）、Firebase EventSource 即時推播（失敗改輪詢）、「最快／只看官方」切換、頂部「非官方・僅供參考」橫幅、斜線＝非官方來源、★只認官方當選、公投第22案（門檻＝選舉人 1/4）、來源比較表；index.html 的 `?v=` 版本號避免快取
- 其他已完成：標題列大字開票倒數（config.js `openAt`，16:00 後顯示已開票時間）；看板底部「來源速度與準確度」評比（server `source_stats`：進度領先中選會百分點、中選會≥30% 縣市的得票率平均誤差、領先者一致數，自動標最快／最準）
- 電視台建議：TVBS（偏藍）＋三立（偏綠）＝歷屆最快的兩台（民視歷屆初期慢）
- 標準格式（每縣市）：county, stations_counted, stations_total, electors, data_time, candidates[{no,name,party,votes,elected}]

## 中選會網站調查（16:20 開票後確認，已接上）
- 不是 JSON API：每個查詢頁是一個 **HTML 片段檔**，前端用 AJAX 塞進 indexP.html；伺服器 **每分鐘更新**（頁尾「資料更新時間: 11/28 16:16 (每分鐘更新)」，有 ETag／Last-Modified）。交接時猜的 `_PS.json` 沒用到
- 縣市長「候選人得票數」（每縣市一檔，共 22 檔）：`https://vote.cec.gov.tw/2026-local/zh-TW/TC/{縣市代碼}000000000000.html`
  - 縣市代碼（選單樹 `/2026-local/assets/def/tree-compiled.2026-local.min.json` 的 `_AREAROOT` → `serial.c`）：臺北市 63000、新北市 65000、桃園市 68000、臺中市 66000、臺南市 67000、高雄市 64000、新竹縣 10004、苗栗縣 10005、彰化縣 10007、南投縣 10008、雲林縣 10009、嘉義縣 10010、屏東縣 10013、宜蘭縣 10002、花蓮縣 10015、臺東縣 10014、澎湖縣 10016、金門縣 09020、連江縣 09007、基隆市 10017、新竹市 10018、嘉義市 10020
  - 內容：標題 `<b>臺北市 直轄市長選舉 候選人得票數</b>`、`已送投票所數/總投票所數: 0/1790`、`table.tablesaw`（號次／姓名／性別／得票數／得票率%／推薦之政黨）、頁尾資料更新時間（只有月/日 時:分）
  - 政黨寫「無黨籍及未經政黨推薦」→ 程式轉成「無黨籍」
  - 當選標記：CSS 有 `.electmark`（標楷體），開票完才會出現，**實際樣子還沒看過**；程式把列裡有 .electmark 文字、當選圖示、或「當選」欄有值都當作當選。開完票請確認星號有出現
  - 這頁沒有選舉人數 → 縣市的 electors 給 None（看板只有公投門檻用到）。選舉概況頁 `SC/{代碼}000000000000.html` 的選舉人數是「已完成投票所累計」，沒採用
- 公投第22案（全國）：`https://vote.cec.gov.tw/2026-ref/zh-TW/F1/00000000000000000.html`：已送投票所數/總投票所數（0/18248）、同意票數、不同意票數、有效／無效／投票數、投票權人總數（20,003,835）
- 其他：直轄市議員 T1、候選人簡歷 CC、選舉概況 SC、政黨得票 PC（同一套代碼規則）；舊年度目錄（/2022-local 等）都是 403
- `sources/cec.py`：`CecSource.fetch()` 逐一抓 22 縣市＋公投（間隔 `request_gap_seconds` 0.4 秒、條件式請求、單一縣市失敗沿用上次結果），`parse(raw)` 只做 HTML→標準格式，`raw = {"year", "counties": {代碼: html}, "referendum": html}`；只用標準函式庫
- 16:24 驗證：Mac 上 server.py 跑新程式，Firebase 快照 live=true、mock=false、22 縣市、中選會來源無錯誤，候選人／政黨與中選會網站一致（當時全部 0 票）。還沒有用「有票數」的資料驗證過

## 下一步
1. 開始有票數後，看一下看板數字是否跟中選會網站一致（尤其 data_time、投開票所數）
2. 開票完成後確認當選星號；如果沒出現，到 TC 頁看當選標記的實際 HTML，修 `parse_county_page()` 的當選判斷
3. Mac 資料夾的 server.py 比 GitHub 舊一版（GitHub 13:20 版的 cross_check 會排除還沒開票的電視台）；目前沒接電視台所以不影響，之後接電視台前先把 GitHub 版覆蓋回 Mac
4. 電視台來源：建議只接 TVBS（偏藍）＋三立（偏綠）做交叉比對；公視／華視＝中選會數字不必接（config 的 source 加 `lean`）
5. 今晚 Mac 不能睡眠、不能斷網（用 caffeinate 執行）

## 注意
- 我的雲端環境與 Mac 上的 device_bash VM 都連不到 cec.gov.tw，抓資料只能在 Mac 原生終端機跑
- 目前網站顯示的是假資料（有紅色標籤），接上中選會前先不要公開分享
