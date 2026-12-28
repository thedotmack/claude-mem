import { describe, expect, it } from 'bun:test';
import { stripWrapperFence } from '../../scripts/translate-readme/wrapper-fence';

describe('stripWrapperFence', () => {
  const document = '# Title\n\n```bash\nnpm install\n```';

  it('keeps the closing fence of a document that ends in a code block', () => {
    expect(stripWrapperFence(`${document}\n`)).toBe(document);
  });

  it.each(['```markdown', '```md', '```'])('removes a %s wrapper around the whole document', (opening) => {
    expect(stripWrapperFence(`${opening}\n${document}\n\`\`\`\n`)).toBe(document);
  });
});
