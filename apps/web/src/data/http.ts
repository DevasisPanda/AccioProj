import type { ZodType } from "zod";

export class ApiError extends Error {
  constructor(public status: number, message: string, public retryAfter: number | null, public reason?: string) {
    super(message);
  }
}

export async function request<T>(
  path: string,
  schema: ZodType<T>,
  options: { token?: string; method?: string; body?: unknown; cycle?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const headers = new Headers({ Accept: "application/json" });
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (options.cycle !== undefined) headers.set("X-Prediction-Cycle", String(options.cycle));
  const response = await fetch(path, {
    method: options.method ?? "GET", headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal, cache: "no-store",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: unknown; reason?: unknown };
    const retry = Number(response.headers.get("Retry-After"));
    if (response.status === 401 && options.token) window.dispatchEvent(new CustomEvent("krikbuzz-expired", { detail: options.token }));
    throw new ApiError(response.status,
      typeof payload.error === "string" ? payload.error : "Request could not be completed.",
      retry > 0 ? retry : null, typeof payload.reason === "string" ? payload.reason : undefined);
  }
  const parsed = schema.safeParse(response.status === 204 ? undefined : await response.json());
  if (!parsed.success) throw new Error("The match centre returned an unexpected response.");
  return parsed.data;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
