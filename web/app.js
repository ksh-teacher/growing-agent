// 성장형 에이전트 - 화면 로직 (빌드 과정 없는 순수 JavaScript)
(() => {
  "use strict";

  const MODEL_INFO = {
    haiku: { label: "Haiku 5.5", role: "빠르고 아주 저렴합니다. 인사, 짧은 사실 질문, 형식 바꾸기를 맡습니다.", price: "입력 $0.10 · 출력 $0.50 / 100만 토큰" },
    sonnet: { label: "Sonnet 5.5", role: "균형형입니다. 설명, 글쓰기, 요약, 쉬운 코딩을 맡습니다.", price: "입력 $2 · 출력 $10 / 100만 토큰" },
    opus: { label: "Opus 5.5", role: "가장 똑똑하고 비쌉니다. 여러 단계 추론, 기획·판단, 어려운 코딩을 맡습니다.", price: "입력 $4 · 출력 $20 / 100만 토큰" },
  };
  const ORDER = ["haiku", "sonnet", "opus"];
  const EXAMPLES = [
    "안녕! 반가워",
    "광합성을 중학생도 알게 설명해줘",
    "이 문장을 존댓말로 바꿔줘: 내일 부스 같이 하자",
    "축제 부스 운영 계획을 시간표와 역할 분담까지 짜줘",
    "오늘 서울 날씨 알려줘",
  ];
  const STAGE = [
    { title: "0단계 · 맨손", desc: "아직 기록이 없어서 라우터(Haiku)가 기본 기준으로만 판단합니다. 답을 평가할수록 다음 단계로 자랍니다." },
    { title: "1단계 · 사례 참고", desc: "평가가 쌓여서, 비슷한 과거 지시와 그 평가를 참고해 판단합니다." },
    { title: "2단계 · 통계 정책", desc: "분류·난이도별 만족률 통계가 충분한 칸에서는, 만족률이 높은 가장 싼 모델을 기본으로 고릅니다." },
  ];

  // ---------- 저장 (이 브라우저 전용 편의 기능) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 실패해도 동작 */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* 무시 */ } },
  };
  const cfgDefault = (window.GA_CONFIG && window.GA_CONFIG.WORKER_URL) || "";
  let session = store.get("ga.session", null); // { server, classCode, team }
  const chatKey = () => `ga.chat.${session.classCode}.${session.team}`;
  let turns = [];

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const usd = (v) => (v >= 0.01 ? `$${v.toFixed(3)}` : `$${v.toFixed(5)}`);

  // ---------- 서버 호출 ----------
  async function api(path, opts = {}) {
    const base = (session.server || "").replace(/\/+$/, "");
    if (!base) throw new Error("서버 주소가 설정되지 않았습니다. 설정에서 Worker 주소를 입력해 주세요.");
    let res;
    try {
      res = await fetch(base + path, {
        method: opts.method || "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Class-Code": session.classCode,
          "X-Team": encodeURIComponent(session.team),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
    } catch {
      throw new Error("서버에 연결하지 못했습니다. 주소와 인터넷 연결을 확인해 주세요.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `서버 오류 (${res.status})`);
    return data;
  }

  // ---------- 간단한 마크다운 ----------
  function md(src) {
    const blocks = [];
    let text = esc(src).replace(/```[a-zA-Z0-9]*\n?([\s\S]*?)```/g, (_, code) => {
      blocks.push(`<pre><code>${code}</code></pre>`);
      return `\u0000${blocks.length - 1}\u0000`;
    });
    const inline = (s) =>
      s.replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>");
    const out = [];
    let list = null;
    let table = null;
    const cells = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => inline(c.trim()));
    const flushTable = () => {
      if (!table) return;
      const [head, ...body] = table;
      out.push(`<div class="table-wrap"><table><thead><tr>${cells(head).map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${body
        .map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      table = null;
    };
    const flushList = () => { if (list) { out.push(`<${list.t}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.t}>`); list = null; } };
    const flush = () => { flushList(); flushTable(); };
    for (const line of text.split("\n")) {
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushList();
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue; // 표 구분선
        (table = table || []).push(line);
        continue;
      }
      flushTable();
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flush(); out.push("<hr>"); continue; }
      const ul = line.match(/^\s*[-*•]\s+(.*)/);
      const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
      const h = line.match(/^#{1,4}\s+(.*)/);
      if (ul || ol) {
        const t = ul ? "ul" : "ol";
        if (!list || list.t !== t) { flush(); list = { t, items: [] }; }
        list.items.push((ul || ol)[1]);
      } else {
        flush();
        if (h) out.push(`<h4>${inline(h[1])}</h4>`);
        else if (/^\u0000\d+\u0000$/.test(line.trim())) out.push(line.trim());
        else if (line.trim() === "") out.push("");
        else out.push(`<p>${inline(line)}</p>`);
      }
    }
    flush();
    return out.join("\n").replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
  }

  // ---------- 입장 ----------
  function showLogin(msg = "") {
    $("#app").hidden = true;
    $("#login").hidden = false;
    $("#in-server").value = (session && session.server) || cfgDefault;
    if (!cfgDefault) $("#server-box").open = true;
    $("#login-error").textContent = msg;
  }

  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const s = { server: $("#in-server").value.trim() || cfgDefault, classCode: $("#in-class").value.trim(), team: $("#in-team").value.trim() };
    session = s;
    const btn = $("#login-form button[type=submit]");
    btn.disabled = true;
    try {
      await api("/api/stats");
      store.set("ga.session", s);
      startApp();
    } catch (err) {
      $("#login-error").textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  function startApp() {
    $("#login").hidden = true;
    $("#app").hidden = false;
    $("#who").textContent = `${session.team} · ${session.classCode}`;
    turns = store.get(chatKey(), []);
    renderChat();
    refreshStats();
    refreshApprovals();
  }

  // ---------- 탭 ----------
  $$(".tabs button").forEach((b) =>
    b.addEventListener("click", () => {
      $$(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      $$(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${b.dataset.tab}`));
      const t = b.dataset.tab;
      if (t === "growth") refreshStats();
      if (t === "team") refreshTeam();
      if (t === "approve") refreshApprovals();
      if (t === "settings") refreshSettings();
    }),
  );

  // ---------- 지시하기 ----------
  const examplesEl = $("#examples");
  EXAMPLES.forEach((x) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = x;
    b.addEventListener("click", () => { $("#instruction").value = x; $("#instruction").focus(); });
    examplesEl.appendChild(b);
  });

  $("#instruction").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#composer").requestSubmit(); }
  });
  $("#composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("#instruction").value.trim();
    if (!text) return;
    $("#instruction").value = "";
    ask({ instruction: text });
  });

  function historyForApi() {
    const h = [];
    for (const t of turns.slice(-3)) {
      if (t.result && t.result.answer) { h.push({ role: "user", content: t.instruction }, { role: "assistant", content: t.result.answer }); }
    }
    return h;
  }

  async function ask(payload) {
    const turn = { instruction: payload.instruction, pending: true, result: null, feedback: null, extra: payload };
    turns.push(turn);
    renderChat();
    $("#send").disabled = true;
    try {
      turn.result = await api("/api/ask", { method: "POST", body: { ...payload, history: historyForApi() } });
      if (turn.result.mock) $("#mock-badge").hidden = false;
      if (turn.result.proposal) refreshApprovals();
    } catch (err) {
      turn.error = err.message;
    }
    turn.pending = false;
    store.set(chatKey(), turns.slice(-40));
    renderChat();
    $("#send").disabled = false;
    refreshStats();
  }

  function renderChat() {
    const chat = $("#chat");
    $$(".turn", chat).forEach((n) => n.remove());
    $("#chat-empty").hidden = turns.length > 0;
    turns.forEach((t, i) => chat.appendChild(renderTurn(t, i)));
    chat.lastElementChild && chat.lastElementChild.scrollIntoView({ block: "end", behavior: "smooth" });
  }

  function chip(target, label) {
    return `<span class="chip ${esc(target)}">${esc(label)}</span>`;
  }

  function renderTurn(t, idx) {
    const el = $("#tpl-turn").content.firstElementChild.cloneNode(true);
    $(".bubble.me", el).textContent = t.instruction;
    const dec = $(".decision", el);
    const ans = $(".answer", el);
    const act = $(".actions", el);

    if (t.pending) {
      dec.innerHTML = `<div class="loading"><span class="spinner"></span> 메인 에이전트가 누구에게 맡길지 정하고 있어요…</div>`;
      ans.remove();
      act.remove();
      return el;
    }
    if (t.error) {
      dec.innerHTML = `<span class="error">${esc(t.error)}</span>`;
      ans.remove();
      act.innerHTML = `<button class="btn small">다시 보내기</button>`;
      act.firstElementChild.addEventListener("click", () => { turns.splice(idx, 1); ask(t.extra || { instruction: t.instruction }); });
      return el;
    }

    const r = t.result;
    const d = r.decision;
    const cases = d.cases && d.cases.length
      ? `<details><summary>참고한 과거 사례 ${d.cases.length}건</summary><ul>${d.cases
          .map((c) => `<li>"${esc(c.instruction)}" → ${esc(c.target)} (${c.kind === "up" ? "만족" : c.kind === "escalate" ? "재배정" : "불만족"})</li>`)
          .join("")}</ul></details>`
      : "";
    dec.innerHTML = `
      <div class="head">
        <span>배정:</span> ${chip(d.target, d.model_label)}
        ${d.category ? `<span class="tag">${esc(d.category)} · ${esc(d.band || "")}</span>` : ""}
        <span class="tag src">${esc(d.source_label)}</span>
        <span class="meta">${usd(r.usage.cost_usd)} · ${(r.latency_ms / 1000).toFixed(1)}초</span>
      </div>
      <p class="reason">${esc(d.reason)}</p>
      ${d.policy_note ? `<p class="note">📊 ${esc(d.policy_note)}</p>` : ""}
      ${cases}`;

    if (d.target === "unable") {
      ans.remove();
      renderGap(act, t, r);
      return el;
    }

    ans.innerHTML = md(r.answer) +
      (r.sources && r.sources.length
        ? `<div class="sources">출처: ${r.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`).join(" · ")}</div>`
        : "");
    renderFeedback(act, t, r);
    return el;
  }

  function renderFeedback(act, t, r) {
    const d = r.decision;
    if (t.feedback) {
      const msg = { up: "👍 만족으로 기록했어요.", down: "👎 아쉬움으로 기록했어요.", escalate: "⬆ 더 높은 모델로 다시 맡겼어요." }[t.feedback];
      act.innerHTML = `<span class="done">${msg}${t.ruleMsg ? ` ${esc(t.ruleMsg)}` : ""}</span>`;
      return;
    }
    const canEscalate = ORDER.includes(d.target) && d.target !== "opus";
    act.innerHTML = `
      <button class="btn small" data-k="up">👍 만족</button>
      <button class="btn small" data-k="down">👎 아쉬움</button>
      ${canEscalate ? `<button class="btn small" data-k="escalate">⬆ 더 높은 모델로 다시</button>` : ""}`;
    act.querySelector('[data-k="up"]').addEventListener("click", () => sendFeedback(t, "up"));
    act.querySelector('[data-k="down"]').addEventListener("click", () => {
      act.innerHTML = `<div class="note-box"><input maxlength="300" placeholder="무엇이 아쉬웠나요? (적으면 규칙 후보가 만들어집니다)" /><button class="btn small primary">보내기</button></div>`;
      const input = act.querySelector("input");
      input.focus();
      const go = () => sendFeedback(t, "down", input.value.trim());
      act.querySelector("button").addEventListener("click", go);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) go(); });
    });
    const esc2 = act.querySelector('[data-k="escalate"]');
    if (esc2) esc2.addEventListener("click", () => sendFeedback(t, "escalate"));
  }

  async function sendFeedback(t, kind, note = "") {
    try {
      const res = await api("/api/feedback", { method: "POST", body: { request_id: t.result.id, kind, note } });
      t.feedback = kind;
      if (res.rule) { t.ruleMsg = `규칙 후보가 생겼어요: "${res.rule.text}" → '규칙과 승인' 탭에서 승인해 주세요.`; refreshApprovals(); }
      store.set(chatKey(), turns.slice(-40));
      renderChat();
      refreshStats();
      if (kind === "escalate" && res.next_model) ask({ instruction: t.instruction, force_model: res.next_model, parent_id: t.result.id });
    } catch (err) {
      alert(err.message);
    }
  }

  function renderGap(act, t, r) {
    const p = r.proposal;
    const tools = r.decision.needs_tools || [];
    if (t.gapChoice) {
      act.innerHTML = `<span class="done">${esc(t.gapChoice)}</span>`;
      return;
    }
    act.className = "gap-card";
    act.innerHTML = `
      <b>지금 팀으로는 이 일을 처리할 수 없어요. 어떻게 할까요?</b>
      ${p ? `<div class="opt rec"><b>★ 새 분신 만들기: ${esc(p.name)}</b>
        <span>${esc(p.role)} · ${esc(MODEL_INFO[p.model] ? MODEL_INFO[p.model].label : p.model)} · 도구: ${esc((p.tools_label || p.tools).join(", "))}</span>
        <span class="muted small">지침: ${esc(p.instructions)}</span>
        <div><button class="btn small primary" data-g="clone">분신 승인하고 맡기기</button></div></div>` : ""}
      <div class="opt"><b>플러그인 추가 요청</b><span class="muted small">${tools.length ? `필요한 도구: ${esc(tools.join(", "))}. ` : ""}선생님께 도구 추가를 요청합니다.</span>
        <div><button class="btn small" data-g="plugin">선생님께 요청하기로 하기</button></div></div>
      <div class="opt"><b>이번 작업에서 빼기</b><div><button class="btn small" data-g="skip">빼기</button></div></div>`;
    const btnClone = act.querySelector('[data-g="clone"]');
    if (btnClone) btnClone.addEventListener("click", async () => {
      try {
        await api(`/api/clones/${p.id}`, { method: "POST", body: { status: "approved" } });
        t.gapChoice = `분신 '${p.name}'을(를) 승인하고 일을 맡겼어요.`;
        store.set(chatKey(), turns.slice(-40));
        renderChat();
        refreshApprovals();
        ask({ instruction: t.instruction, clone_id: p.id, parent_id: r.id });
      } catch (err) { alert(err.message); }
    });
    act.querySelector('[data-g="plugin"]').addEventListener("click", () => {
      t.gapChoice = "선생님께 플러그인 추가를 요청하기로 했어요. (요청은 직접 말씀드려 주세요)";
      store.set(chatKey(), turns.slice(-40));
      renderChat();
    });
    act.querySelector('[data-g="skip"]').addEventListener("click", async () => {
      if (p) await api(`/api/clones/${p.id}`, { method: "POST", body: { status: "rejected" } }).catch(() => {});
      t.gapChoice = "이번 작업에서는 뺐어요.";
      store.set(chatKey(), turns.slice(-40));
      renderChat();
    });
  }

  // ---------- 성장 대시보드 ----------
  let lastStats = null;
  async function refreshStats() {
    try {
      const s = await api("/api/stats");
      lastStats = s;
      $("#mock-badge").hidden = !s.mock;
      $("#stage-badge").textContent = `${s.stage}단계`;
      renderGrowth(s);
    } catch { /* 대시보드는 조용히 실패 */ }
  }

  function renderGrowth(s) {
    $("#stage-title").textContent = STAGE[s.stage].title;
    $("#stage-desc").textContent = STAGE[s.stage].desc;
    $$(".stages li").forEach((li) => li.classList.toggle("on", Number(li.dataset.s) <= s.stage));
    drawTree(s);
    const pct = (v) => (v === null || v === undefined ? "–" : `${v}%`);
    const k = [
      ["누적 지시", s.totals.requests, `평가 ${s.totals.feedback}건`],
      ["라우팅 적중률", pct(s.hit_rate), "처음 배정에서 👍 받은 비율"],
      ["재배정률", pct(s.escalate_rate), "낮을수록 좋음"],
      ["질문당 평균 비용", usd(s.totals.avg_cost_usd), `누적 ${usd(s.totals.cost_usd)}`],
      ["승인된 규칙", s.rules.approved, s.rules.proposed ? `대기 ${s.rules.proposed}` : ""],
      ["분신", s.clones.approved, s.clones.proposed ? `대기 ${s.clones.proposed}` : ""],
    ];
    $("#kpis").innerHTML = k.map(([l, v, h]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${esc(v)}</div><div class="hint muted">${esc(h)}</div></div>`).join("");
    $("#chart-hit").innerHTML = lineChart(s.hit_series.map((p) => p.rate), { max: 100, suffix: "%", color: "var(--accent)" });
    $("#chart-cost").innerHTML = lineChart(s.cost_series.map((p) => p.cost), { color: "var(--sonnet)", money: true });
    const mixLabels = { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus", clone: "분신", unable: "처리 불가" };
    $("#chart-mix").innerHTML = bars(Object.entries(s.model_mix).map(([key, n]) => ({ label: mixLabels[key], n, color: `var(--${key})` })));
    $("#chart-source").innerHTML = bars(Object.entries(s.source_mix).map(([key, n]) => ({ label: s.source_labels[key] || key, n, color: "var(--accent)" })));
    $("#pc-total").textContent = s.policy_config.policyKeyMinTotal;
    $("#pc-min").textContent = s.policy_config.policyMinSamples;
    $("#pc-rate").textContent = Math.round(s.policy_config.satisfyRate * 100);
    const rows = s.policy;
    $("#policy-table").innerHTML = rows.length
      ? `<tr><th>분류</th><th>난이도</th>${ORDER.map((m) => `<th>${MODEL_INFO[m].label}</th>`).join("")}<th>정책</th></tr>` +
        rows.map((r) => `<tr><td>${esc(r.category)}</td><td>${esc(r.band)}</td>${ORDER.map((m) => {
          const c = r.models[m];
          return `<td class="${r.choice === m ? "on" : ""}">${c.total ? `${c.ups}/${c.total}` : "–"}</td>`;
        }).join("")}<td>${r.active && r.choice ? chip(r.choice, MODEL_INFO[r.choice].label) : `<span class="muted">모으는 중 (${r.total}/${s.policy_config.policyKeyMinTotal})</span>`}</td></tr>`).join("")
      : `<tr><td class="muted">아직 평가가 없습니다. 지시하고 👍·👎를 눌러 주세요.</td></tr>`;
  }

  function lineChart(vals, { max, suffix = "", color, money = false }) {
    if (vals.length < 2) return `<div class="empty-chart">기록이 2건 이상 쌓이면 그래프가 나타납니다.</div>`;
    const W = 320, H = 140, P = 24;
    const top = max ?? (Math.max(...vals) * 1.15 || 1);
    const x = (i) => P + (i * (W - P * 2)) / (vals.length - 1);
    const y = (v) => H - P - (v / top) * (H - P * 2);
    const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const last = vals[vals.length - 1];
    const fmt = (v) => (money ? usd(v) : `${Math.round(v)}${suffix}`);
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="추이 그래프">
      <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" stroke="var(--line)"/>
      <line x1="${P}" y1="${P}" x2="${W - P}" y2="${P}" stroke="var(--line)" stroke-dasharray="3 3"/>
      <text x="${P}" y="${P - 6}" font-size="10" fill="var(--muted)">${fmt(top)}</text>
      <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(vals.length - 1)}" cy="${y(last)}" r="4" fill="${color}"/>
      <text x="${W - P}" y="${Math.max(12, y(last) - 8)}" font-size="11" text-anchor="end" fill="var(--text)" font-weight="700">${fmt(last)}</text>
      <text x="${P}" y="${H - 6}" font-size="10" fill="var(--muted)">1</text>
      <text x="${W - P}" y="${H - 6}" font-size="10" text-anchor="end" fill="var(--muted)">${vals.length}건</text>
    </svg>`;
  }

  function bars(items) {
    const total = items.reduce((a, b) => a + b.n, 0);
    if (!total) return `<div class="empty-chart">아직 기록이 없습니다.</div>`;
    const max = Math.max(...items.map((i) => i.n));
    return `<div class="bars">${items.map((i) => `<div class="bar-row"><span>${esc(i.label)}</span><div class="bar-track"><div class="bar-fill" style="width:${(i.n / max) * 100}%;background:${i.color}"></div></div><span class="n">${i.n}</span></div>`).join("")}</div>`;
  }

  // 나무: 평가는 잎, 규칙은 가지, 분신은 열매, 단계는 키
  function drawTree(s) {
    const leaves = Math.min(70, s.totals.feedback);
    const branches = Math.min(10, 2 + s.rules.approved + s.stage * 2);
    const fruits = Math.min(8, s.clones.approved);
    const h = 60 + s.stage * 30 + Math.min(30, s.totals.requests);
    let rnd = 7;
    const rand = () => ((rnd = (rnd * 9301 + 49297) % 233280) / 233280);
    const baseY = 205, cx = 120, topY = baseY - h;
    let svg = `<ellipse cx="${cx}" cy="${baseY + 4}" rx="70" ry="8" fill="var(--surface-2)"/>`;
    svg += `<path d="M${cx - 6} ${baseY} Q${cx - 3} ${(baseY + topY) / 2} ${cx} ${topY} Q${cx + 3} ${(baseY + topY) / 2} ${cx + 6} ${baseY} Z" fill="#8a6a4a"/>`;
    const tips = [[cx, topY]];
    for (let i = 0; i < branches; i++) {
      const t = 0.35 + (i / Math.max(1, branches)) * 0.6;
      const sy = baseY - h * t;
      const dir = i % 2 ? 1 : -1;
      const len = 25 + rand() * 30 * (1 - t / 2);
      const ex = cx + dir * len, ey = sy - 12 - rand() * 18;
      svg += `<path d="M${cx} ${sy} Q${cx + dir * len * 0.5} ${sy - 4} ${ex} ${ey}" stroke="#8a6a4a" stroke-width="${3 - t * 1.5}" fill="none" stroke-linecap="round"/>`;
      tips.push([ex, ey]);
    }
    if (s.totals.requests === 0) svg += `<text x="${cx}" y="${topY - 8}" text-anchor="middle" font-size="22">🌱</text>`;
    for (let i = 0; i < leaves; i++) {
      const [tx, ty] = tips[i % tips.length];
      const lx = tx + (rand() - 0.5) * 34, ly = ty + (rand() - 0.5) * 26;
      svg += `<ellipse cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" rx="5" ry="3.2" transform="rotate(${Math.round(rand() * 180)} ${lx.toFixed(1)} ${ly.toFixed(1)})" fill="var(--haiku)" opacity="${0.55 + rand() * 0.4}"/>`;
    }
    for (let i = 0; i < fruits; i++) {
      const [tx, ty] = tips[(i * 3 + 1) % tips.length];
      svg += `<circle cx="${(tx + (rand() - 0.5) * 16).toFixed(1)}" cy="${(ty + 6).toFixed(1)}" r="5" fill="var(--clone)"/>`;
    }
    $("#tree").innerHTML = svg;
  }

  // ---------- 팀원 명부 ----------
  async function refreshTeam() {
    $("#base-members").innerHTML =
      `<div class="member"><div class="name">🧭 메인 에이전트</div><div class="role">지시를 읽고 누구에게 맡길지 정합니다. 판단은 Haiku 5.5가 하고, 쌓인 기록과 통계로 보정합니다.</div><div class="meta2">라우터 비용: 지시당 약 $0.0005</div></div>` +
      ORDER.map((m) => `<div class="member"><div class="name"><span class="swatch" style="background:var(--${m})"></span>${MODEL_INFO[m].label}</div><div class="role">${MODEL_INFO[m].role}</div><div class="meta2">${MODEL_INFO[m].price}</div></div>`).join("");
    try {
      const [clones, plugins] = await Promise.all([api("/api/clones"), api("/api/plugins")]);
      const ok = clones.filter((c) => c.status === "approved");
      $("#clone-members").innerHTML = ok.length
        ? ok.map((c) => `<div class="member"><div class="name"><span class="swatch" style="background:var(--clone)"></span>${esc(c.name)}</div><div class="role">${esc(c.role)}</div><div class="meta2">${esc(c.model_label)} · 도구: ${esc(c.tools.map((t) => (plugins[t] ? plugins[t].label : t)).join(", "))} · 일한 횟수 ${c.uses ?? 0}</div></div>`).join("")
        : `<p class="muted">아직 분신이 없습니다. 지금 팀이 못 하는 일을 지시하면 분신 만들기를 제안합니다.</p>`;
      $("#plugins").innerHTML = Object.entries(plugins).map(([id, p]) => `<div class="member"><div class="name">🔌 ${esc(p.label)}</div><div class="role">${esc(p.description)}</div><div class="meta2">${esc(id)} · ${esc(p.costNote)}</div></div>`).join("");
    } catch (err) {
      $("#clone-members").innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }

  // ---------- 규칙과 승인 ----------
  async function refreshApprovals() {
    try {
      const [rules, clones] = await Promise.all([api("/api/rules"), api("/api/clones")]);
      const pr = rules.filter((r) => r.status === "proposed");
      const pc = clones.filter((c) => c.status === "proposed");
      $("#pending-dot").hidden = pr.length + pc.length === 0;
      const items = [
        ...pc.map((c) => `<div class="pending-item"><span class="kind">분신 제안</span><b>${esc(c.name)}</b><span>${esc(c.role)} · ${esc(c.model_label)} · 도구: ${esc(c.tools.join(", "))}</span><span class="muted small">지침: ${esc(c.instructions)}</span><div class="row"><button class="btn small primary" data-type="clones" data-id="${c.id}" data-s="approved">승인</button><button class="btn small" data-type="clones" data-id="${c.id}" data-s="rejected">보류</button></div></div>`),
        ...pr.map((r) => `<div class="pending-item"><span class="kind">규칙 후보</span><b>${esc(r.text)}</b><span class="muted small">${esc(r.reason || "")}</span><div class="row"><button class="btn small primary" data-type="rules" data-id="${r.id}" data-s="approved">승인</button><button class="btn small" data-type="rules" data-id="${r.id}" data-s="rejected">보류</button></div></div>`),
      ];
      $("#pending").innerHTML = items.length ? items.join("") : `<p class="muted">승인을 기다리는 것이 없습니다.</p>`;
      const ar = rules.filter((r) => r.status === "approved");
      $("#rules-approved").innerHTML = ar.length ? ar.map((r) => `<li>${esc(r.text)}</li>`).join("") : `<li class="muted">아직 없습니다. 👎를 누르고 아쉬운 점을 적으면 규칙 후보가 만들어집니다.</li>`;
      const rej = [...rules.filter((r) => r.status === "rejected").map((r) => `규칙: ${r.text}`), ...clones.filter((c) => c.status === "rejected").map((c) => `분신: ${c.name}`)];
      $("#rejected").innerHTML = rej.length ? rej.map((x) => `<li>${esc(x)}</li>`).join("") : `<li>없음</li>`;
      $$("#pending button").forEach((b) =>
        b.addEventListener("click", async () => {
          b.disabled = true;
          try {
            await api(`/api/${b.dataset.type}/${b.dataset.id}`, { method: "POST", body: { status: b.dataset.s } });
            refreshApprovals();
            refreshStats();
          } catch (err) { alert(err.message); b.disabled = false; }
        }),
      );
    } catch { /* 조용히 실패 */ }
  }

  // ---------- 설정 ----------
  async function refreshSettings() {
    $("#set-server").textContent = session.server || "(없음)";
    $("#set-class").textContent = session.classCode;
    $("#set-team").textContent = session.team;
    $("#set-health").textContent = "확인 중…";
    try {
      const res = await fetch(session.server.replace(/\/+$/, "") + "/api/health");
      const h = await res.json();
      $("#set-health").textContent = h.ok ? `연결됨 · ${h.mock ? "모의 모드 (Claude를 부르지 않음)" : "Claude 연결"} · ${h.models.join(", ")}` : "응답 이상";
    } catch {
      $("#set-health").textContent = "연결 실패";
    }
  }
  $("#btn-clear-chat").addEventListener("click", () => {
    if (!confirm("이 기기에 저장된 대화를 지울까요? (서버의 성장 기록은 그대로입니다)")) return;
    turns = [];
    store.del(chatKey());
    renderChat();
  });
  $("#btn-logout").addEventListener("click", () => {
    store.del("ga.session");
    session = null;
    showLogin();
  });

  // ---------- 시작 ----------
  if (session && session.server && session.classCode && session.team) startApp();
  else showLogin();
})();
