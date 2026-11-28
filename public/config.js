// 雲端版設定：填入 Firebase Realtime Database 網址後，網頁就改從雲端即時接收資料。
// 留空則讀取本機 server.py 的 /data/latest.json。
window.VOTE_CONFIG = {
  firebaseDbUrl: "https://taiwan-realtime-vote-default-rtdb.asia-southeast1.firebasedatabase.app",
  path: "vote2026/latest",
  openAt: "2026-11-28T16:00:00+08:00",   // 開票時間（倒數計時用）
};
