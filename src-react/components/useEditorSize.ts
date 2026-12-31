import { useRef } from 'react';

export function useEditorSize(mobile: boolean) {
  const positions = useRef({ edit: 0, preview: 0 });
  const viewport = (mode: 'edit' | 'preview') => ({
    viewportRef: (node: HTMLDivElement | null) => {
      if (!node) return;
      node.scrollTop = positions.current[mode];
      return () => { positions.current[mode] = node.scrollTop; };
    },
  });
  return { viewport, height: mobile ? '100%' : undefined, maxHeight: mobile ? undefined : '80dvh' };
}

export const editorScrollStyles = {
  root: { display: 'flex', flexDirection: 'column' },
  viewport: { height: 'auto', flex: '1 1 auto', minHeight: 0 },
} as const;
