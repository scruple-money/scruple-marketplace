import { describe, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
import {
  extractReferencedPubkeys,
  isSafeHttpLink,
  isSafeImageUrl,
  parseContent,
  parseInline,
  summarizeExcerpt,
} from '../src/lib/content';

describe('Safe Markdown parser & XSS sanitization', () => {
  it('blocks javascript:, data:, and vbscript: URLs in markdown links and images', () => {
    expect(isSafeHttpLink('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpLink('JAVASCRIPT:alert(1)')).toBe(false);
    expect(isSafeHttpLink('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeHttpLink('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeHttpLink('https://scruple.money')).toBe(true);

    expect(isSafeImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeImageUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBe(false);
    expect(isSafeImageUrl('/media/abcdef0123456789.png')).toBe(true);
    expect(isSafeImageUrl('https://marketplace.scruple.money/media/abc.webp')).toBe(true);

    const nodes = parseInline(
      '[Click me](javascript:alert(1)) and [Payload](data:text/html,<script>x</script>) and ![bad](javascript:alert(2))',
    );

    // Zero link or image nodes should be produced for dangerous schemes
    expect(nodes.some((n) => n.type === 'link')).toBe(false);
    expect(nodes.some((n) => n.type === 'image')).toBe(false);
    const combinedText = nodes
      .filter((n): n is { type: 'text'; text: string } => n.type === 'text')
      .map((n) => n.text)
      .join('');
    expect(combinedText).toContain('Click me');
    expect(combinedText).toContain('Payload');
  });

  it('keeps raw HTML tags strictly inert as plain text nodes (never parsed as HTML)', () => {
    const xssInput = '<script>alert("xss")</script>\n\n<img src=x onerror=alert(1)>';
    const blocks = parseContent(xssInput);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      children: [{ type: 'text', text: '<script>alert("xss")</script>' }],
    });
    expect(blocks[1]).toEqual({
      type: 'paragraph',
      children: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }],
    });
  });

  it('parses headings, lists, blockquotes, code blocks, safe links, /media images, and nostr:npub chips', () => {
    const pk = '11'.repeat(32);
    const npub = nip19.npubEncode(pk);
    const md = [
      '## Fixed-Scope Security Audit',
      '',
      'Includes **full review** of *Rust* and `TypeScript` modules.',
      '',
      '> Non-custodial settlement over L1 or SIP-0002 eCash.',
      '',
      '- Threat model review',
      '- Final written report',
      '',
      '```bash',
      'scruple-cash send --amount 50000000',
      '```',
      '',
      '![Preview](/media/0123456789abcdef.png)',
      '',
      `Contact nostr:${npub} or visit [Scruple](https://scruple.money).`,
    ].join('\n');

    const blocks = parseContent(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'blockquote',
      'list',
      'codeblock',
      'image',
      'paragraph',
    ]);

    const imgBlock = blocks[5];
    expect(imgBlock).toEqual({
      type: 'image',
      url: '/media/0123456789abcdef.png',
      alt: 'Preview',
    });

    const refs = extractReferencedPubkeys(md);
    expect(refs).toEqual([pk]);

    const excerpt = summarizeExcerpt(md, 90);
    expect(excerpt).not.toContain('```');
    expect(excerpt).toContain('Fixed-Scope Security Audit');
  });
});
