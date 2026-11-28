// 雲端版設定：填入 Firebase Realtime Database 網址後，網頁就改從雲端即時接收資料。
// 留空則讀取本機 server.py 的 /data/latest.json。
window.VOTE_CONFIG = {
  firebaseDbUrl: "",
  path: "vote2026/latest",
};
