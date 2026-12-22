/** Walk permitted import edges inside one exported project. */
export function explainChanges(map: {
  files: string[];
  imports: number[][];
  pairs: number[][];
}, limit?: number): {
  visits: number;
  pairs: Map<string, {
    a: number;
    b: number;
    spanning: boolean;
    kind: 'direct' | 'path' | 'dependency' | 'importer' | 'unresolved' | 'limited';
    nodes: number[];
  }>;
};

/** The local viewer owns transport, navigation and markup sanitation. */
export function mountProfile(root: ShadowRoot, profile: object, options: {
  integrated: true;
  delivery?: 'local' | 'paths' | 'preview' | 'continuity';
  navigation: {
    current(): string | null;
    select(name: string): void;
    reviewWorkspace?: (label: string) => void;
    focusPreference?: string;
    findCheckout?: (refs: string[]) => void;
    checkoutRefs?: readonly string[];
  };
  preview?: (project: number, prompt: string, signal: AbortSignal) => Promise<string>;
  saveDecision?: (input: {
    project: number;
    path: string;
    approach: string;
    reason: string;
    evidence: string;
    share: boolean;
  }) => Promise<{
    id: number;
    lessons: Array<{
      id: number;
      path: string;
      kind: 'decision' | 'success' | 'failure';
      approach: string;
      reason: string;
      evidence: string;
      share: boolean;
      status: 'current' | 'changed' | 'removed' | 'superseded';
      at?: number;
    }>;
  }>;
  savePreferences?: (choices: Record<string, 'confirm' | 'suppress' | 'reset'>) => Promise<
    Record<string, { review: null | { confirmed: boolean; at: number }; paused: boolean }>
  >;
  saveRecord?: (record: { ref: number; at: number; action: 'pin' | 'hide' | 'reset' }) => Promise<
    Record<string, { at: number; action: 'pin' | 'hide' }>
  >;
  scrollToTop: () => void;
  sanitize: (markup: string) => string;
}): () => void;
