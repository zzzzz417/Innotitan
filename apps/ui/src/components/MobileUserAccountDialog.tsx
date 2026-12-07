import { UserAccountDialog } from './UserAccountDialog';

interface MobileUserAccountDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenPreferences?: () => void;
  focusRedemption?: boolean;
}

/**
 * Phone-only account entry point. The explicit mobile layout flag keeps the
 * full-screen navigation and responsive styles out of the desktop Web dialog.
 */
export function MobileUserAccountDialog(props: MobileUserAccountDialogProps) {
  return <UserAccountDialog {...props} mobileLayout />;
}
