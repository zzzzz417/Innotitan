export interface TemplateListItem {
  id: number;
  templateNo: string;
  templateTitle: string;
  description?: string | null;
  category?: string | null;
  sourceCode: string;
  sourcePreview?: string | null;
  contentHash?: string | null;
  visibilityScope: 'BUILTIN' | 'PRIVATE' | 'COMMUNITY';
  publishStatus: 'DRAFT' | 'PUBLISHED' | 'HIDDEN';
  authorName?: string | null;
  updatedAt?: string | null;
}

export interface CreateTemplateRequest {
  templateTitle: string;
  description?: string;
  category?: string;
  sourceCode: string;
}

export type UpdateTemplateRequest = CreateTemplateRequest;

export interface PublishTemplateRequest {
  category?: string;
}
