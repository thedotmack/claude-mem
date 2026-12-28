import type { Menu } from './core.mjs';
export interface PublicRules {
  answer(part: string): string;
  storyBlock(story: unknown, was?: string[]): string | null;
  openParts(story: unknown): string[];
  likes(): { title: string; entries: { id: string; name: string; now: string }[] }[];
}
export function rules(meText: string, choicesText: string, menu: Menu): PublicRules;
