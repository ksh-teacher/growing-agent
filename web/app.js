// 성장형 에이전트 - 화면 로직 (빌드 과정 없는 순수 JavaScript)
// 디자인: 성장 정원 (GSAP 애니메이션 + ECharts 차트)
(() => {
  "use strict";

  const MODEL_INFO = {
    haiku: { label: "Haiku 5.5", role: "빠르고 아주 저렴합니다. 인사, 짧은 사실 질문, 형식 바꾸기를 맡습니다.", price: "입력 $0.10 · 출력 $0.50 / 100만 토큰" },
    sonnet: { label: "Sonnet 5.5", role: "균형형입니다. 설명, 글쓰기, 요약, 쉬운 코딩을 맡습니다.", price: "입력 $2 · 출력 $10 / 100만 토큰" },
    opus: { label: "Opus 5.5", role: "가장 똑똑하고 비쌉니다. 여러 단계 추론, 기획·판단, 어려운 코딩을 맡습니다.", price: "입력 $4 · 출력 $20 / 100만 토큰" },
  };
  const COLOR = { haiku: "#5ee39a", sonnet: "#7cb4ff", opus: "#c39bff", clone: "#ffb86b", unable: "#8a9a90" };
  const ORDER = ["haiku", "sonnet", "opus"];
  const EXAMPLES = [
    "안녕! 반가워",
    "광합성을 중학생도 알게 설명해줘",
    "이 문장을 존댓말로 바꿔줘: 내일 부스 같이 하자",
    "축제 부스 운영 계획을 시간표와 역할 분담까지 짜줘",
    "내일 서울 날씨 알려줘",
  ];
  const STAGE = [
    { title: "0단계 · 맨손", desc: "아직 평가가 적어서 라우터(Haiku)가 기본 기준으로만 판단합니다. 답을 평가할수록 다음 단계로 자랍니다." },
    { title: "1단계 · 사례 참고", desc: "평가가 쌓여서, 비슷한 과거 지시와 그 평가를 참고해 판단합니다." },
    { title: "2단계 · 통계 정책", desc: "분류·난이도별 만족률 통계가 충분한 칸에서는, 만족률이 높은 가장 싼 모델을 기본으로 고릅니다." },
  ];
  const REDUCED = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const G = window.gsap && !REDUCED ? window.gsap : null; // 애니메이션 라이브러리 (없으면 정지 화면)
  const EC = window.echarts || null; // 차트 라이브러리

  // ---------- 저장 (이 브라우저 전용 편의 기능) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 실패해도 동작 */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* 무시 */ } },
  };
  const cfgDefault = (window.GA_CONFIG && window.GA_CONFIG.WORKER_URL) || "";
  let session = store.get("ga.session", null); // { server, classCode, team }
  const chatKey = () => `ga.chat.${session.classCode}.${session.team}`;
  const stageKey = () => `ga.stage.${session.classCode}`;
  let turns = [];

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const usd = (v) => (v >= 0.01 ? `$${v.toFixed(3)}` : `$${v.toFixed(4)}`);
  const saveChat = () => store.set(chatKey(), turns.slice(-40));

  // ---------- 서버 호출 ----------
  async function api(path, opts = {}) {
    const base = (session.server || "").replace(/\/+$/, "");
    if (!base) throw new Error("서버 주소가 설정되지 않았습니다. 설정에서 Worker 주소를 입력해 주세요.");
    let res;
    try {
      res = await fetch(base + path, {
        method: opts.method || "GET",
        headers: { "Content-Type": "application/json", "X-Class-Code": session.classCode, "X-Team": encodeURIComponent(session.team) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
    } catch {
      throw new Error("서버에 연결하지 못했습니다. 주소와 인터넷 연결을 확인해 주세요.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `서버 오류 (${res.status})`);
    return data;
  }

  // ---------- 간단한 마크다운 (제목, 목록, 표, 코드, 구분선) ----------
  function md(src) {
    const blocks = [];
    const text = esc(src).replace(/```[a-zA-Z0-9]*\n?([\s\S]*?)```/g, (_, code) => {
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
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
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
        if (!list || list.t !== t) { flushList(); list = { t, items: [] }; }
        list.items.push((ul || ol)[1]);
      } else {
        flushList();
        if (h) out.push(`<h4>${inline(h[1])}</h4>`);
        else if (/^\u0000\d+\u0000$/.test(line.trim())) out.push(line.trim());
        else if (line.trim() !== "") out.push(`<p>${inline(line)}</p>`);
      }
    }
    flush();
    return out.join("\n").replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
  }

  // ---------- 알림·축하 ----------
  let toastTimer = null;
  function toast(html, ms = 4500) {
    const t = $("#toast");
    t.innerHTML = html;
    t.hidden = false;
    if (G) G.fromTo(t, { y: 40, opacity: 0, scale: 0.9 }, { y: 0, opacity: 1, scale: 1, duration: 0.6, ease: "back.out(2)" });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (G) G.to(t, { opacity: 0, y: 20, duration: 0.3, onComplete: () => { t.hidden = true; } });
      else t.hidden = true;
    }, ms);
  }
  function sparkle(fromEl) {
    if (!G || !fromEl) return;
    const r = fromEl.getBoundingClientRect();
    if (!r.width) return;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    for (let i = 0; i < 26; i++) {
      const s = document.createElement("span");
      s.className = "spark";
      s.style.background = [COLOR.haiku, "#ffd166", COLOR.opus, COLOR.sonnet][i % 4];
      s.style.left = `${cx}px`;
      s.style.top = `${cy}px`;
      document.body.appendChild(s);
      const a = Math.random() * Math.PI * 2, d = 60 + Math.random() * 120;
      G.to(s, { x: Math.cos(a) * d, y: Math.sin(a) * d - 30, opacity: 0, scale: 0.4, duration: 1 + Math.random() * 0.6, ease: "power2.out", onComplete: () => s.remove() });
    }
  }

  // ---------- 입장 ----------
  function showLogin(msg = "") {
    $("#app").hidden = true;
    $("#login").hidden = false;
    $("#in-server").value = (session && session.server) || cfgDefault;
    $("#server-box").open = !cfgDefault;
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
  let currentTab = "chat";
  $$(".tabs button").forEach((b) =>
    b.addEventListener("click", () => {
      currentTab = b.dataset.tab;
      $$(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      $$(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${currentTab}`));
      if (currentTab === "growth") { if (lastStats) renderGrowth(lastStats, true); refreshStats(); }
      if (currentTab === "chat" && lastStats) resizeCharts();
      if (currentTab === "team") refreshTeam();
      if (currentTab === "approve") refreshApprovals();
      if (currentTab === "settings") refreshSettings();
    }),
  );

  // ---------- 지시하기 ----------
  EXAMPLES.forEach((x) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = x;
    b.addEventListener("click", () => { $("#instruction").value = x; $("#instruction").focus(); });
    $("#examples").appendChild(b);
  });

  const ta = $("#instruction");
  ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = `${Math.min(160, ta.scrollHeight)}px`; });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#composer").requestSubmit(); }
  });
  $("#composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return;
    ta.value = "";
    ta.style.height = "auto";
    ask({ instruction: text });
  });

  function historyForApi() {
    const h = [];
    for (const t of turns.slice(-3)) {
      if (t.result && t.result.answer) h.push({ role: "user", content: t.instruction }, { role: "assistant", content: t.result.answer });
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
    saveChat();
    renderChat(true);
    $("#send").disabled = false;
    refreshStats();
  }

  function renderChat(animateLast = false) {
    const chat = $("#chat");
    $$(".turn", chat).forEach((n) => n.remove());
    $("#chat-empty").hidden = turns.length > 0;
    turns.forEach((t, i) => chat.appendChild(renderTurn(t, i)));
    const last = chat.lastElementChild;
    if (last && last.classList.contains("turn")) {
      last.scrollIntoView({ block: "end", behavior: "smooth" });
      if (animateLast && G) G.from($(".agent", last), { y: 14, opacity: 0, duration: 0.5, ease: "power2.out" });
    }
  }

  const chip = (target, label) => `<span class="chip" style="--m:${COLOR[target] || COLOR.sonnet}">${esc(label)}</span>`;

  function flowHtml(d) {
    const mid = d.source === "forced" ? "팀장 재배정" : d.source === "clone" ? "분신 호출" : "라우터 · Haiku";
    const tgt = ["haiku", "sonnet", "opus", "clone", "unable"].includes(d.target) ? d.target : "sonnet";
    return `<div class="flow" style="--bm:${COLOR[tgt]}"><span class="node">지시</span><span class="beam"></span><span class="node">${mid}</span><span class="beam"></span><span class="node hot m-${tgt}">${esc(d.model_label)}</span></div>`;
  }

  function renderTurn(t, idx) {
    const el = $("#tpl-turn").content.firstElementChild.cloneNode(true);
    $(".bubble.me", el).textContent = t.instruction;
    const route = $(".route", el);
    const ans = $(".answer", el);
    const act = $(".actions", el);

    if (t.pending) {
      route.innerHTML = `<div class="flow" style="--bm:var(--leaf)"><span class="node">지시</span><span class="beam"></span><span class="node pulse">라우터 · Haiku</span><span class="beam"></span><span class="node">?</span></div>
        <div class="loading">메인 에이전트가 누구에게 맡길지 정하고 있어요…</div>`;
      ans.remove();
      act.remove();
      return el;
    }
    if (t.error) {
      route.innerHTML = `<p class="error">${esc(t.error)}</p>`;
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
    route.innerHTML = `
      ${flowHtml(d)}
      <div class="tags">
        ${d.category ? `<span class="tag">${esc(d.category)} · ${esc(d.band || "")}</span>` : ""}
        <span class="tag ${d.source === "cases" || d.source === "policy" ? "g" : ""}">${esc(d.source_label)}</span>
        <span class="tag meta">${usd(r.usage.cost_usd)} · ${(r.latency_ms / 1000).toFixed(1)}초</span>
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
      const msg = { up: "👍 만족으로 기록했어요. 나무에 잎이 자랐어요.", down: "👎 아쉬움으로 기록했어요.", escalate: "⬆ 더 높은 모델로 다시 맡겼어요." }[t.feedback];
      act.innerHTML = `<span class="done">${msg}${t.ruleMsg ? ` ${esc(t.ruleMsg)}` : ""}</span>`;
      return;
    }
    const canEscalate = ORDER.includes(d.target) && d.target !== "opus";
    act.innerHTML = `
      <button class="btn small" data-k="up">👍 만족</button>
      <button class="btn small" data-k="down">👎 아쉬움</button>
      ${canEscalate ? `<button class="btn small" data-k="escalate">⬆ 더 높은 모델로 다시</button>` : ""}`;
    act.querySelector('[data-k="up"]').addEventListener("click", (e) => sendFeedback(t, "up", "", e.currentTarget));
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

  async function sendFeedback(t, kind, note = "", btn = null) {
    try {
      const res = await api("/api/feedback", { method: "POST", body: { request_id: t.result.id, kind, note } });
      if (kind === "up") sparkle(btn);
      t.feedback = kind;
      if (res.rule) {
        t.ruleMsg = `규칙 후보가 생겼어요: "${res.rule.text}" → '규칙·승인' 탭에서 승인해 주세요.`;
        refreshApprovals();
        toast(`📜 <b>규칙 후보</b> ${esc(res.rule.text)}`);
      }
      saveChat();
      renderChat();
      refreshStats();
      if (kind === "escalate" && res.next_model) ask({ instruction: t.instruction, force_model: res.next_model, parent_id: t.result.id });
    } catch (err) {
      toast(`⚠️ ${esc(err.message)}`);
    }
  }

  function renderGap(act, t, r) {
    const p = r.proposal;
    const tools = r.decision.needs_tools || [];
    if (t.gapChoice) { act.innerHTML = `<span class="done">${esc(t.gapChoice)}</span>`; return; }
    act.className = "actions gap-card";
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
    if (btnClone) btnClone.addEventListener("click", async (e) => {
      try {
        await api(`/api/clones/${p.id}`, { method: "POST", body: { status: "approved" } });
        sparkle(e.currentTarget);
        toast(`🍊 <b>새 분신</b> '${esc(p.name)}'이(가) 나무에 열매로 열렸어요`);
        t.gapChoice = `분신 '${p.name}'을(를) 승인하고 일을 맡겼어요.`;
        saveChat();
        renderChat();
        refreshApprovals();
        ask({ instruction: t.instruction, clone_id: p.id, parent_id: r.id });
      } catch (err) { toast(`⚠️ ${esc(err.message)}`); }
    });
    act.querySelector('[data-g="plugin"]').addEventListener("click", () => {
      t.gapChoice = "선생님께 플러그인 추가를 요청하기로 했어요. (요청은 직접 말씀드려 주세요)";
      saveChat();
      renderChat();
    });
    act.querySelector('[data-g="skip"]').addEventListener("click", async () => {
      if (p) await api(`/api/clones/${p.id}`, { method: "POST", body: { status: "rejected" } }).catch(() => {});
      t.gapChoice = "이번 작업에서는 뺐어요.";
      saveChat();
      renderChat();
    });
  }

  // ---------- 나무 ----------
  // 잎 = 평가 수, 가지 = 규칙 수 + 단계, 열매 = 분신 수, 키 = 단계와 지시 수
  const NS = "http://www.w3.org/2000/svg";
  const treeState = {}; // svg id → 이전에 그린 개수
  function treeModel(s) {
    return {
      leaves: Math.min(90, s.totals.feedback * 5),
      branches: Math.min(10, 2 + s.rules.approved + s.stage * 2),
      fruits: Math.min(8, s.clones.approved),
      height: 70 + s.stage * 35 + Math.min(30, s.totals.requests),
      empty: s.totals.requests === 0,
    };
  }
  function drawTree(id, s, animate) {
    const svg = document.getElementById(id);
    if (!svg) return;
    const m = treeModel(s);
    const prev = treeState[id];
    const same = prev && JSON.stringify(prev) === JSON.stringify(m);
    if (same && !animate) return;
    treeState[id] = m;
    let seed = 11;
    const rand = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    const baseY = 236, cx = 200, topY = baseY - m.height;
    const parts = [];
    parts.push(`<defs><linearGradient id="${id}-tr" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#8b6b4a"/><stop offset="1" stop-color="#5a4330"/></linearGradient><radialGradient id="${id}-lf"><stop offset="0" stop-color="#b6f7d1"/><stop offset="1" stop-color="#2fbf71"/></radialGradient></defs>`);
    parts.push(`<ellipse cx="${cx}" cy="${baseY}" rx="120" ry="9" fill="rgba(94,227,154,.15)"/>`);
    parts.push(`<g class="canopy">`);
    parts.push(`<path class="br" d="M${cx} ${baseY} C${cx - 3} ${baseY - m.height * 0.45} ${cx + 4} ${baseY - m.height * 0.75} ${cx} ${topY}" fill="none" stroke="url(#${id}-tr)" stroke-width="12" stroke-linecap="round"/>`);
    const tips = [[cx, topY]];
    for (let i = 0; i < m.branches; i++) {
      const t = 0.4 + (i / Math.max(1, m.branches)) * 0.55;
      const sy = baseY - m.height * t;
      const dir = i % 2 ? 1 : -1;
      const len = 30 + rand() * 45 * (1 - t / 2);
      const ex = cx + dir * len, ey = sy - 16 - rand() * 22;
      parts.push(`<path class="br" d="M${cx} ${sy} Q${cx + dir * len * 0.55} ${sy - 3} ${ex.toFixed(1)} ${ey.toFixed(1)}" fill="none" stroke="url(#${id}-tr)" stroke-width="${(5 - t * 2.4).toFixed(1)}" stroke-linecap="round"/>`);
      tips.push([ex, ey]);
    }
    if (m.empty) parts.push(`<text x="${cx}" y="${topY - 6}" text-anchor="middle" font-size="26">🌱</text>`);
    for (let i = 0; i < m.leaves; i++) {
      const [tx, ty] = tips[i % tips.length];
      const lx = tx + (rand() - 0.5) * 64, ly = ty + (rand() - 0.5) * 44;
      parts.push(`<circle class="lf${prev && i >= prev.leaves ? " new" : ""}" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="${(5 + rand() * 6).toFixed(1)}" fill="url(#${id}-lf)" opacity="${(0.75 + rand() * 0.25).toFixed(2)}"/>`);
    }
    for (let i = 0; i < m.fruits; i++) {
      const [tx, ty] = tips[(i * 3 + 1) % tips.length];
      parts.push(`<circle class="fr${prev && i >= prev.fruits ? " new" : ""}" cx="${(tx + (rand() - 0.5) * 22).toFixed(1)}" cy="${(ty + 8).toFixed(1)}" r="7" fill="#ffd166" stroke="#fff3c4" stroke-width="2"/>`);
    }
    parts.push(`</g>`);
    svg.innerHTML = parts.join("");
    if (!G) return;
    const full = animate || !prev;
    const brs = $$(".br", svg);
    if (full) {
      brs.forEach((p) => { const L = p.getTotalLength(); p.style.strokeDasharray = L; p.style.strokeDashoffset = L; });
      const tl = G.timeline();
      tl.to(brs, { strokeDashoffset: 0, duration: 0.9, stagger: 0.08, ease: "power2.out" })
        .from($$(".lf", svg), { scale: 0, transformOrigin: "center", transformBox: "fill-box", duration: 0.45, stagger: 0.01, ease: "back.out(3)" }, "-=.3")
        .from($$(".fr", svg), { scale: 0, transformOrigin: "center", transformBox: "fill-box", duration: 0.6, stagger: 0.15, ease: "elastic.out(1,.4)" });
    } else {
      G.from($$(".new", svg), { scale: 0, transformOrigin: "center", transformBox: "fill-box", duration: 0.7, stagger: 0.05, ease: "back.out(3)" });
    }
  }

  // ---------- 차트 ----------
  const charts = {};
  function chartOf(id) {
    const el = document.getElementById(id);
    if (!EC || !el) return null;
    if (!charts[id]) charts[id] = EC.init(el, null, { renderer: "canvas" });
    return charts[id];
  }
  function resizeCharts() { Object.values(charts).forEach((c) => c.resize()); }
  addEventListener("resize", resizeCharts);
  const AX = { axisLine: { lineStyle: { color: "#2a4a38" } }, axisLabel: { color: "#9bb8a6" }, splitLine: { lineStyle: { color: "rgba(255,255,255,.06)" } } };
  function lineChart(id, vals, { color, max, fmt }) {
    const el = document.getElementById(id);
    if (!el) return;
    if (vals.length < 2) { if (charts[id]) { charts[id].dispose(); delete charts[id]; } el.innerHTML = `<div class="empty-chart">평가가 2건 이상 쌓이면 그래프가 나타납니다.</div>`; return; }
    if (!EC) { el.innerHTML = `<div class="empty-chart">최근 값: ${fmt(vals[vals.length - 1])}</div>`; return; }
    if (!charts[id]) el.innerHTML = "";
    chartOf(id).setOption({
      animationDuration: REDUCED ? 0 : 1400,
      grid: { left: 44, right: 12, top: 14, bottom: 24 },
      tooltip: { trigger: "axis", valueFormatter: fmt, backgroundColor: "rgba(8,30,18,.95)", borderColor: "#2a4a38", textStyle: { color: "#e9f7ee" } },
      xAxis: { type: "category", data: vals.map((_, i) => i + 1), ...AX, splitLine: { show: false } },
      yAxis: { type: "value", max, ...AX, axisLabel: { color: "#9bb8a6", formatter: (v) => fmt(v) } },
      series: [{
        type: "line", smooth: true, data: vals, symbolSize: 6,
        lineStyle: { width: 3, color, shadowBlur: 12, shadowColor: color },
        itemStyle: { color },
        areaStyle: { color: new EC.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: color + "66" }, { offset: 1, color: color + "00" }]) },
      }],
    }, true);
  }
  function barChart(id, items) {
    const el = document.getElementById(id);
    if (!el) return;
    if (!items.some((i) => i.n)) { if (charts[id]) { charts[id].dispose(); delete charts[id]; } el.innerHTML = `<div class="empty-chart">아직 기록이 없습니다.</div>`; return; }
    if (!EC) { el.innerHTML = `<div class="empty-chart">${items.map((i) => `${esc(i.label)} ${i.n}`).join(" · ")}</div>`; return; }
    if (!charts[id]) el.innerHTML = "";
    chartOf(id).setOption({
      animationDuration: REDUCED ? 0 : 1200,
      grid: { left: 86, right: 30, top: 6, bottom: 6 },
      tooltip: { backgroundColor: "rgba(8,30,18,.95)", borderColor: "#2a4a38", textStyle: { color: "#e9f7ee" } },
      xAxis: { type: "value", show: false },
      yAxis: { type: "category", inverse: true, data: items.map((i) => i.label), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: "#cfe5d7" } },
      series: [{
        type: "bar", barWidth: 14, data: items.map((i) => ({ value: i.n, itemStyle: { color: i.color, borderRadius: 7, shadowBlur: 10, shadowColor: i.color } })),
        label: { show: true, position: "right", color: "#9bb8a6" },
        showBackground: true, backgroundStyle: { color: "rgba(255,255,255,.05)", borderRadius: 7 },
      }],
    }, true);
  }

  // ---------- 숫자 올라가는 효과 ----------
  function countTo(el, value, format) {
    const prev = Number(el.dataset.v || 0);
    el.dataset.v = value;
    if (!G || prev === value) { el.textContent = format(value); return; }
    const o = { v: prev };
    G.to(o, { v: value, duration: 1.2, ease: "power3.out", onUpdate: () => { el.textContent = format(o.v); } });
  }
  function kpiHtml(items) {
    return items.map((k) => `<div class="kpi"><b data-k="${k.key}">–</b><span>${k.label}</span>${k.hint ? `<em>${esc(k.hint)}</em>` : ""}</div>`).join("");
  }

  // ---------- 성장 현황 ----------
  let lastStats = null;
  async function refreshStats() {
    try {
      const s = await api("/api/stats");
      const before = lastStats;
      lastStats = s;
      $("#mock-badge").hidden = !s.mock;
      renderMini(s, !before);
      if (currentTab === "growth") renderGrowth(s, false);
      checkStageUp(s);
    } catch { /* 현황은 조용히 실패 */ }
  }

  function checkStageUp(s) {
    const seen = store.get(stageKey(), null);
    if (seen !== null && s.stage > seen) {
      toast(`🎉 <b>레벨 업!</b> 우리 반 에이전트가 ${esc(STAGE[s.stage].title)}로 자랐어요`, 6000);
      sparkle(document.getElementById(currentTab === "growth" ? "tree-big" : "tree-mini"));
    }
    store.set(stageKey(), s.stage);
  }

  const pct = (v) => (v === null || v === undefined ? "–" : `${Math.round(v * 10) / 10}%`);

  function renderMini(s, first) {
    $("#mini-stage").textContent = STAGE[s.stage].title;
    $$("#mini-steps span").forEach((x, i) => x.classList.toggle("on", i <= s.stage));
    drawTree("tree-mini", s, first);
    if (!$("#mini-kpis").children.length) {
      $("#mini-kpis").innerHTML = kpiHtml([{ key: "req", label: "누적 지시" }, { key: "hit", label: "라우팅 적중률" }, { key: "clone", label: "분신" }]);
    }
    countTo($('#mini-kpis [data-k="req"]'), s.totals.requests, (v) => Math.round(v));
    countTo($('#mini-kpis [data-k="hit"]'), s.hit_rate ?? 0, (v) => (s.hit_rate === null ? "–" : pct(v)));
    countTo($('#mini-kpis [data-k="clone"]'), s.clones.approved, (v) => Math.round(v));
    lineChart("mini-chart", s.hit_series.map((p) => p.rate), { color: COLOR.haiku, max: 100, fmt: (v) => `${Math.round(v)}%` });
  }

  function renderGrowth(s, animateTree) {
    $("#stage-title").textContent = STAGE[s.stage].title;
    $("#stage-desc").textContent = STAGE[s.stage].desc;
    $$("#stage-list li").forEach((li) => {
      const n = Number(li.dataset.s);
      li.classList.toggle("on", n <= s.stage);
      li.classList.toggle("now", n === s.stage);
    });
    drawTree("tree-big", s, animateTree);
    if (!$("#kpis").children.length) {
      $("#kpis").innerHTML = kpiHtml([
        { key: "req", label: "누적 지시" }, { key: "hit", label: "라우팅 적중률" }, { key: "esc", label: "재배정률 (낮을수록 좋음)" },
        { key: "cost", label: "질문당 평균 비용" }, { key: "rule", label: "승인된 규칙" }, { key: "clone", label: "분신" },
      ]);
    }
    countTo($('#kpis [data-k="req"]'), s.totals.requests, (v) => Math.round(v));
    countTo($('#kpis [data-k="hit"]'), s.hit_rate ?? 0, (v) => (s.hit_rate === null ? "–" : pct(v)));
    countTo($('#kpis [data-k="esc"]'), s.escalate_rate ?? 0, (v) => (s.escalate_rate === null ? "–" : pct(v)));
    countTo($('#kpis [data-k="cost"]'), s.totals.avg_cost_usd, (v) => usd(v));
    countTo($('#kpis [data-k="rule"]'), s.rules.approved, (v) => Math.round(v));
    countTo($('#kpis [data-k="clone"]'), s.clones.approved, (v) => Math.round(v));
    lineChart("chart-hit", s.hit_series.map((p) => p.rate), { color: COLOR.haiku, max: 100, fmt: (v) => `${Math.round(v)}%` });
    lineChart("chart-cost", s.cost_series.map((p) => p.cost), { color: COLOR.sonnet, fmt: (v) => usd(v) });
    const mixLabels = { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus", clone: "분신", unable: "처리 불가" };
    barChart("chart-mix", Object.entries(s.model_mix).map(([k, n]) => ({ label: mixLabels[k] || k, n, color: COLOR[k] || COLOR.sonnet })));
    barChart("chart-source", Object.entries(s.source_mix).map(([k, n]) => ({ label: s.source_labels[k] || k, n, color: k === "policy" ? "#ffd166" : k === "cases" ? COLOR.haiku : "#6f8a7a" })));
    $("#pc-total").textContent = s.policy_config.policyKeyMinTotal;
    $("#pc-min").textContent = s.policy_config.policyMinSamples;
    $("#pc-rate").textContent = Math.round(s.policy_config.satisfyRate * 100);
    $("#policy-table").innerHTML = s.policy.length
      ? `<tr><th>분류</th><th>난이도</th>${ORDER.map((m) => `<th>${MODEL_INFO[m].label}</th>`).join("")}<th>정책</th></tr>` +
        s.policy.map((r) => `<tr><td>${esc(r.category)}</td><td>${esc(r.band)}</td>${ORDER.map((m) => {
          const c = r.models[m];
          return `<td class="${r.choice === m ? "on" : ""}">${c.total ? `${c.ups}/${c.total}` : "–"}</td>`;
        }).join("")}<td>${r.active && r.choice ? chip(r.choice, MODEL_INFO[r.choice].label) : `<span class="muted">모으는 중 (${r.total}/${s.policy_config.policyKeyMinTotal})</span>`}</td></tr>`).join("")
      : `<tr><td class="muted">아직 평가가 없습니다. 지시하고 👍·👎를 눌러 주세요.</td></tr>`;
    requestAnimationFrame(resizeCharts);
  }

  // ---------- 팀원 ----------
  async function refreshTeam() {
    $("#base-members").innerHTML =
      `<div class="member"><div class="name">🧭 메인 에이전트</div><div class="role">지시를 읽고 누구에게 맡길지 정합니다. 판단은 Haiku 5.5가 하고, 쌓인 기록과 통계로 보정합니다.</div><div class="meta2">라우터 비용: 지시당 약 $0.0003</div></div>` +
      ORDER.map((m) => `<div class="member"><div class="name"><span class="swatch" style="background:${COLOR[m]};color:${COLOR[m]}"></span>${MODEL_INFO[m].label}</div><div class="role">${MODEL_INFO[m].role}</div><div class="meta2">${MODEL_INFO[m].price}</div></div>`).join("");
    try {
      const [clones, plugins] = await Promise.all([api("/api/clones"), api("/api/plugins")]);
      const ok = clones.filter((c) => c.status === "approved");
      $("#clone-members").innerHTML = ok.length
        ? ok.map((c) => `<div class="member"><div class="name"><span class="swatch" style="background:${COLOR.clone};color:${COLOR.clone}"></span>${esc(c.name)}</div><div class="role">${esc(c.role)}</div><div class="meta2">${esc(c.model_label)} · 도구: ${esc(c.tools.map((t) => (plugins[t] ? plugins[t].label : t)).join(", "))} · 일한 횟수 ${c.uses ?? 0}</div></div>`).join("")
        : `<p class="muted">아직 분신이 없습니다. 지금 팀이 못 하는 일을 지시하면 분신 만들기를 제안합니다.</p>`;
      $("#plugins").innerHTML = Object.entries(plugins).map(([id, p]) => `<div class="member"><div class="name">🔌 ${esc(p.label)}</div><div class="role">${esc(p.description)}</div><div class="meta2">${esc(id)} · ${esc(p.costNote)}</div></div>`).join("");
    } catch (err) {
      $("#clone-members").innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }

  // ---------- 규칙·승인 ----------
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
            if (b.dataset.s === "approved") {
              sparkle(b);
              toast(b.dataset.type === "rules" ? "🌿 <b>규칙 승인</b> 나무에 가지가 하나 자랐어요" : "🍊 <b>분신 승인</b> 나무에 열매가 열렸어요");
            }
            refreshApprovals();
            refreshStats();
          } catch (err) { toast(`⚠️ ${esc(err.message)}`); b.disabled = false; }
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
