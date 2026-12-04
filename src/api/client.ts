import type { ApiFailure, ApiSuccess } from '../../shared/contracts/api';
import { API_ERROR_CODES, type ApiErrorCode } from '../../shared/contracts/errors';

type UnauthorizedHandler = () => void;

const unauthorizedHandlers = new Set<UnauthorizedHandler>();

export function onApiUnauthorized(handler: UnauthorizedHandler): () => void {
  unauthorizedHandlers.add(handler);
  return () => unauthorizedHandlers.delete(handler);
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly requestId?: string;

  constructor(
    message: string,
    status: number,
    code: ApiErrorCode,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

function isFailure(value: unknown): value is ApiFailure {
  if (!value || typeof value !== 'object') return false;
  const error = (value as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && API_ERROR_CODES.includes(code as ApiErrorCode);
}

function isSuccess<T>(value: unknown): value is ApiSuccess<T> {
  return !!value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'data');
}

let sessionGeneration = 0;

export function invalidateApiSession() {
  sessionGeneration += 1;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const generation = sessionGeneration;
  const assertCurrentSession = () => {
    if (generation !== sessionGeneration) throw new DOMException('Session changed', 'AbortError');
  };
  const response = await fetch(path, {
    ...options,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  assertCurrentSession();
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400 && response.headers.has('Location'))) {
    for (const handler of unauthorizedHandlers) handler();
    throw new ApiClientError('Cloudflare Access required', 401, 'NOT_AUTHENTICATED');
  }
  const payload = await response.json().catch(() => null) as unknown;
  assertCurrentSession();

  if (!response.ok) {
    if (response.status === 401 || (response.status === 403 && response.headers.get('Content-Type')?.includes('text/html'))) {
      for (const handler of unauthorizedHandlers) handler();
    }
    if (isFailure(payload)) {
      const message = typeof payload.error.details?.message === 'string'
        ? payload.error.details.message
        : payload.error.code;
      throw new ApiClientError(message, response.status, payload.error.code, payload.error.requestId);
    }
    throw new ApiClientError(response.statusText || 'Request failed', response.status, 'INTERNAL_ERROR');
  }

  if (!isSuccess<T>(payload)) {
    throw new ApiClientError('Invalid API response', 500, 'INTERNAL_ERROR');
  }
  return payload.data;
}
