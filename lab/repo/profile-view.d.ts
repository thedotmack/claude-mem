/** The local viewer owns transport, navigation and markup sanitation. */
export function mountProfile(root: ShadowRoot, profile: object, options: {
  integrated: true;
  delivery?: 'local' | 'paths' | 'preview' | 'continuity';
  navigation: { current(): string | null; select(name: string): void };
  savePreferences?: (choices: Record<string, 'confirm' | 'suppress' | 'reset'>) => Promise<
    Record<string, { review: null | { confirmed: boolean; at: number }; paused: boolean }>
  >;
  saveRecord?: (record: { ref: number; at: number; action: 'pin' | 'hide' | 'reset' }) => Promise<
    Record<string, { at: number; action: 'pin' | 'hide' }>
  >;
  scrollToTop: () => void;
  sanitize: (markup: string) => string;
}): () => void;
