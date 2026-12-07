import { apiDelete, apiGet, apiPost, apiPut, apiRequest } from './apiClient';
import type {
  CreateTemplateRequest,
  PublishTemplateRequest,
  TemplateListItem,
  UpdateTemplateRequest,
} from '../types/template';

export function listBuiltinTemplates(): Promise<TemplateListItem[]> {
  return apiRequest<TemplateListItem[]>('/api/template/builtin/list', {
    method: 'GET',
    anonymous: true,
  });
}

export function listCommunityTemplates(
  query?: string,
  category?: string
): Promise<TemplateListItem[]> {
  return apiRequest<TemplateListItem[]>('/api/template/community/list', {
    method: 'GET',
    anonymous: true,
    query: {
      q: query || undefined,
      category: category || undefined,
    },
  });
}

export function listMyTemplates(): Promise<TemplateListItem[]> {
  return apiGet<TemplateListItem[]>('/api/template/my/list');
}

export function getTemplateDetail(id: number): Promise<TemplateListItem> {
  return apiGet<TemplateListItem>(`/api/template/${id}`);
}

export function createTemplate(payload: CreateTemplateRequest): Promise<TemplateListItem> {
  return apiPost<TemplateListItem>('/api/template', payload);
}

export function updateTemplate(
  id: number,
  payload: UpdateTemplateRequest
): Promise<TemplateListItem> {
  return apiPut<TemplateListItem>(`/api/template/${id}`, payload);
}

export function publishTemplate(
  id: number,
  payload: PublishTemplateRequest = {}
): Promise<TemplateListItem> {
  return apiPost<TemplateListItem>(`/api/template/${id}/publish`, payload);
}

export function deleteTemplate(id: number): Promise<void> {
  return apiDelete<void>(`/api/template/${id}`);
}
