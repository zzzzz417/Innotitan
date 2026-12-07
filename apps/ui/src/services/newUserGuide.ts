export const NEW_USER_GUIDE_STORAGE_KEY = 'innocad-studio-new-user-guide-v1';
export const NEW_USER_GUIDE_VERSION = 1;

export const NEW_USER_GUIDE_STEPS = [
  'create-project',
  'start-conversation',
  'conversation-strength',
  'parameter-entry',
  'parameters',
  'print-check',
  'print-check-content',
  'export-model',
  'export-confirm',
  'plan-credits',
] as const;

export type NewUserGuideStep = (typeof NEW_USER_GUIDE_STEPS)[number];
export type NewUserGuideStatus = 'unseen' | 'active' | 'completed' | 'skipped';

export interface NewUserGuideState {
  version: typeof NEW_USER_GUIDE_VERSION;
  status: NewUserGuideStatus;
  currentStep: NewUserGuideStep;
}

const DEFAULT_NEW_USER_GUIDE_STATE: NewUserGuideState = {
  version: NEW_USER_GUIDE_VERSION,
  status: 'unseen',
  currentStep: NEW_USER_GUIDE_STEPS[0],
};

export function createNewUserGuideState(
  currentStep: NewUserGuideStep = NEW_USER_GUIDE_STEPS[0]
): NewUserGuideState {
  return {
    version: NEW_USER_GUIDE_VERSION,
    status: 'active',
    currentStep,
  };
}

export function createNewUserGuideInvitationState(): NewUserGuideState {
  return {
    version: NEW_USER_GUIDE_VERSION,
    status: 'unseen',
    currentStep: NEW_USER_GUIDE_STEPS[0],
  };
}

function isGuideStep(value: unknown): value is NewUserGuideStep {
  return NEW_USER_GUIDE_STEPS.includes(value as NewUserGuideStep);
}

function isGuideStatus(value: unknown): value is NewUserGuideStatus {
  return value === 'unseen' || value === 'active' || value === 'completed' || value === 'skipped';
}

export function loadNewUserGuideState(): NewUserGuideState {
  try {
    const stored = localStorage.getItem(NEW_USER_GUIDE_STORAGE_KEY);
    if (!stored) return DEFAULT_NEW_USER_GUIDE_STATE;

    const parsed = JSON.parse(stored) as Partial<NewUserGuideState>;
    if (
      parsed.version !== NEW_USER_GUIDE_VERSION ||
      !isGuideStatus(parsed.status) ||
      !isGuideStep(parsed.currentStep)
    ) {
      return DEFAULT_NEW_USER_GUIDE_STATE;
    }

    return parsed as NewUserGuideState;
  } catch (error) {
    console.error('Failed to load the new user guide state:', error);
    return DEFAULT_NEW_USER_GUIDE_STATE;
  }
}

export function saveNewUserGuideState(state: NewUserGuideState): void {
  try {
    localStorage.setItem(NEW_USER_GUIDE_STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.error('Failed to save the new user guide state:', error);
  }
}

export function clearNewUserGuideState(): void {
  try {
    localStorage.removeItem(NEW_USER_GUIDE_STORAGE_KEY);
  } catch (error) {
    console.error('Failed to clear the new user guide state:', error);
  }
}
