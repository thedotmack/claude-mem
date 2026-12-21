/** The local viewer owns transport, navigation and markup sanitation. */
export function mountProfile(root: ShadowRoot, profile: object, options: {
  integrated: true;
  navigation: { current(): string | null; select(name: string): void };
  savePreferences?: (choices: Record<string, 'confirm' | 'suppress' | 'reset'>) => Promise<
    Record<string, { review: null | { confirmed: boolean; at: number }; paused: boolean }>
  >;
  scrollToTop: () => void;
  sanitize: (markup: string) => string;
}): () => void;
