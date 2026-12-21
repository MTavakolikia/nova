export interface ApiErrorPayload {
  error: { code: string; message: string; details?: unknown };
}

export class ApiClientError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiClientError(res.status, "bad_response", "Invalid server response");
  }
  if (!res.ok) {
    const payload = json as ApiErrorPayload | null;
    throw new ApiClientError(
      res.status,
      payload?.error?.code ?? "error",
      payload?.error?.message ?? `Request failed (${res.status})`,
      payload?.error?.details
    );
  }
  return json as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body ?? {}),
  delete: <T>(path: string, body?: unknown) => request<T>("DELETE", path, body ?? {}),
  upload: async <T>(path: string, file: File): Promise<T> => {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(path, { method: "POST", body: form, credentials: "same-origin" });
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as ApiErrorPayload | null;
      throw new ApiClientError(res.status, payload?.error?.code ?? "upload_failed", payload?.error?.message ?? "Upload failed");
    }
    return (await res.json()) as T;
  },
};

export function fileUrl(fileId: string, inline = false): string {
  return `/api/files/${fileId}${inline ? "?inline=1" : ""}`;
}
