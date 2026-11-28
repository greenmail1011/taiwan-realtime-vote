# 交接：台灣最即時開票系統（2026-11-28 12:30 更新）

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
- `server.py`：多來源輪詢 → 每縣市取「開票進度最高」的來源（同進度官方優先）→ 快照 → 本機 `/data/latest.json` ＋ 上傳 Firebase
- `sources/mock.py`：假資料（中選會慢但準、電視台快但灌票且不含離島、網路媒體只做六都），啟動後約 8 分鐘從 16:00 開到 23:30
- `sources/cec.py`：`CecSource`（parse() 待寫）、`JsonUrlSource`（讀標準格式 JSON）
- `config.json`：啟用來源、poll 秒數、publish 設定
- 前端 `public/`：深色主題、**立體地圖**（CSS rotateX 傾斜＋SVG <use> 疊層做厚度；高度＝開票進度，顏色＝領先政黨：國民黨藍 #2b5fd9、民進黨綠 #1fa34a、民眾黨白 #ffffff、無黨籍橘 #e08a2e）、D3 地圖（taiwan-atlas counties-mercator，台→臺正規化）、Firebase EventSource 即時推播（失敗改輪詢）、「最快／只看官方」切換、頂部「非官方・僅供參考」橫幅、斜線＝非官方來源、★只認官方當選、公投第22案（門檻＝選舉人 1/4）、來源比較表；index.html 的 `?v=` 版本號避免快取
- 標準格式（每縣市）：county, stations_counted, stations_total, electors, data_time, candidates[{no,name,party,votes,elected}]

## 中選會網站調查（12:25）
- www.cec.gov.tw → 轉址 https://vote.cec.gov.tw/home/zh-TW/ → 地方選舉 https://vote.cec.gov.tw/2026-local/zh-TW/indexP.html（公投 /2026-ref/）
- 開票前只有「候選人簡歷」選單；已看到的資料檔只有 `/2026-local/assets/def/tree-compiled.2026-local.min.json`（選單樹），前端程式 `/2026-local/assets/index_pc2.js` 裡有 `_PS.json` 字樣
- 票數資料檔要等 16:00 開票後頁面出現結果時，才能從 Network 看到實際網址

## 下一步（尚未做）
1. 16:00 前後在 vote.cec.gov.tw/2026-local 點縣市長結果，用 Network 找出票數 JSON（可能是 *_PS.json），確認格式與更新頻率
2. 寫 `CecSource.parse()`，config.json 啟用 cec、關掉 mock_*；poll 30–60 秒
3. 視時間接 1～2 家媒體來源（各寫 adapter）
4. 16:00 前用真實的 0 票資料確認候選人名單與縣市對應
5. 今晚 Mac 不能睡眠、不能斷網

## 注意
- 我的雲端環境與 Mac 上的 device_bash VM 都連不到 cec.gov.tw，抓資料只能在 Mac 原生終端機跑
- 目前網站顯示的是假資料（有紅色標籤），接上中選會前先不要公開分享
