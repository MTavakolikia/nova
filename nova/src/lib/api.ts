export interface ApiErrorPayload {
  error: { code: string; message: string; details?: unknown };
}

export class ApiClientError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

function parseJsonResponse<T>(status: number, text: string): T {
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiClientError(status, "bad_response", "Invalid server response");
  }
  if (status < 200 || status >= 300) {
    const payload = json as ApiErrorPayload | null;
    throw new ApiClientError(
      status,
      payload?.error?.code ?? "error",
      payload?.error?.message ?? `Request failed (${status})`,
      payload?.error?.details
    );
  }
  return json as T;
}

async function request<T>(method: string, path: string, body?: unknown, init?: { signal?: AbortSignal }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      signal: init?.signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiClientError(0, "network_error", "Network error");
  }
  const text = await res.text();
  return parseJsonResponse<T>(res.status, text);
}

export interface UploadOptions {
  signal?: AbortSignal;
  /** Called with an integer percentage (0–100) while bytes are sent. */
  onProgress?: (percent: number) => void;
}

/**
 * Upload with real progress events and cancellation (XHR, since fetch has no
 * upload progress). CSRF protection is unchanged: same-origin cookie + Origin.
 */
export function uploadWithProgress<T>(path: string, file: File, options: UploadOptions = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.withCredentials = true;
    xhr.responseType = "text";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        options.onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onerror = () => reject(new ApiClientError(0, "network_error", "Network error"));
    xhr.onabort = () => reject(new DOMException("Upload aborted", "AbortError"));
    xhr.onload = () => {
      try {
        resolve(parseJsonResponse<T>(xhr.status, xhr.responseText ?? ""));
      } catch (err) {
        reject(err);
      }
    };
    if (options.signal) {
      if (options.signal.aborted) {
        reject(new DOMException("Upload aborted", "AbortError"));
        return;
      }
      options.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

export const api = {
  get: <T>(path: string, init?: { signal?: AbortSignal }) => request<T>("GET", path, undefined, init),
  post: <T>(path: string, body?: unknown, init?: { signal?: AbortSignal }) => request<T>("POST", path, body ?? {}, init),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body ?? {}),
  delete: <T>(path: string, body?: unknown) => request<T>("DELETE", path, body ?? {}),
  upload: async <T>(path: string, file: File): Promise<T> => {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(path, { method: "POST", body: form, credentials: "same-origin" });
    const payload = (await res.json().catch(() => null)) as ApiErrorPayload | null;
    if (!res.ok) {
      throw new ApiClientError(
        res.status,
        payload?.error?.code ?? "upload_failed",
        payload?.error?.message ?? "Upload failed"
      );
    }
    return payload as unknown as T;
  },
};

export function fileUrl(fileId: string, inline = false): string {
  return `/api/files/${fileId}${inline ? "?inline=1" : ""}`;
}
