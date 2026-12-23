// 模型社区在后端，桌面端没有：所有入口都关掉。
export function fetchCommunityAvailability(): Promise<boolean> {
  return Promise.resolve(false);
}

export function refreshCommunityAvailability(): Promise<boolean> {
  return Promise.resolve(false);
}

export function useCommunityAvailabilityState(): boolean | null {
  return false;
}

export function useCommunityEnabled(): boolean {
  return false;
}

export function resetCommunityAvailabilityForTests(): void {}
