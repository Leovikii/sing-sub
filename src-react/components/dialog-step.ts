import { createContext, type ReactNode } from 'react';

export interface DialogStep {
  body: string;
  cancel: () => void;
  confirm: string;
  apply: () => void;
  secondary?: ReactNode;
}

export const RecoveryContext = createContext<{
  step?: { title: string; body: ReactNode };
  setHosted: (hosted: boolean) => void;
}>({ setHosted: () => {} });
