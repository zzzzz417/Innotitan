/** Public community model metadata returned by the community catalogue. */
export interface CommunityModelAuthor {
  id?: string | null;
  name: string;
  avatarUrl?: string | null;
}

export interface CommunityModelStats {
  views?: number;
  likes?: number;
  forks?: number;
  favorites?: number;
}

export type CommunityImageView = 'isometric' | 'front' | 'right' | 'top';
export type CommunityImageTheme = 'light' | 'dark';
export interface CommunityPreviewImage {
  view: CommunityImageView;
  theme?: 'light' | 'dark';
  url: string;
}

export interface CommunityDisplayMode {
  label: string;
  value: string;
  options: Array<{ id: string; label: string }>;
}

export interface CommunityModel {
  displayMode?: CommunityDisplayMode;

  origin?: 'user' | 'official';
  exampleKey?: string | null;
  id: string | number;
  slug: string;
  title: string;
  description?: string | null;
  category?: string | null;
  tags?: string[];
  thumbnailUrl?: string | null;
  /** An editorial cover overrides both light and dark publication screenshots. */
  coverUrl?: string | null;
  previewImages?: CommunityPreviewImage[];
  introductionImages?: string[];
  author?: CommunityModelAuthor | null;
  authorName?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  featured?: boolean;
  likeCount?: number;
  favoriteCount?: number;
  revision?: number;
  version?: string | number | null;
  stats?: CommunityModelStats | null;
  status?: 'PUBLISHED' | 'HIDDEN' | 'PENDING' | string;
}

export interface CommunityModelDetail extends CommunityModel {
  revisionId?: string | number | null;
  version?: string | number | null;
  files?: Record<string, string> | null;
  renderTarget?: string | null;
  sourceCode?: string | null;
}

export interface CommunityModelListResponse {
  items: CommunityModel[];
  total?: number;
  page?: number;
  pageSize?: number;
}

/** Private cloud project created from an approved community revision. */
export interface CommunityModelForkResponse {
  id?: number;
  projectId: string;
}

/** Account-scoped interaction state; the public catalogue never embeds viewer identities. */
export interface CommunityModelViewerState {
  liked: boolean;
  favorited: boolean;
  likeCount: number;
  favoriteCount: number;
}

export type CommunitySort = 'featured' | 'popular' | 'latest';

export interface CommunityModelListQuery {
  q?: string;
  category?: string;
  sort?: CommunitySort;
  page?: number;
  pageSize?: number;
  status?: 'pending' | 'published' | 'hidden' | 'withdrawn';
}

export interface CreateCommunityModelRequest {
  title: string;
  description?: string;
  category?: string;
  tags?: string[];
  /** Source snapshot for the initial community revision. */
  files?: Record<string, string>;
  renderTarget?: string | null;
  sourceCode?: string;
  projectId?: string | null;
  introductionImageAssetIds?: string[];
  previewImages?: Array<{ view: CommunityImageView; theme?: CommunityImageTheme; assetId: string }>;
}
