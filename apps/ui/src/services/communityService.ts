import { apiPatch, apiPost, apiRequest } from './apiClient';
import type {
  CommunityModel,
  CommunityModelDetail,
  CommunityModelListQuery,
  CommunityModelListResponse,
  CommunityModelForkResponse,
  CreateCommunityModelRequest,
  CommunityModelViewerState,
} from '../types/community';

function normalizeListPayload(
  payload: CommunityModel[] | CommunityModelListResponse
): CommunityModelListResponse {
  if (Array.isArray(payload)) {
    return { items: payload };
  }

  return {
    ...payload,
    items: Array.isArray(payload.items) ? payload.items : [],
  };
}

/** Public catalogue. The endpoint is intentionally anonymous so the community is shareable. */
export async function listCommunityModels(
  query: CommunityModelListQuery = {}
): Promise<CommunityModelListResponse> {
  const payload = await apiRequest<CommunityModel[] | CommunityModelListResponse>(
    '/api/community/models',
    {
      method: 'GET',
      anonymous: true,
      query: {
        q: query.q || undefined,
        category: query.category || undefined,
        sort: query.sort || undefined,
        page: query.page,
        pageSize: query.pageSize,
      },
    }
  );
  return normalizeListPayload(payload);
}

export function getCommunityModel(slugOrId: string): Promise<CommunityModelDetail> {
  return apiRequest<CommunityModelDetail>(`/api/community/models/${encodeURIComponent(slugOrId)}`, {
    method: 'GET',
    anonymous: true,
  });
}

export function createCommunityModel(
  payload: CreateCommunityModelRequest
): Promise<CommunityModelDetail> {
  return apiPost<CommunityModelDetail>('/api/community/models', payload);
}

async function listPersonalCommunityModels(
  path: 'liked' | 'favorites' | 'my',
  query: CommunityModelListQuery
): Promise<CommunityModelListResponse> {
  const payload = await apiRequest<CommunityModel[] | CommunityModelListResponse>(
    `/api/community/${path}`,
    {
      method: 'GET',
      query: {
        q: query.q || undefined,
        category: query.category || undefined,
        sort: query.sort,
        page: query.page,
        pageSize: query.pageSize,
        status: path === 'my' ? query.status : undefined,
      },
    }
  );
  return normalizeListPayload(payload);
}

export function listLikedCommunityModels(
  query: CommunityModelListQuery = {}
): Promise<CommunityModelListResponse> {
  return listPersonalCommunityModels('liked', query);
}

export function listFavoriteCommunityModels(
  query: CommunityModelListQuery = {}
): Promise<CommunityModelListResponse> {
  return listPersonalCommunityModels('favorites', query);
}

export function listMyCommunityModels(
  query: CommunityModelListQuery = {}
): Promise<CommunityModelListResponse> {
  return listPersonalCommunityModels('my', query);
}

export function getCommunityModelViewerState(slugOrId: string): Promise<CommunityModelViewerState> {
  return apiRequest<CommunityModelViewerState>(
    `/api/community/models/${encodeURIComponent(slugOrId)}/viewer`,
    { method: 'GET' }
  );
}

export function setCommunityModelLike(
  slugOrId: string,
  liked: boolean
): Promise<CommunityModelViewerState> {
  return apiPost<CommunityModelViewerState>(
    `/api/community/models/${encodeURIComponent(slugOrId)}/like`,
    { liked }
  );
}

export function setCommunityModelFavorite(
  slugOrId: string,
  favorited: boolean
): Promise<CommunityModelViewerState> {
  return apiPost<CommunityModelViewerState>(
    `/api/community/models/${encodeURIComponent(slugOrId)}/favorite`,
    { favorited }
  );
}

export interface CommunityOwnerGuard {
  expectedRevision: number;
  expectedUpdatedAt: string;
}

export function getMyCommunityModel(modelId: string | number): Promise<CommunityModelDetail> {
  return apiRequest<CommunityModelDetail>(
    `/api/community/my/models/${encodeURIComponent(modelId)}`,
    { method: 'GET' }
  );
}

export function submitCommunityModel(
  modelId: string | number,
  guard: CommunityOwnerGuard
): Promise<CommunityModelDetail> {
  return apiPost<CommunityModelDetail>(`/api/community/models/${modelId}/submit`, guard);
}

export function updateCommunityModel(
  modelId: string | number,
  payload: Partial<
    Pick<CreateCommunityModelRequest, 'title' | 'description' | 'category' | 'tags'>
  > &
    Partial<CommunityOwnerGuard>
): Promise<CommunityModelDetail> {
  return apiPatch<CommunityModelDetail>(`/api/community/models/${modelId}`, payload);
}

export function withdrawCommunityModel(
  modelId: string | number,
  guard?: CommunityOwnerGuard
): Promise<void> {
  return apiRequest<void>(`/api/community/models/${modelId}/withdraw`, {
    method: 'POST',
    body: guard,
  });
}

export function deleteCommunityModel(
  modelId: string | number,
  guard: CommunityOwnerGuard
): Promise<void> {
  return apiPost<void>(`/api/community/models/${encodeURIComponent(modelId)}/delete`, guard);
}

/** Creates a private project from a published revision. */
export function forkCommunityModel(
  slugOrId: string,
  clientRequestId?: string
): Promise<CommunityModelForkResponse> {
  return apiPost<CommunityModelForkResponse>(
    `/api/community/models/${encodeURIComponent(slugOrId)}/fork`,
    clientRequestId ? { clientRequestId } : undefined
  );
}
