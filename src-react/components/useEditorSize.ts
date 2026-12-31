import { useRef, useState } from 'react';

// Measure only on mode switches so short forms can size themselves on first open.
export function useEditorSize<T extends HTMLElement = HTMLDivElement>(mobile: boolean) {
  const ref = useRef<T>(null);
  const [height, setHeight] = useState<number>();
  const lockHeight = () => {
    if (!mobile && ref.current) setHeight(ref.current.getBoundingClientRect().height);
  };
  return { ref, lockHeight, height: mobile ? '100%' : height, maxHeight: mobile ? undefined : '80dvh' };
}

export const editorScrollStyles = {
  root: { display: 'flex', flexDirection: 'column' },
  viewport: { height: 'auto', flex: '1 1 auto', minHeight: 0 },
} as const;
