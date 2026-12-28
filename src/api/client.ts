import type { ApiFailure, ApiSuccess } from '../../shared/contracts/api';
import { ACCESS_FAILURE_REASONS, API_ERROR_CODES, type ApiErrorCode } from '../../shared/contracts/errors';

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
  readonly details?: ApiFailure['error']['details'];

  constructor(
    message: string,
    status: number,
    code: ApiErrorCode,
    requestId?: string,
    details?: ApiFailure['error']['details'],
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export function isSessionInterruption(error: unknown): boolean {
  return ((error instanceof DOMException || error instanceof Error) && error.name === 'AbortError') ||
    (error instanceof ApiClientError && error.code === 'NOT_AUTHENTICATED');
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
    options.signal?.throwIfAborted();
    if (generation !== sessionGeneration) throw new DOMException('Session changed', 'AbortError');
  };
  const hasBody = options.body !== undefined;
  const response = await fetch(path, {
    ...options,
    redirect: 'manual',
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
      ...(path.startsWith('/api/') ? { 'X-Requested-With': 'XMLHttpRequest' } : {}),
    },
  });
  assertCurrentSession();
  const contentType = response.headers.get('Content-Type')?.toLowerCase();
  if (response.headers.get('cf-mitigated') === 'challenge') {
    throw new ApiClientError('Security check required', response.status, 'ACCESS_CHALLENGE');
  }
  const redirect = response.type === 'opaqueredirect' ||
    (response.status >= 300 && response.status < 400 && response.headers.has('Location'));
  const payload: unknown = redirect || contentType?.includes('text/html') ? null : await response.json().catch(error => {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  });
  assertCurrentSession();
  const failure = isFailure(payload) ? payload.error : null;
  const reason = ACCESS_FAILURE_REASONS.find(item => item === failure?.details?.reason);
  const id = failure?.requestId ?? response.headers.get('X-Request-ID');
  const requestId = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) ? id : undefined;
  if (response.status === 401 || redirect) {
    if (reason && reason !== 'ACCESS_ASSERTION_MISSING' && reason !== 'ACCESS_ASSERTION_TIME_INVALID') {
      throw new ApiClientError(reason, 401, 'ACCESS_CONFIGURATION', requestId, { reason });
    }
    for (const handler of unauthorizedHandlers) handler();
    throw new ApiClientError('Cloudflare Access required', 401, 'NOT_AUTHENTICATED', requestId, reason ? { reason } : undefined);
  }
  if (response.status === 403) throw new ApiClientError('Access denied', 403, 'FORBIDDEN', requestId);
  if (response.status === 503 && failure?.code === 'SERVICE_UNAVAILABLE') {
    throw new ApiClientError('Service unavailable', 503, failure.code, requestId, reason ? { reason } : undefined);
  }

  if (!response.ok) {
    if (isFailure(payload)) {
      const message = typeof payload.error.details?.message === 'string'
        ? payload.error.details.message
        : payload.error.code;
      throw new ApiClientError(message, response.status, payload.error.code, payload.error.requestId, payload.error.details);
    }
    throw new ApiClientError(response.statusText || 'Request failed', response.status, 'INTERNAL_ERROR');
  }

  if (!isSuccess<T>(payload)) {
    throw new ApiClientError('Invalid API response', 500, 'INTERNAL_ERROR');
  }
  return payload.data;
}
