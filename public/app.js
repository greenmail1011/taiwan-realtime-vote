/* 台灣最即時開票系統 — 看板前端 */
(() => {
  const POLL_MS = 3000;
  const SIX = ["臺北市", "新北市", "桃園市", "臺中市", "臺南市", "高雄市"];
  const PARTY = {
    "中國國民黨": { c: "#2a50a8", s: "國" },
    "民主進步黨": { c: "#1f9a3c", s: "民" },
    "台灣民眾黨": { c: "#1fb0c0", s: "眾" },
    "無黨籍":     { c: "#7a6f66", s: "無" },
  };
  const OTHER = { c: "#7a6f66", s: "他" };
  const EMPTY = "#eceef1";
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
    if (lead.elected) return col;
    return d3.interpolateRgb("#f1f3f6", col)(0.28 + 0.62 * prog(r));
  }
  const srcTag = (r) => r
    ? `<span class="tag ${r.official ? "off" : "unoff"}">${r.official ? "官方" : "非官方・僅供參考"}・${r.source_label}</span>`
    : `<span class="tag">無資料</span>`;
  const sw = (p) => `<span class="sw" style="background:${party(p).c}"></span>`;
  const hm = (iso) => (iso ? iso.slice(11, 16) : "—");

  // ---------- 地圖 ----------
  const svg = d3.select("#map");
  const gMap = svg.append("g");
  const defs = svg.append("defs");
  defs.append("pattern").attr("id", "hatch").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)")
    .append("rect").attr("width", 1.6).attr("height", 6).attr("fill", "rgba(255,255,255,.75)");
  let features = [], pathGen;
  const tip = document.getElementById("tip");

  d3.json("vendor/counties-mercator-10t.json").then((topo) => {
    features = topojson.feature(topo, topo.objects.counties).features;
    features.forEach((f) => (f.properties.name = norm(f.properties.COUNTYNAME)));
    const comp = topo.objects.compBorders ? topojson.feature(topo, topo.objects.compBorders) : null;
    const draw = () => {
      const { width, height } = svg.node().getBoundingClientRect();
      const fc = { type: "FeatureCollection", features };
      const proj = d3.geoIdentity().fitExtent([[10, 10], [width - 10, height - 10]], fc);
      pathGen = d3.geoPath(proj);
      gMap.selectAll("*").remove();
      if (comp) gMap.append("path").attr("class", "comp").attr("d", pathGen(comp));
      gMap.selectAll("path.county").data(features, (d) => d.properties.name).join("path")
        .attr("class", "county").attr("d", pathGen)
        .on("mousemove", (ev, d) => showTip(ev, d.properties.name))
        .on("mouseleave", () => (tip.hidden = true))
        .on("click", (ev, d) => select(d.properties.name));
      gMap.selectAll("path.hatch").data(features, (d) => d.properties.name).join("path")
        .attr("class", "hatch").attr("d", pathGen).attr("fill", "url(#hatch)")
        .attr("pointer-events", "none").attr("opacity", 0);
      gMap.selectAll("text.lbl").data(features).join("text").attr("class", "lbl")
        .attr("transform", (d) => at(d)).attr("dy", "0.35em")
        .text((d) => short(d.properties.name));
      gMap.selectAll("text.star").data(features).join("text").attr("class", "star")
        .attr("transform", (d) => at(d, -13))
        .attr("dy", "0.35em");
      paintMap();
    };
    draw();
    window.addEventListener("resize", () => { clearTimeout(draw._t); draw._t = setTimeout(draw, 150); });
  });

  function paintMap() {
    if (!features.length) return;
    gMap.selectAll("path.county")
      .attr("fill", (d) => fillFor(rec(d.properties.name)))
      .classed("sel", (d) => d.properties.name === selected)
      .each(function (d) {
        const r = rec(d.properties.name);
        const n = d.properties.name, k = mode + n, c = r ? r.stations_counted : 0;
        if (prevCounted[k] !== undefined && prevCounted[k] !== c) {
          this.classList.remove("flash"); void this.getBBox(); this.classList.add("flash");
        }
        prevCounted[k] = c;
      });
    gMap.selectAll("path.hatch").attr("opacity", (d) => {
      const r = rec(d.properties.name);
      return r && !r.official && r.stations_counted ? 1 : 0;
    });
    gMap.selectAll("text.star").text((d) => (sorted(rec(d.properties.name))[0] || {}).elected ? "★" : "");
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
    const rows = Object.entries(PARTY).map(([n, p]) => {
      const ramp = [0.1, 0.4, 0.7, 1].map((t) =>
        `<span style="background:${d3.interpolateRgb("#f1f3f6", p.c)(0.28 + 0.62 * t)}"></span>`).join("");
      return `<div class="row"><div class="ramp">${ramp}</div>${n}</div>`;
    }).join("");
    document.getElementById("legend").innerHTML =
      `<div class="row" style="color:#5b6475">領先政黨・顏色越深開票越多</div>${rows}
       <div class="row"><span class="sw" style="background:${EMPTY};border:1px solid #ccc"></span>尚未開票</div>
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

  function renderDetail() {
    const box = document.getElementById("detail");
    const c = data.counties[selected];
    const r = rec(selected);
    if (!c || !r) { box.innerHTML = `<h3>${selected}</h3><div class="sub">尚無資料</div>`; return; }
    const t = total(r) || 1;
    const cand = sorted(r).map((x) => `
      <div class="cand"><div class="nm">${sw(x.party)}${x.no}號 ${x.name}<span class="muted">${x.party}</span>
        ${x.elected ? '<span class="won">★當選</span>' : ""}</div>
        <div class="vv">${fmt(x.votes)}　<b>${t > 1 ? pct(x.votes / t, 2) : "—"}</b></div>
        <div class="bar"><div style="width:${(x.votes / t) * 100}%;background:${party(x.party).c}"></div></div></div>`).join("");
    const rows = [...c.all].sort((a, b) => prog(b) - prog(a)).map((s) => {
      const l = sorted(s)[0];
      return `<tr class="${s.source === r.source ? "used" : ""}"><td>${s.source_label}${s.official ? "" : "（非官方）"}</td>
        <td>${pct(prog(s))}</td><td>${hm(s.data_time)}</td><td>${l && total(s) ? l.name : "—"}</td><td>${fmt(total(s))}</td></tr>`;
    }).join("");
    box.innerHTML = `<h3>${selected}長</h3>
      <div class="sub">開票 ${fmt(r.stations_counted)} / ${fmt(r.stations_total)} 所（${pct(prog(r))}）・${srcTag(r)}</div>
      ${cand}
      <table class="src"><thead><tr><th>來源比較</th><th>進度</th><th>資料時間</th><th>領先</th><th>總票數</th></tr></thead>
      <tbody>${rows}</tbody></table>`;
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

  function select(name) {
    selected = name;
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
