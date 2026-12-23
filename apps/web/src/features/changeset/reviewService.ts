import type { DiffData, ReviewOutcome } from './reviewModel.js';
import { apiUrl } from '../../lib/apiConfig.js';
import { fetchRuntime } from '../../lib/runtimeConfig.js';

interface ReviewService {
  runtimeUrl?: string;
  workspaceId?: string | null;
  accessToken?: string;
}

export async function performReviewAction(
  service: ReviewService,
  diff: DiffData,
  action: 'accept' | 'reject',
  acceptedHunks?: string[]
): Promise<ReviewOutcome> {
  const path = '/api/v1/changesets/' + encodeURIComponent(diff.changeSetId) + '/' + action;
  const init: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(!service.runtimeUrl && service.accessToken
        ? { Authorization: 'Bearer ' + service.accessToken }
        : {}),
    },
    ...(action === 'accept'
      ? {
          body: JSON.stringify({
            ...(acceptedHunks !== undefined ? { acceptedHunks } : {}),
            ...(diff.baseRevision ? { expectedBaseRevision: diff.baseRevision } : {}),
          }),
        }
      : {}),
  };
  try {
    const response = service.runtimeUrl
      ? await fetchRuntime(service.runtimeUrl + path, init, service.workspaceId || undefined)
      : await fetch(apiUrl(path), init);
    const result = await response.json().catch(() => null);
    const message =
      typeof result?.message === 'string'
        ? result.message
        : typeof result?.error === 'string'
          ? result.error
          : undefined;
    if (
      response.ok &&
      result?.ok === true &&
      result?.success === true &&
      (result.status === 'accepted' || result.status === 'rejected')
    )
      return {
        changeSetId: diff.changeSetId,
        status: result.status,
        message,
        ...(result.status === 'accepted' && acceptedHunks !== undefined ? { acceptedHunks } : {}),
      };
    if (result?.status === 'conflicted')
      return {
        changeSetId: diff.changeSetId,
        status: 'conflicted',
        message:
          (message || 'The original files changed since the proposal.') +
          ' Resolve the original changes or regenerate the proposal before retrying.',
      };
    if (
      action === 'accept' &&
      (result?.status === 'applying' || result?.code === 'CHANGESET_OUTCOME_UNKNOWN')
    )
      return {
        changeSetId: diff.changeSetId,
        status: 'unconfirmed',
        message: message || 'The runtime did not confirm whether the change was applied.',
      };
    if (response.status === 404)
      return {
        changeSetId: diff.changeSetId,
        status: 'unavailable',
        message:
          'This proposal is no longer available from the selected service. Its outcome could not be confirmed.',
      };
    return {
      changeSetId: diff.changeSetId,
      status: 'apply_failed',
      message: response.ok
        ? 'The service did not confirm a final review decision.'
        : message || 'Review request failed (' + response.status + ').',
    };
  } catch {
    return {
      changeSetId: diff.changeSetId,
      status: action === 'accept' ? 'unconfirmed' : 'apply_failed',
      message:
        action === 'accept'
          ? 'The connection failed. The application outcome is unconfirmed. Check the runtime before retrying.'
          : 'The connection failed, so the rejection is not confirmed. Try again.',
    };
  }
}
