import { createContext, type ReactNode } from 'react';

export interface DialogStep {
  title: string;
  body: ReactNode;
  cancel?: () => void;
  confirm?: string;
  apply?: () => void;
  secondary?: ReactNode;
}

export const RecoveryContext = createContext<{
  step?: DialogStep;
  setHosted: (hosted: boolean) => void;
}>({ setHosted: () => {} });
