import { apiPost } from './apiClient';

export interface FeedbackSubmissionResponse {
  id: string;
  createdAt: string;
  emailStatus: 'pending' | 'sent' | 'failed' | 'skipped';
}

export function submitUserFeedback(input: {
  content: string;
  imageAssetIds: string[];
}): Promise<FeedbackSubmissionResponse> {
  return apiPost<FeedbackSubmissionResponse>('/api/feedback', input);
}
