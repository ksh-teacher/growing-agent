// 성장형 라우팅 에이전트 - Cloudflare Worker
import Anthropic from "@anthropic-ai/sdk";
import { BaseModel, MODEL_ORDER, MODELS, PLUGINS, POLICY, bandOf } from "./config";
import { Store } from "./store";
import { HistoryItem, answer, buildPolicyTable, decide, proposeRule, route, similarCases } from "./brain";

export interface Env {
  DB: D1Database;
  ANTHROPIC_API_KEY?: string;
  CLASS_CODES?: string;
  ADMIN_CODE?: string;
  ALLOWED_ORIGINS?: string;
  DAILY_LIMIT_PER_CLASS?: string;
  PER_MINUTE_LIMIT_PER_TEAM?: string;
  MOCK_MODE?: string;
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,X-Class-Code,X-Team,X-Admin-Code",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

function json(data: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors } });
}

function isMock(env: Env): boolean {
  return env.MOCK_MODE === "1" || !env.ANTHROPIC_API_KEY;
}

function auth(req: Request, env: Env): { classCode: string; team: string } {
  const classCode = (req.headers.get("X-Class-Code") ?? "").trim();
  const codes = (env.CLASS_CODES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = codes.includes(classCode) || (isMock(env) && codes.length === 0 && classCode === "demo");
  if (!ok) throw new HttpError(401, "반 코드가 올바르지 않습니다.");
  let team = "";
  try {
    team = decodeURIComponent(req.headers.get("X-Team") ?? "").trim();
  } catch {
    team = "";
  }
  if (!team || team.length > 20) throw new HttpError(400, "팀 이름(별명)을 1~20자로 입력해 주세요.");
  return { classCode, team };
}

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "요청 형식이 올바르지 않습니다.");
  }
}

function cleanHistory(h: unknown): HistoryItem[] {
  if (!Array.isArray(h)) return [];
  const items = h
    .filter((x): x is HistoryItem => !!x && (x.role === "user" || x.role === "assistant") && typeof x.content === "string" && x.content.trim() !== "")
    .slice(-6)
    .map((x) => ({ role: x.role, content: x.content.slice(0, 4000) }));
  // 첫 메시지는 user여야 하고, 같은 역할이 연달아 오지 않게 정리한다.
  const out: HistoryItem[] = [];
  for (const it of items) {
    if (out.length === 0 && it.role !== "user") continue;
    if (out.length && out[out.length - 1].role === it.role) out[out.length - 1] = it;
    else out.push(it);
  }
  if (out.length && out[out.length - 1].role === "user") out.pop();
  return out;
}

const SOURCE_LABEL: Record<string, string> = {
  base: "기본 판단",
  cases: "과거 사례 참고",
  policy: "통계 정책",
  explore: "탐색(더 싼 모델 시험)",
  forced: "팀장 재배정",
  clone: "분신 배정",
};

// ---------------- /api/ask ----------------
interface AskBody {
  instruction?: string;
  history?: unknown;
  force_model?: BaseModel;
  clone_id?: number;
  parent_id?: number;
}

async function handleAsk(req: Request, env: Env, store: Store, team: string): Promise<unknown> {
  const b = await body<AskBody>(req);
  const instruction = (b.instruction ?? "").trim();
  if (!instruction || instruction.length > 2000) throw new HttpError(400, "지시는 1~2000자로 입력해 주세요.");

  const daily = Number(env.DAILY_LIMIT_PER_CLASS ?? "300");
  const perMin = Number(env.PER_MINUTE_LIMIT_PER_TEAM ?? "6");
  if ((await store.countToday()) >= daily) throw new HttpError(429, "오늘 우리 반의 질문 한도를 다 썼습니다. 내일 다시 해 주세요.");
  if ((await store.countTeamLastMinute(team)) >= perMin) throw new HttpError(429, "너무 빠르게 질문하고 있어요. 1분 뒤에 다시 해 주세요.");

  const client = isMock(env) ? null : new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const started = Date.now();
  const [rules, clones, cases, stats, fbCount] = await Promise.all([
    store.approvedRules(), store.approvedClones(), store.recentCases(), store.policyStats(), store.feedbackCount(),
  ]);
  const table = buildPolicyTable(stats);
  const history = cleanHistory(b.history);

  let category: string | null = null;
  let difficulty: number | null = null;
  let target: string;
  let cloneId: number | null = null;
  let source: string;
  let stage: number;
  let reason: string;
  let policyNote = "";
  let needsTools: string[] = [];
  let proposal: unknown = null;
  let routerCost = 0;
  let routerIn = 0;
  let routerOut = 0;
  let caseRefs: { instruction: string; target: string; kind: string; score: number }[] = [];
  const parent = b.parent_id ? await store.getRequest(b.parent_id) : null;

  if (b.force_model || b.clone_id) {
    // 팀장이 재배정했거나, 새로 승인한 분신에게 다시 맡기는 경우
    category = parent?.category ?? "기타";
    difficulty = parent?.difficulty ?? 3;
    stage = parent?.stage ?? 0;
    if (b.clone_id) {
      const c = clones.find((x) => x.id === b.clone_id);
      if (!c) throw new HttpError(400, "승인된 분신이 아닙니다.");
      target = "clone";
      cloneId = c.id;
      source = "clone";
      reason = `새로 승인한 분신 '${c.name}'에게 맡깁니다.`;
    } else {
      if (!MODEL_ORDER.includes(b.force_model!)) throw new HttpError(400, "알 수 없는 모델입니다.");
      target = b.force_model!;
      source = "forced";
      reason = `팀장이 ${MODELS[b.force_model!].label}로 다시 맡겼습니다.`;
    }
  } else {
    const sims = similarCases(instruction, cases);
    caseRefs = sims.map((s) => ({ instruction: s.instruction.slice(0, 60), target: s.target, kind: s.kind, score: Math.round(s.score * 100) / 100 }));
    const r = await route(client, instruction, clones, sims, table);
    routerCost = r.usage.cost;
    routerIn = r.usage.input;
    routerOut = r.usage.output;
    const d = decide(r.out, sims.length, fbCount, table);
    category = r.out.category;
    difficulty = r.out.difficulty;
    target = d.target;
    cloneId = r.out.target === "clone" ? r.out.clone_id : null;
    source = d.source;
    stage = d.stage;
    reason = r.out.reason;
    policyNote = d.note;
    needsTools = r.out.needs_tools;
    proposal = r.out.proposal;
  }

  let text = "";
  let sources: { title: string; url: string }[] = [];
  let usage = { input: 0, output: 0, cost: 0 };
  let proposedClone: unknown = null;

  if (target === "unable") {
    text = "";
  } else {
    const clone = cloneId ? clones.find((c) => c.id === cloneId) ?? null : null;
    const model: BaseModel = clone ? (clone.model as BaseModel) : (target as BaseModel);
    try {
      const a = await answer(client, model, instruction, history, rules, clone);
      text = a.text;
      sources = a.sources;
      usage = a.usage;
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new HttpError(502, "서버의 Anthropic API 키가 올바르지 않습니다. 선생님께 알려 주세요.");
      if (e instanceof Anthropic.RateLimitError) throw new HttpError(429, "Claude 사용량이 잠시 많습니다. 조금 뒤에 다시 해 주세요.");
      if (e instanceof Anthropic.APIError) throw new HttpError(502, `Claude 호출 오류(${e.status ?? "?"}). 잠시 뒤 다시 해 주세요.`);
      throw e;
    }
  }

  const latency = Date.now() - started;
  const totalCost = usage.cost + routerCost;
  const id = await store.insertRequest({
    team, instruction, category, difficulty, band: difficulty ? bandOf(difficulty) : null, target, clone_id: cloneId,
    source, stage, reason: policyNote ? `${reason} / ${policyNote}` : reason, parent_id: parent?.id ?? null, answer: text,
    input_tokens: usage.input + routerIn, output_tokens: usage.output + routerOut, cost_usd: totalCost, latency_ms: latency,
  });

  if (target === "unable" && proposal) {
    const p = proposal as { name: string; role: string; model: string; tools: string[]; instructions: string };
    const cid = await store.insertClone({ ...p, sourceRequestId: id });
    proposedClone = { id: cid, ...p, tools_label: p.tools.map((t) => PLUGINS[t as keyof typeof PLUGINS]?.label ?? t) };
  }

  const clone = cloneId ? clones.find((c) => c.id === cloneId) : null;
  return {
    id,
    decision: {
      target,
      model_label: clone ? `${clone.name} (${MODELS[clone.model as BaseModel].label})` : target === "unable" ? "처리 불가" : MODELS[target as BaseModel].label,
      category, difficulty, band: difficulty ? bandOf(difficulty) : null,
      source, source_label: SOURCE_LABEL[source] ?? source, stage, reason, policy_note: policyNote,
      needs_tools: needsTools, cases: caseRefs,
    },
    answer: text,
    sources,
    proposal: proposedClone,
    usage: { input: usage.input + routerIn, output: usage.output + routerOut, cost_usd: totalCost, router_cost_usd: routerCost },
    latency_ms: latency,
    mock: isMock(env),
  };
}

// ---------------- /api/feedback ----------------
async function handleFeedback(req: Request, env: Env, store: Store): Promise<unknown> {
  const b = await body<{ request_id?: number; kind?: string; note?: string }>(req);
  if (!b.request_id || !["up", "down", "escalate"].includes(b.kind ?? "")) throw new HttpError(400, "피드백 형식이 올바르지 않습니다.");
  const r = await store.getRequest(b.request_id);
  if (!r) throw new HttpError(404, "해당 기록을 찾을 수 없습니다.");
  const note = (b.note ?? "").trim().slice(0, 300) || null;
  await store.setFeedback(r.id, b.kind!, note);

  let rule: unknown = null;
  if (b.kind === "down" && note) {
    const client = isMock(env) ? null : new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    try {
      const p = await proposeRule(client, r.instruction, r.answer ?? "", note);
      const rid = await store.insertRule(p.rule, p.reason, r.id);
      rule = { id: rid, text: p.rule, reason: p.reason };
    } catch (e) {
      if (!(e instanceof Anthropic.APIError)) throw e;
    }
  }
  let next: BaseModel | null = null;
  if (b.kind === "escalate" && MODEL_ORDER.includes(r.target as BaseModel)) {
    const rank = MODELS[r.target as BaseModel].rank;
    next = rank < 2 ? MODEL_ORDER[rank + 1] : null;
  }
  return { ok: true, rule, next_model: next };
}

// ---------------- /api/stats ----------------
async function handleStats(env: Env, store: Store): Promise<unknown> {
  const [rows, stats, rules, clones] = await Promise.all([store.timeline(), store.policyStats(), store.listRules(), store.listClones()]);
  const table = buildPolicyTable(stats);
  const fb = rows.filter((r) => r.kind);
  const first = rows.filter((r) => r.parent_id === null && r.source !== "clone");
  const firstFb = first.filter((r) => r.kind);

  const rolling = (arr: number[], w: number) =>
    arr.map((_, i) => {
      const s = arr.slice(Math.max(0, i - w + 1), i + 1);
      return s.reduce((a, b) => a + b, 0) / s.length;
    });
  const hits: number[] = firstFb.map((r) => (r.kind === "up" ? 1 : 0));
  const hitSeries = rolling(hits, 10).map((v, i) => ({ n: i + 1, rate: Math.round(v * 1000) / 10 }));
  const costs = rows.map((r) => r.cost_usd);
  const costSeries = rolling(costs, 10).map((v, i) => ({ n: i + 1, cost: v }));

  const mix: Record<string, number> = { haiku: 0, sonnet: 0, opus: 0, clone: 0, unable: 0 };
  const sourceMix: Record<string, number> = {};
  for (const r of rows) {
    mix[r.target] = (mix[r.target] ?? 0) + 1;
    if (r.source) sourceMix[r.source] = (sourceMix[r.source] ?? 0) + 1;
  }
  const totalCost = costs.reduce((a, b) => a + b, 0);
  const classStage = table.some((t) => t.active && t.choice) ? 2 : fb.length >= POLICY.casesMinFeedback ? 1 : 0;
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

  return {
    mock: isMock(env),
    stage: classStage,
    totals: {
      requests: rows.length,
      feedback: fb.length,
      cost_usd: totalCost,
      avg_cost_usd: rows.length ? totalCost / rows.length : 0,
    },
    hit_rate: pct(hits.reduce((a, b) => a + b, 0), hits.length),
    escalate_rate: pct(firstFb.filter((r) => r.kind === "escalate").length, firstFb.length),
    unable_rate: pct(mix.unable, rows.length),
    hit_series: hitSeries,
    cost_series: costSeries,
    model_mix: mix,
    source_mix: sourceMix,
    source_labels: SOURCE_LABEL,
    rules: { approved: rules.filter((r) => r.status === "approved").length, proposed: rules.filter((r) => r.status === "proposed").length },
    clones: { approved: clones.filter((c) => c.status === "approved").length, proposed: clones.filter((c) => c.status === "proposed").length },
    policy: table,
    policy_config: POLICY,
  };
}

// ---------------- 라우터 ----------------
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "");

    try {
      if (path === "/api/health") {
        return json({ ok: true, mock: isMock(env), models: Object.values(MODELS).map((m) => m.label) }, 200, cors);
      }
      if (!path.startsWith("/api/")) return json({ error: "없는 주소입니다." }, 404, cors);

      const { classCode, team } = auth(req, env);
      const store = new Store(env.DB, classCode);

      if (path === "/api/ask" && req.method === "POST") return json(await handleAsk(req, env, store, team), 200, cors);
      if (path === "/api/feedback" && req.method === "POST") return json(await handleFeedback(req, env, store), 200, cors);
      if (path === "/api/stats" && req.method === "GET") return json(await handleStats(env, store), 200, cors);
      if (path === "/api/plugins" && req.method === "GET") return json(PLUGINS, 200, cors);
      if (path === "/api/rules" && req.method === "GET") return json(await store.listRules(), 200, cors);
      if (path === "/api/clones" && req.method === "GET") {
        const list = await store.listClones();
        return json(list.map((c) => ({ ...c, tools: JSON.parse(c.tools), model_label: MODELS[c.model as BaseModel]?.label ?? c.model })), 200, cors);
      }

      const m = path.match(/^\/api\/(rules|clones)\/(\d+)$/);
      if (m && req.method === "POST") {
        const b = await body<{ status?: string }>(req);
        if (!["approved", "rejected"].includes(b.status ?? "")) throw new HttpError(400, "상태는 approved 또는 rejected여야 합니다.");
        const id = Number(m[2]);
        const ok = m[1] === "rules" ? await store.setRuleStatus(id, b.status!) : await store.setCloneStatus(id, b.status!);
        if (!ok) throw new HttpError(404, "대상을 찾을 수 없습니다.");
        return json({ ok: true }, 200, cors);
      }

      if (path === "/api/admin/reset" && req.method === "POST") {
        if (!env.ADMIN_CODE || req.headers.get("X-Admin-Code") !== env.ADMIN_CODE) throw new HttpError(403, "관리 코드가 올바르지 않습니다.");
        await store.resetClass();
        return json({ ok: true }, 200, cors);
      }

      return json({ error: "없는 주소입니다." }, 404, cors);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status, cors);
      console.error(e);
      return json({ error: "서버 오류가 났습니다. 잠시 뒤 다시 해 주세요." }, 500, cors);
    }
  },
};
