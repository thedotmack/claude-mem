// SPDX-License-Identifier: Apache-2.0
// Layer 3's job key only stops paying twice for one job, and names the learned
// node the same on every device. It never decides that a job is covered.
import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { isTopOfMindNodeKey } from '../../../src/services/top-of-mind/top-of-mind.js';
import { learnedNodeKey, topOfMindJobKey, topOfMindJobWords } from '../../../src/services/top-of-mind/layer3-store.js';

describe('layer 3 job key', () => {
  it('drops filler, case and order, so paraphrases of one job share a key', () => {
    expect(topOfMindJobWords('Publish the blog post')).toEqual(['blog', 'post', 'publish']);
    expect(topOfMindJobKey('publish a blog post')).toBe(topOfMindJobKey('Publish the blog post'));
    expect(topOfMindJobKey('post, blog: publish!')).toBe(topOfMindJobKey('publish a blog post'));
    expect(topOfMindJobKey('publish a blog post')).toBe(createHash('sha256').update('blog post publish').digest('hex').slice(0, 16));
  });

  it('tells different jobs apart', () => {
    expect(topOfMindJobKey('publish a blog post')).not.toBe(topOfMindJobKey('publish a podcast episode'));
    expect(topOfMindJobKey('rotate the signing key')).not.toBe(topOfMindJobKey('rotate the api key'));
  });

  it('still keys a job made only of filler words', () => {
    expect(topOfMindJobKey('what about that')).toMatch(/^[0-9a-f]{16}$/);
    expect(topOfMindJobKey('what about that')).not.toBe(topOfMindJobKey('what about this'));
  });
});

describe('learned node key', () => {
  it('is a valid node key, the same for paraphrases, with the key hash on the end', () => {
    const node = learnedNodeKey('Publish the blog post');
    expect(node).toBe(`learned-blog-post-publish-${topOfMindJobKey('publish a blog post').slice(0, 6)}`);
    expect(learnedNodeKey('publish a blog post')).toBe(node);
    expect(isTopOfMindNodeKey(node)).toBe(true);
  });

  it('differs for different jobs and stays short and valid for long or non-ASCII jobs', () => {
    expect(learnedNodeKey('publish a blog post')).not.toBe(learnedNodeKey('publish a podcast episode'));
    const long = learnedNodeKey('reconcile the quarterly infrastructure invoices against every vendor contract and purchase order');
    expect(long.length).toBeLessThanOrEqual(60);
    expect(isTopOfMindNodeKey(long)).toBe(true);
    const accented = learnedNodeKey('déployer la préproduction');
    expect(isTopOfMindNodeKey(accented)).toBe(true);
    expect(learnedNodeKey('日本語のブログを書く')).toMatch(/^learned-[0-9a-f]{12}$/);
  });
});
