import { SettingsDialog, type SettingsDialogProps } from './SettingsDialog';

type MobileSettingsDialogProps = Omit<SettingsDialogProps, 'layout'>;

/** Phone-only Web settings surface. Desktop keeps the established SettingsDialog shell. */
export function MobileSettingsDialog(props: MobileSettingsDialogProps) {
  return <SettingsDialog {...props} layout="mobile" />;
}
