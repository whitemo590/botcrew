/**
 * Standalone response types. The SDK intentionally does not depend on the app's protocol package:
 * an npm consumer should not have to install a private workspace package to call the HTTP API.
 */

export interface Plan {
  readonly id: string;
  readonly status: string;
  readonly steps: readonly unknown[];
  readonly budgetUsd: number;
  readonly spentUsd: number;
}

export interface Job {
  readonly id: string;
  readonly conversationId: string;
  readonly planId: string | null;
  readonly apiKeyId: string | null;
  readonly projectId: string | null;
  readonly title: string;
  readonly templateId: string | null;
  readonly status: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly acceptedAt: number | null;
}

export interface JobView {
  readonly job: Job;
  readonly plan: Plan | null;
}

export interface JobCreateResult {
  readonly job: Job;
  readonly plan: Plan;
}

export interface JobReceipt {
  readonly job: Job;
  readonly html: string;
}

export interface Template {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly topicLabel: string;
  readonly defaultTitle: string;
  readonly budgetUsd: number;
  readonly source?: "builtin" | "custom";
}

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly archived: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface Notification {
  readonly id: string;
  readonly kind:
    | "job.done"
    | "job.partial"
    | "job.blocked"
    | "job.failed"
    | "approval.pending";
  readonly title: string;
  readonly body: string;
  readonly conversationId: string | null;
  readonly jobId: string | null;
  readonly approvalId: string | null;
  readonly createdAt: number;
  readonly readAt: number | null;
}

export interface TemplateExport {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly topicLabel: string;
  readonly defaultTitle: string;
  readonly budgetUsd: number;
  readonly steps: readonly unknown[];
}

export interface Schedule {
  readonly id: string;
  readonly templateId: string;
  readonly title: string;
  readonly topic: string;
  readonly frequency: "daily" | "weekly";
  readonly hour: number;
  readonly minute: number;
  readonly weekday: number | null;
  readonly enabled: boolean;
  readonly nextRunAt: number;
  readonly lastRunAt: number | null;
  readonly lastJobId: string | null;
}

export interface SkillInfo {
  readonly name: string;
  readonly title: string;
  readonly bytes: number;
  readonly updatedAt: number;
}

export interface SkillContent {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  readonly bytes: number;
  readonly truncated: boolean;
}

export interface McpServer {
  readonly id: string;
  readonly name: string;
  readonly transport: "stdio";
  readonly command: string;
  readonly args: readonly string[];
  readonly enabled: boolean;
  readonly readOnlyTools: readonly string[];
}

export interface McpToolInfo {
  readonly name: string;
  readonly description?: string;
}

export interface UsageSummary {
  readonly since: number;
  readonly resetsAt: number;
  readonly limitUsd: number;
  readonly spentUsd: number;
  readonly remainingUsd: number | null;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ApiKey {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly dailyBudgetUsd: number;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

export interface ApiKeyCreated {
  readonly key: ApiKey;
  readonly secret: string;
}


/**
 * A deliberately small client for the HTTP API. It has no runtime dependencies and no hidden
 * retries: callers can see every request, status and error code.
 */

export interface BotCrewClientOptions {
  /** Full API base, e.g. http://127.0.0.1:8787/api */
  readonly baseUrl?: string;
  /** Sent as `Authorization: Bearer <token>` when present. */
  readonly token?: string;
  /** Injectable for tests; defaults to global fetch. */
  readonly fetch?: typeof fetch;
}

export interface CreateJobInput {
  readonly templateId: string;
  readonly topic: string;
  readonly title?: string;
  readonly projectId?: string;
}

export interface JobPage {
  readonly jobs: Job[];
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
}

export interface CreateScheduleInput {
  readonly templateId: string;
  readonly title: string;
  readonly topic: string;
  readonly frequency: "daily" | "weekly";
  readonly hour: number;
  readonly minute: number;
  readonly weekday?: number;
}

export class BotCrewApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`BotCrew API ${status}: ${code}`);
    this.name = "BotCrewApiError";
    this.status = status;
    this.code = code;
  }
}

const DEFAULT_BASE = "http://127.0.0.1:8787/api";

export class BotCrewClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BotCrewClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetch ?? fetch;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    };
    if (this.token !== undefined) headers["authorization"] = `Bearer ${this.token}`;
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text === "" ? null : (JSON.parse(text) as unknown);
    } catch {
      body = null;
    }
    if (!response.ok) {
      const code =
        typeof body === "object" && body !== null && "error" in body
          ? String((body as { error: unknown }).error)
          : "http_error";
      throw new BotCrewApiError(response.status, code);
    }
    return body as T;
  }

  async templates(): Promise<Template[]> {
    return (await this.request<{ templates: Template[] }>("/templates")).templates;
  }

  async projects(): Promise<Project[]> {
    return (await this.request<{ projects: Project[] }>("/projects")).projects;
  }

  async createProject(input: {
    name: string;
    description?: string;
    instructions?: string;
  }): Promise<Project> {
    return this.request<Project>("/projects", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async updateProject(
    projectId: string,
    patch: { name?: string; description?: string; instructions?: string; archived?: boolean },
  ): Promise<Project> {
    return this.request<Project>(`/projects/${encodeURIComponent(projectId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }

  async notifications(options: { limit?: number; unreadOnly?: boolean } = {}): Promise<Notification[]> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.unreadOnly === true) params.set("unread", "1");
    const suffix = params.toString() === "" ? "" : `?${params.toString()}`;
    return (
      await this.request<{ notifications: Notification[] }>(`/notifications${suffix}`)
    ).notifications;
  }

  async markNotificationRead(id: string): Promise<Notification> {
    return this.request<Notification>(
      `/notifications/${encodeURIComponent(id)}/read`,
      { method: "POST" },
    );
  }

  async markAllNotificationsRead(): Promise<number> {
    return (
      await this.request<{ updated: number }>("/notifications/read-all", {
        method: "POST",
      })
    ).updated;
  }

  async importTemplate(
    input: Omit<TemplateExport, "id">,
  ): Promise<Template> {
    return this.request<Template>("/templates/import", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async exportTemplate(templateId: string): Promise<TemplateExport> {
    return this.request<TemplateExport>(
      `/templates/${encodeURIComponent(templateId)}/export`,
    );
  }

  async deleteTemplate(templateId: string): Promise<boolean> {
    return (
      await this.request<{ removed: boolean }>(
        `/templates/${encodeURIComponent(templateId)}`,
        { method: "DELETE" },
      )
    ).removed;
  }

  async jobs(): Promise<Job[]> {
    return (await this.jobsPage()).jobs;
  }

  async jobsPage(options: { limit?: number; offset?: number; projectId?: string } = {}): Promise<JobPage> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.projectId !== undefined) params.set("projectId", options.projectId);
    const suffix = params.toString() === "" ? "" : `?${params.toString()}`;
    return this.request<JobPage>(`/jobs${suffix}`);
  }

  async createJob(input: CreateJobInput): Promise<JobCreateResult> {
    return this.request<JobCreateResult>("/jobs", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async job(jobId: string): Promise<JobView> {
    return this.request<JobView>(`/jobs/${encodeURIComponent(jobId)}`);
  }

  async acceptJob(jobId: string): Promise<Job> {
    return this.request<Job>(`/jobs/${encodeURIComponent(jobId)}/accept`, { method: "POST" });
  }

  async receipt(jobId: string): Promise<JobReceipt> {
    return this.request<JobReceipt>(`/jobs/${encodeURIComponent(jobId)}/receipt`);
  }

  async schedules(): Promise<Schedule[]> {
    return (await this.request<{ schedules: Schedule[] }>("/schedules")).schedules;
  }

  async usage(): Promise<UsageSummary> {
    return this.request<UsageSummary>("/usage");
  }

  async usageCsv(since?: number, until?: number): Promise<string> {
    const params = new URLSearchParams();
    if (since !== undefined) params.set("since", String(since));
    if (until !== undefined) params.set("until", String(until));
    const suffix = params.toString() === "" ? "" : `?${params.toString()}`;
    const headers: Record<string, string> = {};
    if (this.token !== undefined) headers["authorization"] = `Bearer ${this.token}`;
    const response = await this.fetchImpl(`${this.baseUrl}/usage.csv${suffix}`, { headers });
    if (!response.ok) throw new BotCrewApiError(response.status, "usage.export_failed");
    return response.text();
  }

  async skills(): Promise<SkillInfo[]> {
    return (await this.request<{ skills: SkillInfo[] }>("/skills")).skills;
  }

  async skill(name: string): Promise<SkillContent> {
    return this.request<SkillContent>(`/skills/${encodeURIComponent(name)}`);
  }

  async mcpServers(): Promise<McpServer[]> {
    return (await this.request<{ servers: McpServer[] }>("/mcp/servers")).servers;
  }

  async mcpTools(serverId: string): Promise<McpToolInfo[]> {
    return (
      await this.request<{ tools: McpToolInfo[] }>(
        `/mcp/servers/${encodeURIComponent(serverId)}/tools`,
      )
    ).tools;
  }

  async apiKeys(): Promise<ApiKey[]> {
    return (await this.request<{ keys: ApiKey[] }>("/keys")).keys;
  }

  async createApiKey(name: string, dailyBudgetUsd = 0): Promise<ApiKeyCreated> {
    return this.request<ApiKeyCreated>("/keys", {
      method: "POST",
      body: JSON.stringify({ name, dailyBudgetUsd }),
    });
  }

  async revokeApiKey(id: string): Promise<boolean> {
    return (
      await this.request<{ revoked: boolean }>(`/keys/${encodeURIComponent(id)}`, {
        method: "DELETE",
      })
    ).revoked;
  }

  async createSchedule(input: CreateScheduleInput): Promise<Schedule> {
    return this.request<Schedule>("/schedules", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async runSchedule(scheduleId: string): Promise<JobCreateResult> {
    return this.request<JobCreateResult>(
      `/schedules/${encodeURIComponent(scheduleId)}/run`,
      { method: "POST" },
    );
  }

  async setScheduleEnabled(scheduleId: string, enabled: boolean): Promise<Schedule> {
    return this.request<Schedule>(
      `/schedules/${encodeURIComponent(scheduleId)}/enabled`,
      { method: "POST", body: JSON.stringify({ enabled }) },
    );
  }
}
