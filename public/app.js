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
  const OTHER = { c: "#8a8f98", s: "他" };
  const CONTEST = "#b07cd6";   // 拉鋸：各台領先者不同
  const EMPTY = "#3a4458";
  const party = (p) => PARTY[p] || OTHER;
  const norm = (n) => (n || "").replace(/台/g, "臺");
  // 同名的縣和市（新竹、嘉義）保留全名，其他去掉「市／縣」
  const short = (n) => n;   // 縣市名稱一律顯示全名（含「市／縣」）
  // 小縣市標籤位移，避免重疊（以像素計）
  const NUDGE = { "臺北市": [-8, -4], "新北市": [26, 30], "基隆市": [22, -8], "桃園市": [-6, 2], "新竹市": [-34, -2], "新竹縣": [12, 6],
    "嘉義市": [-34, -6], "嘉義縣": [30, 14], "連江縣": [0, 0] };
  const at = (d, dy = 0) => { const [x, y] = pathGen.centroid(d); const n = NUDGE[d.properties.name] || [0, 0]; return `translate(${x + n[0]},${y + n[1] + dy})`; };
  const fmt = d3.format(",");
  const pct = (x, d = 1) => (x * 100).toFixed(d) + "%";

  let mode = "best";
  let data = null;
  let selected = "臺北市";
  let opened = null;             // 點開（展開候選人得票數）的縣市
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
  // 得票率：交叉比對時顯示「最低～最高」範圍
  const shareTxt = (r, c, d = 1) => {
    const t = total(r);
    if (!t) return "—";
    if (r.estimate && c.share_min != null) {
      const a = pct(c.share_min, d), b = pct(c.share_max, d);
      return a === b ? a : `${a}～${b}`;
    }
    return pct(c.votes / t, d);
  };
  function fillFor(r) {
    if (!r || !r.stations_counted || !total(r)) return EMPTY;
    if (r.contested) return CONTEST;
    const lead = sorted(r)[0];
    const col = party(lead.party).c;
    if (lead.elected || prog(r) >= 1) return col;
    return d3.interpolateRgb("#4a5468", col)(0.55 + 0.45 * prog(r));
  }
  const srcTag = (r) => r
    ? (r.estimate
      ? `<span class="tag unoff" title="${(r.sources || []).join("、")}">估計・非官方・${r.source_label}${r.sources && r.sources.length > 1 ? "（" + r.sources.length + "台）" : ""}</span>`
      : `<span class="tag ${r.official ? "off" : "unoff"}">${r.official ? "官方" : "非官方・僅供參考"}・${r.source_label}</span>`)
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
  const gCam = svg.append("g");
  const gBase = gCam.append("g"), gMap = gCam.append("g"), gSel = gCam.append("g"), gLbl = gCam.append("g");
  let features = [], pathGen, W = 0, H = 0;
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
        .on("click", (ev, d) => select(d.properties.name, true));
      g.append("path").attr("class", "hatch").attr("d", pathGen).attr("fill", "url(#hatch)").attr("pointer-events", "none");
      gSel.append("path").attr("class", "selring").attr("filter", "url(#glow)").attr("pointer-events", "none");
      gLbl.selectAll("text.lbl").data(features).join("text").attr("class", "lbl").attr("dy", "0.35em")
        .attr("transform", (d) => at(d)).text((d) => short(d.properties.name));
      gLbl.selectAll("text.star").data(features).join("text").attr("class", "star").attr("dy", "0.35em")
        .attr("transform", (d) => at(d, -14));
      popFor = null;
      paintMap();
    };
    draw();
    window.addEventListener("resize", () => { clearTimeout(draw._t); draw._t = setTimeout(draw, 150); });
  });

  // 輪播：整張地圖不動，選到的縣市「浮起放大」並發光，其他縣市變暗
  let popFor = null;
  function popCounty() {
    const f = features.find((x) => x.properties.name === selected);
    const ring = gSel.select("path.selring");
    if (!f) { ring.attr("d", null); return; }
    const [[x0, y0], [x1, y1]] = pathGen.bounds(f);
    const [cx, cy] = pathGen.centroid(f);
    const k = Math.max(1.12, Math.min(2.2, 0.13 / Math.max((x1 - x0) / W, (y1 - y0) / H)));
    ring.attr("fill", fillFor(rec(selected)));
    if (popFor !== selected) {
      popFor = selected;
      ring.interrupt().attr("d", pathGen(f)).attr("transform", `translate(${cx},${cy}) scale(1) translate(${-cx},${-cy})`)
        .transition().duration(700).ease(d3.easeBackOut.overshoot(1.6))
        .attr("transform", `translate(${cx},${cy}) scale(${k}) translate(${-cx},${-cy})`);
      gLbl.selectAll("text.lbl").classed("big", (d) => d.properties.name === selected);
    }
  }

  function paintMap() {
    if (!features.length || !pathGen) return;
    gMap.selectAll("g.cty").each(function (d) {
      const name = d.properties.name, r = rec(name), g = d3.select(this);
      g.select("path.top").attr("fill", fillFor(r));
      g.select("path.hatch").attr("opacity", r && !r.official && r.stations_counted ? 1 : 0);
      const k = mode + name, c = r ? r.stations_counted : 0;
      if (prevCounted[k] !== undefined && prevCounted[k] !== c) {
        const t = g.select("path.top").node(); t.classList.remove("flash"); void t.getBBox(); t.classList.add("flash");
      }
      prevCounted[k] = c;
    });
    gLbl.selectAll("text.lbl").classed("onwhite", (d) => fillFor(rec(d.properties.name)).toLowerCase() === "#ffffff");
    gLbl.selectAll("text.star").text((d) => (sorted(rec(d.properties.name))[0] || {}).elected ? "★" : "");
    popCounty();
    gMap.selectAll("g.cty").classed("dim", (d) => d.properties.name !== selected);
  }

  function showTip(ev, name) {
    const r = rec(name);
    const box = document.querySelector(".mapwrap").getBoundingClientRect();
    let h = `<b>${name}</b><br>`;
    if (!r) h += "尚無資料";
    else {
      const t = total(r) || 1;
      h += `開票 ${pct(prog(r))}（${fmt(r.stations_counted)}/${fmt(r.stations_total)} 所）<br>`;
      if (r.contested) h += `<b style="color:#d9b8f0">拉鋸中：各台領先者不同</b><br>`;
      sorted(r).slice(0, 3).forEach((c) => {
        h += `${sw(c.party)} ${c.name} ${fmt(c.votes)}（${shareTxt(r, c)}）${c.elected ? " ★當選" : ""}<br>`;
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
       <div class="row"><span class="sw lg" style="background:${CONTEST}"></span>拉鋸（各台領先者不同）</div>
       <div class="row"><span class="hatch"></span>斜線＝電視台估計（非官方）</div>
       <div class="row">★ 中選會已標註當選</div>`;
  }
  legend();

  // ---------- 側欄 ----------
  function rowHTML(name) {
    const r = rec(name);
    if (!r) return `<div class="row-c" data-n="${name}"><div class="h"><span class="n">${name}</span><span class="p">無資料</span></div></div>`;
    const cs = sorted(r), t = total(r) || 1, lead = cs[0];
    const bar = cs.map((c) => `<span style="width:${(c.votes / t) * 100}%;background:${party(c.party).c}"></span>`).join("");
    const open = name === opened;
    const list = open ? `<div class="cands">${[...r.candidates].sort((a, b) => b.votes - a.votes || a.no - b.no).map((c) => `
        <div class="cr">${sw(c.party)}<span class="cn">${c.no}號 ${c.name}</span><span class="cp">${c.party}</span>
          ${c.elected ? '<span class="won">★當選</span>' : ""}<span class="cv">${fmt(c.votes)} 票</span><span class="cs">${t > 1 ? shareTxt(r, c, 2) : "—"}</span></div>`).join("")}
        <div class="cfoot">開票 ${fmt(r.stations_counted)} / ${fmt(r.stations_total)} 所・總票數 ${fmt(total(r))}・點一下收合</div></div>` : "";
    return `<div class="row-c ${name === selected ? "sel" : ""} ${open ? "open" : ""}" data-n="${name}" aria-expanded="${open}">
      <div class="h"><span class="n">${name}</span><span class="p">開票 ${pct(prog(r))}</span></div>
      <div class="lead">${r.contested ? `<span class="sw" style="background:${CONTEST}"></span><span>拉鋸中</span>` : `${sw(lead.party)}<span>${lead.name}・${party(lead.party).s}</span>`}
        ${lead.elected ? '<span class="won">★當選</span>' : ""}<span class="v">${t > 1 ? shareTxt(r, lead) : "—"}</span></div>
      <div class="share">${t > 1 ? bar : ""}</div>
      <div style="margin-top:5px">${srcTag(r)} <span class="p">${hm(r.data_time)}</span></div>${list}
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
        <div class="vv"><span class="num" data-from="${from}" data-to="${x.votes}">${fmt(from)}</span>　<b>${t > 1 ? shareTxt(r, x, 1) : "—"}</b></div>
        <div class="bar"><div data-w="${(x.votes / t) * 100}" style="width:${changed ? 0 : (x.votes / t) * 100}%;background:${party(x.party).c}"></div></div></div>`;
    }).join("");
    const rows = [...c.all].sort((a, b) => prog(b) - prog(a)).map((s) => {
      const l = sorted(s)[0];
      return `<tr class="${s.source === r.source ? "used" : ""}"><td>${s.source_label}${s.official ? "" : "（非官方）"}</td>
        <td>${pct(prog(s))}</td><td>${hm(s.data_time)}</td><td>${l && total(s) ? l.name : "—"}</td><td>${fmt(total(s))}</td></tr>`;
    }).join("");
    box.innerHTML = `<div class="${changed ? "slidein" : ""}"><h3>${selected}長 <span class="ap">${autoplay ? "輪播中" : ""}</span></h3>
      <div class="sub">開票 ${fmt(r.stations_counted)} / ${fmt(r.stations_total)} 所（${pct(prog(r))}）・${srcTag(r)}</div>
      ${r.estimate ? `<div class="estnote${r.contested ? " contest" : ""}">${r.contested ? "⚖ 拉鋸中：各電視台的領先者不同" : "電視台估計"}・票數為各台平均，得票率為各台最低～最高；中選會進度追上後自動改用官方數字</div>` : ""}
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
      <div class="ref-legend"><span>同意 ${fmt(ref.agree)}${v ? "（" + (ref.estimate && ref.agree_share_min != null && pct(ref.agree_share_min) !== pct(ref.agree_share_max) ? pct(ref.agree_share_min) + "～" + pct(ref.agree_share_max) : pct(ref.agree / v)) + "）" : ""}</span>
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
      el.innerHTML = `${mock}⚠ <b>非官方・僅供參考</b>：目前有 <b>${unoff.length}</b> 個縣市${refUnoff ? "及公投" : ""}是電視台估計（地圖斜線處，顯示多台範圍、不取單一台），${(() => { const n = Object.keys(data.counties).filter((k) => (rec(k) || {}).contested).length; return n ? `其中 <b>${n}</b> 個縣市各台領先者不同（拉鋸）。` : ""; })()}數字可能與最終結果不同。當選以中選會標註為準，正式結果以中央選舉委員會公告為準。`;
    } else {
      el.className = "notice";
      el.innerHTML = `${mock}本看板為非官方整理，僅供參考${mode === "official" ? "（目前只顯示中選會資料）" : ""}。正式結果以中央選舉委員會公告為準。`;
    }
  }

  function renderHeader() {
    document.getElementById("mockBadge").hidden = !data.mock;
    document.getElementById("mockBanner").hidden = !data.mock;
    document.getElementById("mockMark").hidden = !data.mock;
    const waiting = data.live && !Object.keys(data.counties).length;
    document.getElementById("liveBanner").hidden = !waiting;
    document.getElementById("clock").textContent = data.mock ? hm(data.sim_clock) + "（模擬）" : hm(data.generated_at);
    document.getElementById("updated").textContent = data.generated_at.slice(11, 19);
    const n = (data.national && data.national[mode]) || { stations_counted: 0, stations_total: 0 };
    const p = n.stations_total ? n.stations_counted / n.stations_total : 0;
    document.getElementById("natPct").textContent = pct(p);
    document.getElementById("natCount").textContent = `${fmt(n.stations_counted)} / ${fmt(n.stations_total)} 所`;
    document.getElementById("natBar").style.width = p * 100 + "%";
    // 政黨統計
    const won = {}, lead = {}; let contest = 0;
    Object.keys(data.counties).forEach((name) => {
      const r = rec(name), l = sorted(r)[0];
      if (!l || !total(r)) return;
      if (r.contested) { contest++; return; }
      (l.elected ? won : lead)[l.party] = ((l.elected ? won : lead)[l.party] || 0) + 1;
    });
    document.getElementById("tally").innerHTML = Object.keys(PARTY).map((pn) =>
      `<span class="t">${sw(pn)}${party(pn).s} 當選 <b>${won[pn] || 0}</b>・領先 ${lead[pn] || 0}</span>`).join("") +
      (contest ? `<span class="t"><span class="sw" style="background:${CONTEST}"></span>拉鋸 ${contest}</span>` : "");
    renderStats();
    document.getElementById("sources").innerHTML = (data.sources || []).map((s) =>
      `<span class="s ${s.error ? "err" : "ok"}" title="${s.error || ""}">${s.label}：${s.error ? "錯誤" : "正常"}・最後成功 ${hm(s.last_ok)}${s.last_ok ? s.last_ok.slice(16, 19) : ""}</span>`).join("");
  }

  // 來源速度與準確度評比
  function renderStats() {
    const el = document.getElementById("stats");
    const st = (data.source_stats || []).filter((x) => x.lead_pp != null);
    if (!st.length) { el.innerHTML = ""; return; }
    const fast = [...st].sort((a, b) => b.lead_pp - a.lead_pp)[0];
    const acc = st.filter((x) => x.diff_pp != null).sort((a, b) => a.diff_pp - b.diff_pp)[0];
    const lean = (l) => (l ? `${sw(l)}${party(l).s === "國" ? "偏藍" : party(l).s === "民" ? "偏綠" : "偏" + party(l).s}` : "—");
    const rows = st.map((x) => `<tr>
      <td>${x.label}${x === fast ? ' <span class="badge-s fast">最快</span>' : ""}${acc && x === acc ? ' <span class="badge-s acc">最準</span>' : ""}</td>
      <td>${lean(x.lean)}</td>
      <td>${x.lead_pp > 0 ? "+" : ""}${x.lead_pp} 個百分點</td>
      <td>${x.diff_pp == null ? "中選會開到 30% 後計算" : x.diff_pp + " 個百分點"}</td>
      <td>${x.agree || "—"}</td></tr>`).join("");
    el.innerHTML = `<h2 class="sh">來源速度與準確度（以中選會為基準）</h2>
      <table class="src stats-t"><thead><tr><th>來源</th><th>傾向</th><th>進度領先中選會</th><th>得票率平均誤差</th><th>領先者與中選會相同</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p class="muted" style="margin:4px 0 10px">速度＝各縣市開票進度平均比中選會多幾個百分點；準確＝中選會開到三成以上的縣市，各候選人得票率與中選會的平均差距（越小越準）。</p>`;
  }

  function renderAll() {
    if (!data) return;
    if (!data.counties[selected] && Object.keys(data.counties).length) selected = Object.keys(data.counties)[0];
    renderNotice(); renderHeader(); paintMap(); renderDetail(); renderReferendum(); renderLists();
  }

  // ---------- 輪播：自動輪流顯示各縣市 ----------
  const ROTATE_MS = 6000;
  // 輪播預設關閉（會讓畫面一直切換）；按「▶ 輪播」才開啟，並記住選擇
  let autoplay = false, rotIdx = -1, pauseUntil = 0;
  try { autoplay = localStorage.getItem("vote.autoplay") === "1"; } catch (e) {}
  function rotation() {
    if (!data) return [];
    const rest = Object.keys(data.counties).filter((n) => !SIX.includes(n));
    return [...SIX.filter((n) => data.counties[n]), ...rest];
  }
  setInterval(() => {
    if (!autoplay || !data || opened || Date.now() < pauseUntil) return;
    const list = rotation(); if (!list.length) return;
    rotIdx = (list.indexOf(selected) + 1) % list.length;
    selected = list[rotIdx];
    renderAll();      // 輪播只換地圖與上方詳細資料，不再捲動右側清單
  }, ROTATE_MS);
  const apBtn = document.getElementById("apBtn");
  const apLabel = () => (apBtn.textContent = autoplay ? "❚❚ 暫停輪播" : "▶ 輪播");
  apBtn.addEventListener("click", () => {
    autoplay = !autoplay; opened = null; pauseUntil = 0;
    try { localStorage.setItem("vote.autoplay", autoplay ? "1" : "0"); } catch (e) {}
    apLabel(); renderAll();
  });
  apLabel();

  // 點縣市：展開該縣市卡片的候選人得票數（再點一次卡片收合）；點地圖一律展開並捲到那張卡片
  function select(name, fromMap) {
    selected = name;
    opened = fromMap || opened !== name ? name : null;
    pauseUntil = Date.now() + 30000;     // 手動點選後 30 秒內不輪播（展開期間也不輪播）
    try { localStorage.setItem("vote.sel", name); } catch (e) {}
    renderAll();
    const card = document.querySelector(`.row-c[data-n="${name}"]`);
    if (card && opened) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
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
    if (d && d.live && !d.counties) {      // 已開票、但還沒有任何真實資料
      d.counties = {};
      d.national = d.national || {};
    }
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

  // ---------- 開票倒數計時 ----------
  const OPEN_AT = Date.parse((window.VOTE_CONFIG || {}).openAt || "2026-11-28T16:00:00+08:00");
  const two = (n) => String(n).padStart(2, "0");
  const hms = (ms) => { const t = Math.floor(Math.abs(ms) / 1000); return `${two(Math.floor(t / 3600))}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`; };
  function tickCountdown() {
    const d = OPEN_AT - Date.now();
    const box = document.getElementById("countdown");
    document.getElementById("cdLabel").textContent = d > 0 ? "距離開票" : "已開票";
    document.getElementById("cdTime").textContent = hms(d);
    box.classList.toggle("soon", d > 0 && d < 10 * 60 * 1000);
    box.classList.toggle("open", d <= 0);
    const b = document.getElementById("cdBanner"); if (b) b.textContent = d > 0 ? hms(d) : "已開票";
  }
  tickCountdown(); setInterval(tickCountdown, 1000);

  // 資料太久沒更新就警告
  setInterval(() => {
    if (!data) return;
    const age = (Date.now() - Date.parse(data.generated_at)) / 1000;
    const el = document.getElementById("updated");
    if (age > 90) el.innerHTML = `<span style="color:#ffb38a">${data.generated_at.slice(11, 19)}（已 ${Math.round(age / 60)} 分鐘未更新）</span>`;
  }, 5000);

  if (FB_URL) stream(); else poll("data/latest.json");
})();
