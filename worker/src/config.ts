// 모델, 단가, 플러그인 목록, 성장 정책 값

export type BaseModel = "haiku" | "sonnet" | "opus";
export type PluginId = "web_search" | "web_fetch" | "code_execution";

export const MODELS: Record<BaseModel, { id: string; label: string; inPerM: number; outPerM: number; rank: number }> = {
  haiku: { id: "claude-haiku-5-5", label: "Haiku 5.5", inPerM: 0.1, outPerM: 0.5, rank: 0 },
  sonnet: { id: "claude-sonnet-5-5", label: "Sonnet 5.5", inPerM: 2, outPerM: 10, rank: 1 },
  opus: { id: "claude-opus-5-5", label: "Opus 5.5", inPerM: 4, outPerM: 20, rank: 2 },
};

export const MODEL_ORDER: BaseModel[] = ["haiku", "sonnet", "opus"];

// 라우터는 가장 싸고 빠른 Haiku가 맡는다.
export const ROUTER_MODEL: BaseModel = "haiku";

export const CATEGORIES = ["인사·잡담", "사실 질문", "요약", "글쓰기", "설명", "계산", "코딩", "기획·판단", "최신정보", "기타"] as const;
export type Category = (typeof CATEGORIES)[number];

// 교사가 허용한 플러그인만 분신에 붙일 수 있다.
export const PLUGINS: Record<PluginId, { label: string; description: string; costNote: string }> = {
  web_search: { label: "웹 검색", description: "인터넷에서 최신 정보를 찾아 출처와 함께 답한다.", costNote: "검색 1천 회당 약 $10 추가" },
  web_fetch: { label: "웹 페이지 읽기", description: "대화에 나온 주소의 페이지를 읽고 정리한다.", costNote: "토큰 비용만" },
  code_execution: { label: "코드 실행", description: "파이썬 코드를 실행해 계산하거나 표·그래프를 만든다.", costNote: "실행 시간 비용 추가" },
};

// 성장 정책
export const POLICY = {
  casesMinFeedback: 5, // 피드백이 이만큼 쌓이면 1단계(사례 참고)
  policyMinSamples: 3, // 한 모델이 한 칸(분류×난이도)에서 이만큼 평가받아야 통계로 인정
  policyKeyMinTotal: 6, // 한 칸의 평가 합계가 이만큼이면 2단계(통계 정책) 적용
  satisfyRate: 0.8, // 이 만족률 이상인 가장 싼 모델을 고른다
  exploreRate: 0.1, // 가끔 한 단계 싼 모델을 시험한다
  similarCases: 5,
};

export function bandOf(difficulty: number): "쉬움" | "보통" | "어려움" {
  if (difficulty <= 2) return "쉬움";
  if (difficulty === 3) return "보통";
  return "어려움";
}

export function costUsd(model: BaseModel, inputTokens: number, outputTokens: number): number {
  const m = MODELS[model];
  return (inputTokens * m.inPerM + outputTokens * m.outPerM) / 1_000_000;
}
