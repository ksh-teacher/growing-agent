// 메인 에이전트의 판단: 라우팅, 성장 정책, 답변, 규칙 제안
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import {
  BaseModel, CATEGORIES, MODEL_ORDER, MODELS, PLUGINS, PluginId, POLICY, ROUTER_MODEL, bandOf, costUsd,
} from "./config";
import type { CaseRow, CloneRow, StatRow } from "./store";

const PLUGIN_IDS = ["web_search", "web_fetch", "code_execution"] as const;

export const RouterSchema = z.object({
  category: z.enum(CATEGORIES),
  difficulty: z.number().int(),
  target: z.enum(["haiku", "sonnet", "opus", "clone", "unable"]),
  clone_id: z.number().int().nullable(),
  needs_tools: z.array(z.enum(PLUGIN_IDS)),
  reason: z.string(),
  proposal: z
    .object({
      name: z.string(),
      role: z.string(),
      model: z.enum(["sonnet", "opus"]),
      tools: z.array(z.enum(PLUGIN_IDS)),
      instructions: z.string(),
    })
    .nullable(),
});
export type RouterOut = z.infer<typeof RouterSchema>;

export interface Usage {
  input: number;
  output: number;
  cost: number;
}

// ---------- 과거 사례 찾기 (글자 2개씩 묶어 겹치는 정도로 비교) ----------
function bigrams(s: string): Set<string> {
  const t = s.replace(/\s+/g, "").toLowerCase();
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

export function similarCases(instruction: string, cases: CaseRow[], k = POLICY.similarCases): (CaseRow & { score: number })[] {
  const a = bigrams(instruction);
  if (a.size === 0) return [];
  return cases
    .map((c) => {
      const b = bigrams(c.instruction);
      let inter = 0;
      for (const x of a) if (b.has(x)) inter++;
      const union = a.size + b.size - inter;
      return { ...c, score: union ? inter / union : 0 };
    })
    .filter((c) => c.score >= 0.12)
    .sort((x, y) => y.score - x.score)
    .slice(0, k);
}

// ---------- 통계 정책 ----------
export interface PolicyCell {
  category: string;
  band: string;
  total: number;
  models: Record<BaseModel, { ups: number; total: number }>;
  choice: BaseModel | null;
  active: boolean;
}

export function buildPolicyTable(stats: StatRow[]): PolicyCell[] {
  const map = new Map<string, PolicyCell>();
  for (const s of stats) {
    const key = `${s.category}|${s.band}`;
    let cell = map.get(key);
    if (!cell) {
      cell = {
        category: s.category, band: s.band, total: 0, choice: null, active: false,
        models: { haiku: { ups: 0, total: 0 }, sonnet: { ups: 0, total: 0 }, opus: { ups: 0, total: 0 } },
      };
      map.set(key, cell);
    }
    const m = s.target as BaseModel;
    cell.models[m] = { ups: s.ups, total: s.total };
    cell.total += s.total;
  }
  for (const cell of map.values()) {
    cell.active = cell.total >= POLICY.policyKeyMinTotal;
    for (const m of MODEL_ORDER) {
      const r = cell.models[m];
      if (r.total >= POLICY.policyMinSamples && r.ups / r.total >= POLICY.satisfyRate) {
        cell.choice = m;
        break;
      }
    }
  }
  return [...map.values()].sort((a, b) => b.total - a.total);
}

export interface Decision {
  target: "haiku" | "sonnet" | "opus" | "clone" | "unable";
  source: "base" | "cases" | "policy" | "explore";
  stage: 0 | 1 | 2;
  note: string;
}

export function decide(r: RouterOut, cases: number, feedbackCount: number, table: PolicyCell[]): Decision {
  const baseStage: 0 | 1 = feedbackCount >= POLICY.casesMinFeedback ? 1 : 0;
  if (r.target === "clone" || r.target === "unable") {
    return { target: r.target, source: cases > 0 ? "cases" : "base", stage: baseStage, note: "" };
  }
  const cell = table.find((c) => c.category === r.category && c.band === bandOf(r.difficulty));
  if (cell && cell.active && cell.choice) {
    const policy = cell.choice;
    const rank = MODELS[policy].rank;
    if (rank > 0 && Math.random() < POLICY.exploreRate) {
      const cheaper = MODEL_ORDER[rank - 1];
      return {
        target: cheaper, source: "explore", stage: 2,
        note: `통계상 ${MODELS[policy].label}면 충분하지만, 더 아낄 수 있는지 ${MODELS[cheaper].label}로 시험해 봅니다.`,
      };
    }
    const changed = policy !== r.target;
    const ups = cell.models[policy];
    return {
      target: policy, source: "policy", stage: 2,
      note: `'${r.category}·${cell.band}' 기록 ${cell.total}건에서 ${MODELS[policy].label} 만족률 ${Math.round((ups.ups / ups.total) * 100)}%` +
        (changed ? ` → 라우터 판단(${MODELS[r.target].label}) 대신 통계를 따릅니다.` : " → 라우터 판단과 같습니다."),
    };
  }
  return { target: r.target, source: cases > 0 ? "cases" : "base", stage: baseStage, note: "" };
}

// ---------- 라우터 ----------
function routerSystem(clones: CloneRow[], cases: (CaseRow & { score: number })[], table: PolicyCell[]): string {
  const cloneLines = clones.length
    ? clones.map((c) => `- clone_id=${c.id} '${c.name}': ${c.role} (도구: ${JSON.parse(c.tools).join(", ") || "없음"})`).join("\n")
    : "- (아직 없음)";
  const caseLines = cases.length
    ? cases
        .map((c) => {
          const fb = c.kind === "up" ? "만족" : c.kind === "escalate" ? "부족해서 재배정" : "불만족";
          return `- "${c.instruction.slice(0, 80)}" → ${c.target}${c.clone_id ? `#${c.clone_id}` : ""} (${c.category}·${c.band}) : ${fb}`;
        })
        .join("\n")
    : "- (아직 없음: 기본 기준으로 판단하세요)";
  const statLines = table
    .slice(0, 8)
    .map((t) => `- ${t.category}·${t.band}: ` + MODEL_ORDER.map((m) => `${m} ${t.models[m].ups}/${t.models[m].total}`).join(", "))
    .join("\n") || "- (아직 없음)";

  return `당신은 '성장형 에이전트'의 라우터입니다. 고등학생 팀장의 지시를 읽고 어느 팀원이 처리할지 정합니다.

## 팀원
- haiku: 빠르고 아주 저렴. 인사, 짧은 사실 질문, 형식 바꾸기, 짧은 요약.
- sonnet: 균형형. 개념 설명, 글쓰기, 긴 요약, 쉬운 코딩, 일반적인 조언.
- opus: 최고 성능, 가장 비쌈. 여러 단계 추론, 기획·전략 판단, 어려운 코딩·수학, 긴 글 구조 설계.
충분히 잘할 수 있는 팀원 중 가장 저렴한 팀원을 고르세요.

## 승인된 분신 (도구를 가진 전문 팀원)
${cloneLines}
지시가 어떤 분신의 맡은 일과 맞으면 target="clone", clone_id에 그 번호를 쓰세요.

## 처리할 수 없는 일
- 최신·실시간 정보(오늘 날씨, 최근 뉴스, 현재 가격 등), 특정 웹 페이지 읽기, 실제 코드 실행이 필요한 정확한 계산·그래프는 도구가 필요합니다. 맞는 분신이 없으면 target="unable"로 하고 proposal에 새 분신을 제안하세요. 분신 도구는 web_search, web_fetch, code_execution 중에서만 고릅니다. proposal.instructions에는 그 분신이 지킬 지침을 3문장 이내로 씁니다.
- Claude가 아예 할 수 없는 일(이미지·영상·음악 만들기, 메시지 보내기, 결제, 기기 조작 등)은 target="unable", proposal=null로 하고 reason에 이유를 씁니다.
- 그 밖의 경우 proposal=null, clone_id=null.

## 과거 사례 (비슷한 지시와 결과. 판단에 참고하세요)
${caseLines}

## 분류·난이도별 모델 만족 기록 (만족/평가)
${statLines}

## 출력
- category: 지시의 분류
- difficulty: 1(아주 쉬움) ~ 5(아주 어려움)
- needs_tools: 필요한 도구 (없으면 빈 배열)
- reason: 팀장이 읽을 한국어 한 문장. 과거 사례를 참고했다면 그 점을 언급하세요.`;
}

function mockRoute(instruction: string, clones: CloneRow[]): RouterOut {
  const t = instruction;
  const needsSearch = /(오늘|최신|뉴스|날씨|현재|요즘|실시간|가격)/.test(t);
  const needsCode = /(그래프|차트|시뮬레이션|코드 실행)/.test(t);
  const impossible = /(그림 그려|이미지 만들|영상 만들|노래 만들|작곡)/.test(t);
  if (impossible) {
    return { category: "기타", difficulty: 3, target: "unable", clone_id: null, needs_tools: [], reason: "이미지·영상·음악 만들기는 Claude가 할 수 없는 일입니다.", proposal: null };
  }
  if (needsSearch || needsCode) {
    const tool: PluginId = needsSearch ? "web_search" : "code_execution";
    const clone = clones.find((c) => (JSON.parse(c.tools) as string[]).includes(tool));
    if (clone) {
      return { category: needsSearch ? "최신정보" : "계산", difficulty: 3, target: "clone", clone_id: clone.id, needs_tools: [tool], reason: `${PLUGINS[tool].label}이 필요해서 분신 '${clone.name}'에게 맡깁니다.`, proposal: null };
    }
    return {
      category: needsSearch ? "최신정보" : "계산", difficulty: 3, target: "unable", clone_id: null, needs_tools: [tool],
      reason: `${PLUGINS[tool].label}이 필요한데 지금 팀에는 이 도구를 가진 팀원이 없습니다.`,
      proposal: needsSearch
        ? { name: "검색 담당", role: "최신 정보를 웹에서 찾아 출처와 함께 정리", model: "sonnet", tools: ["web_search"], instructions: "검색 결과의 출처를 함께 적는다. 확인되지 않은 내용은 추측이라고 밝힌다." }
        : { name: "계산 담당", role: "코드를 실행해 정확한 계산과 그래프를 만든다", model: "sonnet", tools: ["code_execution"], instructions: "계산 과정을 짧게 설명한다. 결과 숫자를 표로 정리한다." },
    };
  }
  const hard = /(기획|전략|계획서|프로그램|코드|증명|분석|설계)/.test(t);
  const len = t.length;
  if (hard || len > 80) return { category: hard ? "기획·판단" : "설명", difficulty: 4, target: "opus", clone_id: null, needs_tools: [], reason: "여러 단계로 생각해야 하는 일이라 가장 성능이 높은 Opus에게 맡깁니다.", proposal: null };
  if (len > 25) return { category: /(요약|정리)/.test(t) ? "요약" : "설명", difficulty: 3, target: "sonnet", clone_id: null, needs_tools: [], reason: "설명이 필요한 보통 난이도의 일이라 Sonnet에게 맡깁니다.", proposal: null };
  return { category: /(안녕|고마|반가)/.test(t) ? "인사·잡담" : "사실 질문", difficulty: 1, target: "haiku", clone_id: null, needs_tools: [], reason: "짧고 간단한 일이라 빠르고 저렴한 Haiku에게 맡깁니다.", proposal: null };
}

export async function route(
  client: Anthropic | null,
  instruction: string,
  clones: CloneRow[],
  cases: (CaseRow & { score: number })[],
  table: PolicyCell[],
): Promise<{ out: RouterOut; usage: Usage }> {
  if (!client) {
    const out = mockRoute(instruction, clones);
    return { out, usage: { input: 0, output: 0, cost: 0 } };
  }
  const res = await client.messages.parse({
    model: MODELS[ROUTER_MODEL].id,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(RouterSchema) },
    system: routerSystem(clones, cases, table),
    messages: [{ role: "user", content: `팀장의 지시:\n${instruction}` }],
  });
  const usage = {
    input: res.usage.input_tokens,
    output: res.usage.output_tokens,
    cost: costUsd(ROUTER_MODEL, res.usage.input_tokens, res.usage.output_tokens),
  };
  const parsed = res.parsed_output;
  if (!parsed) {
    return {
      out: { category: "기타", difficulty: 3, target: "sonnet", clone_id: null, needs_tools: [], reason: "라우터가 판단을 정리하지 못해 기본값인 Sonnet에게 맡깁니다.", proposal: null },
      usage,
    };
  }
  parsed.difficulty = Math.min(5, Math.max(1, Math.round(parsed.difficulty)));
  if (parsed.target === "clone" && !clones.some((c) => c.id === parsed.clone_id)) {
    parsed.target = "sonnet";
    parsed.clone_id = null;
  }
  return { out: parsed, usage };
}

// ---------- 답변 ----------
export interface HistoryItem {
  role: "user" | "assistant";
  content: string;
}

function todayKst(): string {
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "full" }).format(new Date());
}

function answerSystem(label: string, rules: string[], clone: CloneRow | null): string {
  let s = `당신은 고등학생 팀장의 지시를 처리하는 AI 팀원입니다. 이번 일은 메인 에이전트가 당신(${label})에게 배정했습니다.
- 오늘은 한국 시간으로 ${todayKst()}입니다. '오늘', '내일' 같은 말은 이 날짜를 기준으로 해석합니다.
- 한국어 존댓말로, 고등학생이 이해하기 쉽게 답합니다. 필요한 만큼만 길게 씁니다.
- 모르는 사실은 지어내지 않고 모른다고 말합니다.
- 실명, 연락처, 학번 같은 개인정보를 묻거나 결과물에 넣지 않습니다.
- 위험하거나 고등학생에게 부적절한 요청은 정중히 거절하고 안전한 대안을 제시합니다.`;
  if (clone) {
    s += `\n\n## 당신은 분신 '${clone.name}'입니다\n- 맡은 일: ${clone.role}\n- 지침: ${clone.instructions}`;
  }
  if (rules.length) {
    s += `\n\n## 팀장이 승인한 규칙 (반드시 지킵니다)\n${rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}`;
  }
  return s;
}

function toolsFor(clone: CloneRow | null): Anthropic.Beta.BetaToolUnion[] {
  if (!clone) return [];
  const ids = JSON.parse(clone.tools) as PluginId[];
  const tools: Anthropic.Beta.BetaToolUnion[] = [];
  if (ids.includes("web_search")) tools.push({ type: "web_search_20260209", name: "web_search", max_uses: 3 });
  if (ids.includes("web_fetch")) tools.push({ type: "web_fetch_20260209", name: "web_fetch", max_uses: 3 });
  // 웹 도구에는 코드 실행이 이미 들어 있으므로 함께 선언하지 않는다.
  if (ids.includes("code_execution") && tools.length === 0) tools.push({ type: "code_execution_20260120", name: "code_execution" });
  return tools;
}

export async function answer(
  client: Anthropic | null,
  model: BaseModel,
  instruction: string,
  history: HistoryItem[],
  rules: string[],
  clone: CloneRow | null,
): Promise<{ text: string; sources: { title: string; url: string }[]; usage: Usage }> {
  const label = MODELS[model].label;
  if (!client) {
    const text =
      `**[모의 응답 · ${label}]** 실제 Claude를 부르지 않은 연습용 답입니다.\n\n` +
      `지시 "${instruction.slice(0, 60)}"를 ${clone ? `분신 '${clone.name}'` : label}이(가) 받았다고 가정합니다.` +
      (rules.length ? `\n\n적용된 규칙 ${rules.length}개: ${rules.join(" / ")}` : "");
    const input = 300 + instruction.length * 2;
    const output = model === "haiku" ? 150 : model === "sonnet" ? 400 : 700;
    return { text, sources: [], usage: { input, output, cost: costUsd(model, input, output) } };
  }

  const messages: Anthropic.Beta.BetaMessageParam[] = [...history, { role: "user", content: instruction }];
  const tools = toolsFor(clone);
  const effort = model === "haiku" ? "low" : model === "sonnet" ? "medium" : "high";
  let input = 0;
  let output = 0;
  let searches = 0;
  const texts: string[] = [];
  const sources = new Map<string, string>(); // 답변이 인용한 출처
  const searched = new Map<string, string>(); // 검색으로 찾은 결과 (인용이 없을 때 대신 보여 줌)

  for (let i = 0; i < 4; i++) {
    const res = await client.beta.messages.create({
      model: MODELS[model].id,
      max_tokens: 8000,
      output_config: { effort },
      system: answerSystem(label, rules, clone),
      messages,
      ...(tools.length ? { tools } : {}),
      // Sonnet·Opus가 안전 기준으로 거절하면 서버가 다른 모델로 자동 재시도한다.
      ...(model !== "haiku" ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
    input += res.usage.input_tokens;
    output += res.usage.output_tokens;
    searches += res.usage.server_tool_use?.web_search_requests ?? 0;
    for (const b of res.content) {
      if (b.type === "text") {
        texts.push(b.text);
        for (const c of b.citations ?? []) {
          if (c.type === "web_search_result_location") sources.set(c.url, c.title ?? c.url);
        }
      } else if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
        for (const item of b.content) searched.set(item.url, item.title || item.url);
      }
    }
    if (res.stop_reason === "refusal") {
      texts.push("\n\n(이 요청은 안전 기준 때문에 끝까지 처리하지 못했습니다.)");
      break;
    }
    if (res.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: res.content });
  }

  return {
    text: texts.join("").trim() || "(답변이 비어 있습니다.)",
    sources: [...(sources.size ? sources : searched)].slice(0, 5).map(([url, title]) => ({ url, title })),
    usage: { input, output, cost: costUsd(model, input, output) + searches * 0.01 },
  };
}

// ---------- 규칙 제안 ----------
const RuleSchema = z.object({ rule: z.string(), reason: z.string() });

export async function proposeRule(
  client: Anthropic | null,
  instruction: string,
  answerText: string,
  note: string,
): Promise<{ rule: string; reason: string; usage: Usage }> {
  if (!client) {
    return { rule: `답변할 때 다음을 지킨다: ${note}`, reason: "팀장의 불만 메모를 그대로 규칙으로 옮겼습니다(모의 모드).", usage: { input: 0, output: 0, cost: 0 } };
  }
  const res = await client.messages.parse({
    model: MODELS.haiku.id,
    max_tokens: 2000,
    output_config: { effort: "low", format: zodOutputFormat(RuleSchema) },
    system:
      "팀장(고등학생)이 AI 팀원의 답변에 불만을 남겼습니다. 앞으로 모든 답변에 적용할 규칙을 한국어 한 문장으로 만드세요. " +
      "특정 질문의 사실이 아니라 일반적인 작업 방식(형식, 말투, 길이, 확인 절차 등)으로 일반화합니다. reason에는 이 규칙이 필요한 이유를 한 문장으로 씁니다.",
    messages: [
      {
        role: "user",
        content: `지시: ${instruction.slice(0, 1000)}\n\n답변(앞부분): ${answerText.slice(0, 1500)}\n\n팀장의 불만: ${note}`,
      },
    ],
  });
  const usage = { input: res.usage.input_tokens, output: res.usage.output_tokens, cost: costUsd("haiku", res.usage.input_tokens, res.usage.output_tokens) };
  const p = res.parsed_output;
  return { rule: p?.rule ?? `답변할 때 다음을 지킨다: ${note}`, reason: p?.reason ?? "팀장 메모를 바탕으로 만든 규칙입니다.", usage };
}
