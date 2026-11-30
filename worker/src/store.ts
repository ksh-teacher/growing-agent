// D1 저장소 접근

export interface RequestRow {
  id: number;
  class_code: string;
  team: string;
  instruction: string;
  category: string | null;
  difficulty: number | null;
  band: string | null;
  target: string;
  clone_id: number | null;
  source: string | null;
  stage: number | null;
  reason: string | null;
  parent_id: number | null;
  answer: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  latency_ms: number;
  created_at: string;
}

export interface CaseRow {
  id: number;
  instruction: string;
  category: string;
  band: string;
  target: string;
  clone_id: number | null;
  kind: string;
}

export interface StatRow {
  category: string;
  band: string;
  target: string;
  ups: number;
  total: number;
}

export interface RuleRow {
  id: number;
  text: string;
  reason: string | null;
  source_request_id: number | null;
  status: string;
  created_at: string;
}

export interface CloneRow {
  id: number;
  name: string;
  role: string;
  model: string;
  instructions: string;
  tools: string;
  status: string;
  source_request_id: number | null;
  created_at: string;
  uses?: number;
}

export class Store {
  constructor(private db: D1Database, private classCode: string) {}

  async countToday(): Promise<number> {
    const r = await this.db
      .prepare("SELECT COUNT(*) AS n FROM requests WHERE class_code = ? AND created_at >= date('now')")
      .bind(this.classCode)
      .first<{ n: number }>();
    return r?.n ?? 0;
  }

  async countTeamLastMinute(team: string): Promise<number> {
    const r = await this.db
      .prepare("SELECT COUNT(*) AS n FROM requests WHERE class_code = ? AND team = ? AND created_at >= datetime('now', '-1 minute')")
      .bind(this.classCode, team)
      .first<{ n: number }>();
    return r?.n ?? 0;
  }

  async insertRequest(r: Omit<RequestRow, "id" | "class_code" | "created_at">): Promise<number> {
    const res = await this.db
      .prepare(
        `INSERT INTO requests (class_code, team, instruction, category, difficulty, band, target, clone_id, source, stage, reason, parent_id, answer, input_tokens, output_tokens, cost_usd, latency_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .bind(
        this.classCode, r.team, r.instruction, r.category, r.difficulty, r.band, r.target, r.clone_id, r.source,
        r.stage, r.reason, r.parent_id, r.answer, r.input_tokens, r.output_tokens, r.cost_usd, r.latency_ms,
      )
      .first<{ id: number }>();
    return res!.id;
  }

  async getRequest(id: number): Promise<RequestRow | null> {
    return this.db.prepare("SELECT * FROM requests WHERE id = ? AND class_code = ?").bind(id, this.classCode).first<RequestRow>();
  }

  async setFeedback(requestId: number, kind: string, note: string | null): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO feedback (request_id, kind, note) VALUES (?, ?, ?)
         ON CONFLICT(request_id) DO UPDATE SET kind = excluded.kind, note = excluded.note, created_at = datetime('now')`,
      )
      .bind(requestId, kind, note)
      .run();
  }

  async feedbackCount(): Promise<number> {
    const r = await this.db
      .prepare("SELECT COUNT(*) AS n FROM feedback f JOIN requests q ON q.id = f.request_id WHERE q.class_code = ?")
      .bind(this.classCode)
      .first<{ n: number }>();
    return r?.n ?? 0;
  }

  async recentCases(limit = 300): Promise<CaseRow[]> {
    const r = await this.db
      .prepare(
        `SELECT q.id, q.instruction, q.category, q.band, q.target, q.clone_id, f.kind
         FROM requests q JOIN feedback f ON f.request_id = q.id
         WHERE q.class_code = ? AND q.category IS NOT NULL
         ORDER BY q.id DESC LIMIT ?`,
      )
      .bind(this.classCode, limit)
      .all<CaseRow>();
    return r.results;
  }

  // 분류 × 난이도 × 모델별 만족 수 / 평가 수
  async policyStats(): Promise<StatRow[]> {
    const r = await this.db
      .prepare(
        `SELECT q.category, q.band, q.target,
                SUM(CASE WHEN f.kind = 'up' THEN 1 ELSE 0 END) AS ups,
                COUNT(*) AS total
         FROM requests q JOIN feedback f ON f.request_id = q.id
         WHERE q.class_code = ? AND q.target IN ('haiku','sonnet','opus') AND q.category IS NOT NULL
         GROUP BY q.category, q.band, q.target`,
      )
      .bind(this.classCode)
      .all<StatRow>();
    return r.results;
  }

  // ---- 규칙 ----
  async listRules(): Promise<RuleRow[]> {
    const r = await this.db
      .prepare("SELECT id, text, reason, source_request_id, status, created_at FROM rules WHERE class_code = ? ORDER BY id DESC")
      .bind(this.classCode)
      .all<RuleRow>();
    return r.results;
  }

  async approvedRules(): Promise<string[]> {
    const r = await this.db
      .prepare("SELECT text FROM rules WHERE class_code = ? AND status = 'approved' ORDER BY id")
      .bind(this.classCode)
      .all<{ text: string }>();
    return r.results.map((x) => x.text);
  }

  async insertRule(text: string, reason: string, sourceRequestId: number): Promise<number> {
    const r = await this.db
      .prepare("INSERT INTO rules (class_code, text, reason, source_request_id) VALUES (?, ?, ?, ?) RETURNING id")
      .bind(this.classCode, text, reason, sourceRequestId)
      .first<{ id: number }>();
    return r!.id;
  }

  async setRuleStatus(id: number, status: string): Promise<boolean> {
    const r = await this.db
      .prepare("UPDATE rules SET status = ?, decided_at = datetime('now') WHERE id = ? AND class_code = ?")
      .bind(status, id, this.classCode)
      .run();
    return (r.meta.changes ?? 0) > 0;
  }

  // ---- 분신 ----
  async listClones(): Promise<CloneRow[]> {
    const r = await this.db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM requests q WHERE q.clone_id = c.id) AS uses
         FROM clones c WHERE c.class_code = ? ORDER BY c.id DESC`,
      )
      .bind(this.classCode)
      .all<CloneRow>();
    return r.results;
  }

  async approvedClones(): Promise<CloneRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM clones WHERE class_code = ? AND status = 'approved' ORDER BY id")
      .bind(this.classCode)
      .all<CloneRow>();
    return r.results;
  }

  async getClone(id: number): Promise<CloneRow | null> {
    return this.db.prepare("SELECT * FROM clones WHERE id = ? AND class_code = ?").bind(id, this.classCode).first<CloneRow>();
  }

  async insertClone(c: { name: string; role: string; model: string; instructions: string; tools: string[]; sourceRequestId: number }): Promise<number> {
    const r = await this.db
      .prepare("INSERT INTO clones (class_code, name, role, model, instructions, tools, source_request_id) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
      .bind(this.classCode, c.name, c.role, c.model, c.instructions, JSON.stringify(c.tools), c.sourceRequestId)
      .first<{ id: number }>();
    return r!.id;
  }

  async setCloneStatus(id: number, status: string): Promise<boolean> {
    const r = await this.db
      .prepare("UPDATE clones SET status = ?, decided_at = datetime('now') WHERE id = ? AND class_code = ?")
      .bind(status, id, this.classCode)
      .run();
    return (r.meta.changes ?? 0) > 0;
  }

  // ---- 대시보드 ----
  async timeline(): Promise<{ id: number; target: string; source: string | null; parent_id: number | null; cost_usd: number; kind: string | null; created_at: string }[]> {
    const r = await this.db
      .prepare(
        `SELECT q.id, q.target, q.source, q.parent_id, q.cost_usd, f.kind, q.created_at
         FROM requests q LEFT JOIN feedback f ON f.request_id = q.id
         WHERE q.class_code = ? ORDER BY q.id`,
      )
      .bind(this.classCode)
      .all<{ id: number; target: string; source: string | null; parent_id: number | null; cost_usd: number; kind: string | null; created_at: string }>();
    return r.results;
  }

  async resetClass(): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM feedback WHERE request_id IN (SELECT id FROM requests WHERE class_code = ?)").bind(this.classCode),
      this.db.prepare("DELETE FROM requests WHERE class_code = ?").bind(this.classCode),
      this.db.prepare("DELETE FROM rules WHERE class_code = ?").bind(this.classCode),
      this.db.prepare("DELETE FROM clones WHERE class_code = ?").bind(this.classCode),
    ]);
  }
}
