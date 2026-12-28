import { RemoteError } from '../application/ports/remote-subscription';
import type { ApiErrorCode } from '../../shared';
import { WorkspaceConflictError } from '../application/errors/workspace-conflict';
import { AssetAlreadyExistsError, AssetNotFoundError, InvalidAssetMetadataError } from '../application/errors/asset-errors';
import { errorResponse } from './security';

export class HttpError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, string | number | boolean>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: Record<string, string | number | boolean>,
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function toErrorResponse(error: unknown, requestId?: string): Response {
  if (error instanceof RemoteError) {
    return errorResponse('Remote subscription failed', error.code === 'REMOTE_URL' ? 400 : 422, error.code, requestId);
  }
  if (error instanceof InvalidAssetMetadataError) {
    return errorResponse('Invalid or ambiguous asset metadata', 400, 'VALIDATION_FAILED', requestId);
  }
  if (error instanceof AssetNotFoundError) {
    return errorResponse('Asset not found', 404, 'ASSET_NOT_FOUND', requestId);
  }
  if (error instanceof AssetAlreadyExistsError) {
    return errorResponse('Asset already exists', 409, 'ASSET_ALREADY_EXISTS', requestId);
  }
  if (error instanceof WorkspaceConflictError) {
    return errorResponse('Workspace revision conflict', 409, 'REVISION_CONFLICT', requestId, {
      expectedRevision: error.expectedRevision,
      actualRevision: error.actualRevision,
    });
  }
  if (error instanceof HttpError) {
    return errorResponse(error.message, error.status, error.code, requestId, error.details);
  }
  return errorResponse('Internal server error', 500, 'INTERNAL_ERROR', requestId);
}
