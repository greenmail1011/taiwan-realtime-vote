/* 台灣最即時開票系統 — 看板前端 */
(() => {
  const POLL_MS = 3000;
  const SIX = ["臺北市", "新北市", "桃園市", "臺中市", "臺南市", "高雄市"];
  const PARTY = {
    "中國國民黨": { c: "#2b5fd9", s: "國" },
    "民主進步黨": { c: "#1fa34a", s: "民" },
    "台灣民眾黨": { c: "#ffffff", s: "眾" },
    "無黨籍":     { c: "#e08a2e", s: "無" },
  };
  const OTHER = { c: "#b06ad9", s: "他" };
  const EMPTY = "#3a4458";
  const party = (p) => PARTY[p] || OTHER;
  const norm = (n) => (n || "").replace(/台/g, "臺");
  const short = (n) => n.replace(/[市縣]$/, "");
  // 小縣市標籤位移，避免重疊（以像素計）
  const NUDGE = { "新北市": [20, 26], "臺北市": [-4, -2], "嘉義市": [-16, -4], "嘉義縣": [14, 10], "新竹市": [-14, 0], "基隆市": [10, -6] };
  const at = (d, dy = 0) => { const [x, y] = pathGen.centroid(d); const n = NUDGE[d.properties.name] || [0, 0]; return `translate(${x + n[0]},${y + n[1] + dy})`; };
  const fmt = d3.format(",");
  const pct = (x, d = 1) => (x * 100).toFixed(d) + "%";

  let mode = "best";
  let data = null;
  let selected = "臺北市";
  try { selected = localStorage.getItem("vote.sel") || selected; } catch (e) {}
  const prevCounted = {};

  // ---------- 小工具 ----------
  const prog = (r) => (r && r.stations_total ? r.stations_counted / r.stations_total : 0);
  const sorted = (r) => (r ? [...r.candidates].sort((a, b) => b.votes - a.votes) : []);
  const total = (r) => (r ? d3.sum(r.candidates, (c) => c.votes) : 0);
  const rec = (name) => {
    const c = data && data.counties[name];
    return c ? c[mode] : null;
  };
  function fillFor(r) {
    if (!r || !r.stations_counted || !total(r)) return EMPTY;
    const lead = sorted(r)[0];
    const col = party(lead.party).c;
    if (lead.elected || prog(r) >= 1) return col;
    return d3.interpolateRgb("#4a5468", col)(0.55 + 0.45 * prog(r));
  }
  const srcTag = (r) => r
    ? `<span class="tag ${r.official ? "off" : "unoff"}">${r.official ? "官方" : "非官方・僅供參考"}・${r.source_label}</span>`
    : `<span class="tag">無資料</span>`;
  const sw = (p) => `<span class="sw" style="background:${party(p).c}"></span>`;
  const hm = (iso) => (iso ? iso.slice(11, 16) : "—");

  // ---------- 地圖（平面＋輪播鏡頭） ----------
  // 顏色＝領先政黨（越飽滿＝開越多）；輪播時鏡頭移到該縣市、其他縣市變暗、外框發光
  const svg = d3.select("#map");
  const defs = svg.append("defs");
  defs.append("pattern").attr("id", "hatch").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)")
    .append("rect").attr("width", 1.8).attr("height", 6).attr("fill", "rgba(20,26,38,.45)");
  const glow = defs.append("filter").attr("id", "glow").attr("x", "-30%").attr("y", "-30%").attr("width", "160%").attr("height", "160%");
  glow.append("feGaussianBlur").attr("stdDeviation", 4).attr("result", "b");
  const gm = glow.append("feMerge"); gm.append("feMergeNode").attr("in", "b"); gm.append("feMergeNode").attr("in", "SourceGraphic");
  const gCam = svg.append("g").attr("class", "cam");      // 鏡頭（縮放／平移）
  const gBase = gCam.append("g"), gMap = gCam.append("g"), gSel = gCam.append("g"), gLbl = gCam.append("g");
  let features = [], pathGen, W = 0, H = 0, camK = 1, camFor = null;
  const tip = document.getElementById("tip");

  d3.json("vendor/counties-mercator-10t.json").then((topo) => {
    features = topojson.feature(topo, topo.objects.counties).features;
    features.forEach((f) => (f.properties.name = norm(f.properties.COUNTYNAME)));
    const comp = topo.objects.compBorders ? topojson.feature(topo, topo.objects.compBorders) : null;
    const draw = () => {
      ({ width: W, height: H } = svg.node().getBoundingClientRect());
      const fc = { type: "FeatureCollection", features };
      const proj = d3.geoIdentity().fitExtent([[W * 0.06, H * 0.04], [W * 0.94, H * 0.96]], fc);
      pathGen = d3.geoPath(proj);
      gBase.selectAll("*").remove(); gMap.selectAll("*").remove(); gSel.selectAll("*").remove(); gLbl.selectAll("*").remove();
      if (comp) gBase.append("path").attr("class", "comp").attr("d", pathGen(comp));
      const g = gMap.selectAll("g.cty").data(features, (d) => d.properties.name).join("g").attr("class", "cty");
      g.append("path").attr("class", "top").attr("d", pathGen)
        .on("mousemove", (ev, d) => showTip(ev, d.properties.name))
        .on("mouseleave", () => (tip.hidden = true))
        .on("click", (ev, d) => select(d.properties.name));
      g.append("path").attr("class", "hatch").attr("d", pathGen).attr("fill", "url(#hatch)").attr("pointer-events", "none");
      gSel.append("path").attr("class", "selring").attr("filter", "url(#glow)").attr("pointer-events", "none");
      gLbl.selectAll("text.lbl").data(features).join("text").attr("class", "lbl").attr("dy", "0.35em")
        .attr("transform", (d) => at(d)).text((d) => short(d.properties.name));
      gLbl.selectAll("text.star").data(features).join("text").attr("class", "star").attr("dy", "0.35em")
        .attr("transform", (d) => at(d, -14));
      camFor = null;
      paintMap();
    };
    draw();
    window.addEventListener("resize", () => { clearTimeout(draw._t); draw._t = setTimeout(draw, 150); });
  });

  // 鏡頭移到選取的縣市（小縣市放大多一點，最多 2.4 倍）；關掉輪播時回到全台
  function moveCamera() {
    const target = autoplay || Date.now() < pauseUntil ? selected : null;
    if (camFor === target) return;
    camFor = target;
    let k = 1, tx = 0, ty = 0;
    const f = target && features.find((x) => x.properties.name === target);
    if (f) {
      const [[x0, y0], [x1, y1]] = pathGen.bounds(f);
      k = Math.max(1.15, Math.min(2.4, 0.42 / Math.max((x1 - x0) / W, (y1 - y0) / H)));
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      tx = W * 0.5 - k * cx; ty = H * 0.5 - k * cy;
    }
    camK = k;
    gCam.transition().duration(1100).ease(d3.easeCubicInOut).attr("transform", `translate(${tx},${ty}) scale(${k})`);
    gLbl.selectAll("text").transition().duration(1100).style("font-size", (d, i, n) => (n[i].classList.contains("star") ? 14 : 12) / k + "px")
      .style("stroke-width", 3 / k + "px");
  }

  function paintMap() {
    if (!features.length || !pathGen) return;
    gMap.selectAll("g.cty").each(function (d) {
      const name = d.properties.name, r = rec(name), g = d3.select(this);
      g.classed("dim", name !== selected && camFor === selected && !!camFor);
      g.select("path.top").attr("fill", fillFor(r));
      g.select("path.hatch").attr("opacity", r && !r.official && r.stations_counted ? 1 : 0);
      const k = mode + name, c = r ? r.stations_counted : 0;
      if (prevCounted[k] !== undefined && prevCounted[k] !== c) {
        const t = g.select("path.top").node(); t.classList.remove("flash"); void t.getBBox(); t.classList.add("flash");
      }
      prevCounted[k] = c;
    });
    const f = features.find((x) => x.properties.name === selected);
    gSel.select("path.selring").attr("d", f ? pathGen(f) : null).style("stroke-width", "3px");
    gLbl.selectAll("text.lbl").classed("onwhite", (d) => fillFor(rec(d.properties.name)).toLowerCase() === "#ffffff");
    gLbl.selectAll("text.star").text((d) => (sorted(rec(d.properties.name))[0] || {}).elected ? "★" : "");
    moveCamera();
    gMap.selectAll("g.cty").classed("dim", (d) => !!camFor && d.properties.name !== camFor);
  }

  function showTip(ev, name) {
    const r = rec(name);
    const box = document.querySelector(".mapwrap").getBoundingClientRect();
    let h = `<b>${name}</b><br>`;
    if (!r) h += "尚無資料";
    else {
      const t = total(r) || 1;
      h += `開票 ${pct(prog(r))}（${fmt(r.stations_counted)}/${fmt(r.stations_total)} 所）<br>`;
      sorted(r).slice(0, 3).forEach((c) => {
        h += `${sw(c.party)} ${c.name} ${fmt(c.votes)}（${pct(c.votes / t)}）${c.elected ? " ★當選" : ""}<br>`;
      });
      h += `<span style="color:${r.official ? "#9aa3b5" : "#ffb38a"}">${r.official ? "官方" : "⚠ 非官方・僅供參考"}・${r.source_label}・${hm(r.data_time)}</span>`;
    }
    tip.innerHTML = h;
    tip.hidden = false;
    const x = ev.clientX - box.left + 14, y = ev.clientY - box.top + 14;
    tip.style.left = Math.min(x, box.width - 220) + "px";
    tip.style.top = Math.min(y, box.height - 130) + "px";
  }

  // ---------- 圖例 ----------
  function legend() {
    const rows = Object.entries(PARTY).map(([n, p]) =>
      `<div class="row"><span class="sw lg" style="background:${p.c}"></span>${n}</div>`).join("");
    document.getElementById("legend").innerHTML =
      `<div class="row muted">顏色＝領先政黨・越飽滿開越多</div>${rows}
       <div class="row"><span class="sw lg" style="background:${EMPTY}"></span>尚未開票</div>
       <div class="row"><span class="hatch"></span>斜線＝目前用非官方數字</div>
       <div class="row">★ 中選會已標註當選</div>`;
  }
  legend();

  // ---------- 側欄 ----------
  function rowHTML(name) {
    const r = rec(name);
    if (!r) return `<div class="row-c" data-n="${name}"><div class="h"><span class="n">${name}</span><span class="p">無資料</span></div></div>`;
    const cs = sorted(r), t = total(r) || 1, lead = cs[0];
    const bar = cs.map((c) => `<span style="width:${(c.votes / t) * 100}%;background:${party(c.party).c}"></span>`).join("");
    return `<div class="row-c ${name === selected ? "sel" : ""}" data-n="${name}">
      <div class="h"><span class="n">${name}</span><span class="p">開票 ${pct(prog(r))}</span></div>
      <div class="lead">${sw(lead.party)}<span>${lead.name}・${party(lead.party).s}</span>
        ${lead.elected ? '<span class="won">★當選</span>' : ""}<span class="v">${t > 1 ? pct(lead.votes / t) : "—"}</span></div>
      <div class="share">${t > 1 ? bar : ""}</div>
      <div style="margin-top:5px">${srcTag(r)} <span class="p">${hm(r.data_time)}</span></div>
    </div>`;
  }

  function renderLists() {
    const names = Object.keys(data.counties);
    const six = document.getElementById("six");
    six.className = "list six";
    six.innerHTML = SIX.map(rowHTML).join("");
    const others = names.filter((n) => !SIX.includes(n)).sort((a, b) => prog(rec(b)) - prog(rec(a)));
    const el = document.getElementById("others");
    el.className = "list six";
    el.innerHTML = others.map(rowHTML).join("");
    document.querySelectorAll(".row-c").forEach((e) => e.addEventListener("click", () => select(e.dataset.n)));
  }

  const lastVotes = {};          // 數字跳動用：記住上一次顯示的票數
  let lastDetail = null;
  function renderDetail() {
    const box = document.getElementById("detail");
    const c = data.counties[selected];
    const r = rec(selected);
    if (!c || !r) { box.innerHTML = `<h3>${selected}</h3><div class="sub">尚無資料</div>`; return; }
    const t = total(r) || 1;
    const changed = lastDetail !== selected;
    const cand = sorted(r).map((x) => {
      const key = selected + "|" + x.no;
      const from = changed ? 0 : (lastVotes[key] ?? x.votes);
      lastVotes[key] = x.votes;
      return `
      <div class="cand"><div class="nm">${sw(x.party)}${x.no}號 ${x.name}<span class="muted">${x.party}</span>
        ${x.elected ? '<span class="won">★當選</span>' : ""}</div>
        <div class="vv"><span class="num" data-from="${from}" data-to="${x.votes}">${fmt(from)}</span>　<b>${t > 1 ? pct(x.votes / t, 2) : "—"}</b></div>
        <div class="bar"><div data-w="${(x.votes / t) * 100}" style="width:${changed ? 0 : (x.votes / t) * 100}%;background:${party(x.party).c}"></div></div></div>`;
    }).join("");
    const rows = [...c.all].sort((a, b) => prog(b) - prog(a)).map((s) => {
      const l = sorted(s)[0];
      return `<tr class="${s.source === r.source ? "used" : ""}"><td>${s.source_label}${s.official ? "" : "（非官方）"}</td>
        <td>${pct(prog(s))}</td><td>${hm(s.data_time)}</td><td>${l && total(s) ? l.name : "—"}</td><td>${fmt(total(s))}</td></tr>`;
    }).join("");
    box.innerHTML = `<div class="${changed ? "slidein" : ""}"><h3>${selected}長 <span class="ap">${autoplay ? "輪播中" : ""}</span></h3>
      <div class="sub">開票 ${fmt(r.stations_counted)} / ${fmt(r.stations_total)} 所（${pct(prog(r))}）・${srcTag(r)}</div>
      ${cand}
      <table class="src"><thead><tr><th>來源比較</th><th>進度</th><th>資料時間</th><th>領先</th><th>總票數</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
    lastDetail = selected;
    // 票數從舊值滾到新值、長條長出來
    box.querySelectorAll(".num").forEach((el) => {
      const a = +el.dataset.from, b = +el.dataset.to;
      if (a === b) { el.textContent = fmt(b); return; }
      d3.select(el).transition().duration(900).ease(d3.easeCubicOut)
        .tween("text", () => { const i = d3.interpolateRound(a, b); return (tt) => { el.textContent = fmt(i(tt)); }; });
    });
    requestAnimationFrame(() => box.querySelectorAll(".bar div").forEach((el) => (el.style.width = el.dataset.w + "%")));
  }

  function renderReferendum() {
    const box = document.getElementById("referendum");
    const ref = data.referendum && data.referendum[mode];
    if (!ref) { box.innerHTML = "<b>全國性公民投票第22案</b><div class='muted'>尚無資料</div>"; return; }
    const v = ref.agree + ref.disagree, th = Math.ceil(ref.electors / 4);
    const p = prog(ref);
    let status = "尚未開票";
    if (v) status = p >= 1 && ref.official
      ? (ref.agree > ref.disagree && ref.agree >= th ? "通過" : "不通過")
      : `開票中：同意${ref.agree > ref.disagree ? "多於" : "少於"}不同意，同意票${ref.agree >= th ? "已達" : "未達"}門檻`;
    box.innerHTML = `<div style="display:flex;justify-content:space-between"><b>${ref.title || "公投"}</b>
        <span class="p muted">開票 ${pct(p)}・${srcTag(ref)}</span></div>
      <div class="ref-bar">${v ? `<div class="a" style="width:${ref.agree / v * 100}%"></div><div class="d" style="width:${ref.disagree / v * 100}%"></div>` : ""}</div>
      <div class="ref-legend"><span>同意 ${fmt(ref.agree)}${v ? "（" + pct(ref.agree / v) + "）" : ""}</span>
        <span>不同意 ${fmt(ref.disagree)}${v ? "（" + pct(ref.disagree / v) + "）" : ""}</span></div>
      <div class="ref-bar" style="height:8px"><div class="a" style="width:${Math.min(1, ref.agree / th) * 100}%"></div></div>
      <div class="ref-legend"><span>同意票 / 門檻 ${fmt(th)}（選舉人四分之一）</span><span>${pct(ref.agree / th)}</span></div>
      <div style="margin-top:6px;font-weight:600">${status}</div>`;
  }

  function renderNotice() {
    const el = document.getElementById("notice");
    const unoff = Object.keys(data.counties).filter((n) => { const r = rec(n); return r && !r.official && r.stations_counted; });
    const refUnoff = data.referendum && data.referendum[mode] && !data.referendum[mode].official && data.referendum[mode].stations_counted;
    const mock = data.mock ? "<b>【假資料模擬】</b>" : "";
    if (mode === "best" && (unoff.length || refUnoff)) {
      el.className = "notice warn";
      el.innerHTML = `${mock}⚠ <b>非官方・僅供參考</b>：目前有 <b>${unoff.length}</b> 個縣市${refUnoff ? "及公投" : ""}採用媒體數字（地圖斜線處），可能有灌票或誤植，與最終結果不同。當選以中選會標註為準，正式結果以中央選舉委員會公告為準。`;
    } else {
      el.className = "notice";
      el.innerHTML = `${mock}本看板為非官方整理，僅供參考${mode === "official" ? "（目前只顯示中選會資料）" : ""}。正式結果以中央選舉委員會公告為準。`;
    }
  }

  function renderHeader() {
    document.getElementById("mockBadge").hidden = !data.mock;
    document.getElementById("clock").textContent = data.mock ? hm(data.sim_clock) + "（模擬）" : hm(data.generated_at);
    document.getElementById("updated").textContent = data.generated_at.slice(11, 19);
    const n = data.national[mode];
    const p = n.stations_total ? n.stations_counted / n.stations_total : 0;
    document.getElementById("natPct").textContent = pct(p);
    document.getElementById("natCount").textContent = `${fmt(n.stations_counted)} / ${fmt(n.stations_total)} 所`;
    document.getElementById("natBar").style.width = p * 100 + "%";
    // 政黨統計
    const won = {}, lead = {};
    Object.keys(data.counties).forEach((name) => {
      const r = rec(name), l = sorted(r)[0];
      if (!l || !total(r)) return;
      (l.elected ? won : lead)[l.party] = ((l.elected ? won : lead)[l.party] || 0) + 1;
    });
    document.getElementById("tally").innerHTML = Object.keys(PARTY).map((pn) =>
      `<span class="t">${sw(pn)}${party(pn).s} 當選 <b>${won[pn] || 0}</b>・領先 ${lead[pn] || 0}</span>`).join("");
    document.getElementById("sources").innerHTML = data.sources.map((s) =>
      `<span class="s ${s.error ? "err" : "ok"}" title="${s.error || ""}">${s.label}：${s.error ? "錯誤" : "正常"}・最後成功 ${hm(s.last_ok)}${s.last_ok ? s.last_ok.slice(16, 19) : ""}</span>`).join("");
  }

  function renderAll() {
    if (!data) return;
    if (!data.counties[selected]) selected = Object.keys(data.counties)[0] || selected;
    renderNotice(); renderHeader(); paintMap(); renderDetail(); renderReferendum(); renderLists();
  }

  // ---------- 輪播：自動輪流顯示各縣市 ----------
  const ROTATE_MS = 6000;
  let autoplay = true, rotIdx = -1, pauseUntil = 0;
  function rotation() {
    if (!data) return [];
    const rest = Object.keys(data.counties).filter((n) => !SIX.includes(n));
    return [...SIX.filter((n) => data.counties[n]), ...rest];
  }
  setInterval(() => {
    if (!autoplay || !data || Date.now() < pauseUntil) return;
    const list = rotation(); if (!list.length) return;
    rotIdx = (list.indexOf(selected) + 1) % list.length;
    selected = list[rotIdx];
    renderAll();
    const card = document.querySelector(`.row-c[data-n="${selected}"]`);
    if (card) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, ROTATE_MS);
  const apBtn = document.getElementById("apBtn");
  const apLabel = () => (apBtn.textContent = autoplay ? "❚❚ 暫停輪播" : "▶ 輪播");
  apBtn.addEventListener("click", () => { autoplay = !autoplay; pauseUntil = 0; apLabel(); renderAll(); });
  setInterval(() => { if (!autoplay && data && camFor && Date.now() >= pauseUntil) paintMap(); }, 2000);   // 手動暫停 30 秒後鏡頭回全台
  apLabel();

  function select(name) {
    selected = name;
    pauseUntil = Date.now() + 30000;     // 手動點選後 30 秒內不輪播
    try { localStorage.setItem("vote.sel", name); } catch (e) {}
    renderAll();
  }

  document.querySelectorAll(".mode button").forEach((b) => b.addEventListener("click", () => {
    mode = b.dataset.mode;
    document.querySelectorAll(".mode button").forEach((x) => {
      x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b);
    });
    renderAll();
  }));

  // ---------- 資料接收 ----------
  const CFG = window.VOTE_CONFIG || {};
  const FB = (CFG.firebaseDbUrl || "").replace(/\/$/, "");
  const FB_URL = FB ? `${FB}/${(CFG.path || "vote2026/latest").replace(/^\/|\/$/g, "")}.json` : null;
  let lastData = Date.now();

  function accept(d) {
    if (!d || !d.counties) {
      if (!data) document.getElementById("updated").textContent = "等待資料中（開票資料尚未開始上傳）";
      return;
    }
    data = d; lastData = Date.now(); renderAll();
  }
  function setAt(obj, path, val) {   // Firebase patch/put 子路徑
    const ks = path.split("/").filter(Boolean);
    if (!ks.length) return val;
    let o = obj; ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; });
    o[ks[ks.length - 1]] = val; return obj;
  }

  async function poll(url) {
    try {
      const r = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" });
      accept(await r.json());
    } catch (e) {
      document.getElementById("updated").textContent = "連線失敗，重試中…";
    }
    setTimeout(() => poll(url), POLL_MS);
  }

  function stream() {
    const es = new EventSource(FB_URL);
    const on = (ev) => {
      const m = JSON.parse(ev.data);
      if (ev.type === "put") accept(m.path === "/" ? m.data : setAt(JSON.parse(JSON.stringify(data || {})), m.path, m.data));
      else Object.entries(m.data || {}).forEach(([k, v]) => accept(setAt(JSON.parse(JSON.stringify(data || {})), m.path + "/" + k, v)));
    };
    es.addEventListener("put", on);
    es.addEventListener("patch", on);
    let fails = 0;
    es.onerror = () => { if (++fails > 3) { es.close(); poll(FB_URL); } };   // 推播不行就改輪詢
  }

  // 資料太久沒更新就警告
  setInterval(() => {
    if (!data) return;
    const age = (Date.now() - Date.parse(data.generated_at)) / 1000;
    const el = document.getElementById("updated");
    if (age > 90) el.innerHTML = `<span style="color:#ffb38a">${data.generated_at.slice(11, 19)}（已 ${Math.round(age / 60)} 分鐘未更新）</span>`;
  }, 5000);

  if (FB_URL) stream(); else poll("data/latest.json");
})();
