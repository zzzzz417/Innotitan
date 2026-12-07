import { createContext, useContext } from 'react';
import {
  DEFAULT_COMMUNITY_SITE_CONFIG,
  type CommunitySiteConfig,
} from '../services/communitySiteConfig';
export const CommunitySiteConfigContext = createContext<CommunitySiteConfig>(
  DEFAULT_COMMUNITY_SITE_CONFIG
);
export function useCommunitySiteConfig() {
  return useContext(CommunitySiteConfigContext);
}
