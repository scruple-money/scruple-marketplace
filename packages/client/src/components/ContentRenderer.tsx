import React, { useMemo, useState } from 'react';
import {
  extractReferencedPubkeys,
  parseContent,
  type ContentBlock,
  type InlineNode,
} from '../lib/content';
import { copyToClipboard } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { merchantPath, navigate } from '../lib/routes';
import { useHydrateProfiles, useProfile } from '../state/useProfile';

export interface ContentRendererProps {
  content: string;
  onNavigate?: (path: string) => void;
  className?: string;
}

const NostrProfileChip: React.FC<{
  pubkey: string;
  bech32: string;
  onNavigate?: (path: string) => void;
}> = ({ pubkey, bech32, onNavigate }) => {
  const profile = useProfile(pubkey);
  const name = getDisplayName(pubkey, profile);
  const path = merchantPath(pubkey);
  const go = onNavigate ?? navigate;

  return (
    <a
      href={path}
      className="nostr-chip"
      title={`nostr:${bech32}`}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        go(path);
      }}
    >
      @{name}
    </a>
  );
};

const InlineImage: React.FC<{ url: string; alt: string }> = ({ url, alt }) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="content-link">
        {alt || url}
      </a>
    );
  }

  return (
    <figure className="inline-image-figure">
      <div className="inline-image-frame">
        <img
          src={url}
          alt={alt || 'Marketplace media'}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      </div>
    </figure>
  );
};

const CodeBlockView: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="code-block">
      <div className="code-block-chrome">
        <div className="code-chrome-left">
          <span className="code-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="code-lang">{lang || 'text'}</span>
        </div>
        <button type="button" className="code-copy-btn" onClick={() => void handleCopy()}>
          {copied ? 'COPIED ✓' : 'COPY'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
};

function renderInlineNodes(
  nodes: InlineNode[],
  keyPrefix: string,
  onNavigate?: (path: string) => void,
): React.ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'bold':
        return <strong key={key}>{renderInlineNodes(node.children, key, onNavigate)}</strong>;
      case 'italic':
        return <em key={key}>{renderInlineNodes(node.children, key, onNavigate)}</em>;
      case 'strike':
        return <del key={key}>{renderInlineNodes(node.children, key, onNavigate)}</del>;
      case 'code':
        return (
          <code key={key} className="inline-code">
            {node.code}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="content-link"
          >
            {node.label}
          </a>
        );
      case 'image':
        return <InlineImage key={key} url={node.url} alt={node.alt} />;
      case 'nostr_profile':
        return (
          <NostrProfileChip
            key={key}
            pubkey={node.pubkey}
            bech32={node.bech32}
            onNavigate={onNavigate}
          />
        );
      default:
        return null;
    }
  });
}

function renderBlocks(
  blocks: ContentBlock[],
  keyPrefix: string,
  onNavigate?: (path: string) => void,
): React.ReactNode[] {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b${idx}`;
    switch (block.type) {
      case 'heading':
        return block.level === 3 ? (
          <h3 key={key}>{renderInlineNodes(block.children, key, onNavigate)}</h3>
        ) : (
          <h4 key={key}>{renderInlineNodes(block.children, key, onNavigate)}</h4>
        );
      case 'paragraph':
        return (
          <p key={key} style={{ whiteSpace: 'pre-wrap' }}>
            {renderInlineNodes(block.children, key, onNavigate)}
          </p>
        );
      case 'codeblock':
        return <CodeBlockView key={key} lang={block.lang} code={block.code} />;
      case 'blockquote':
        return (
          <blockquote key={key} className="content-quote">
            {renderBlocks(block.blocks, key, onNavigate)}
          </blockquote>
        );
      case 'list':
        return block.ordered ? (
          <ol key={key}>
            {block.items.map((item, itemIdx) => (
              <li key={`${key}-li${itemIdx}`}>
                {renderInlineNodes(item, `${key}-li${itemIdx}`, onNavigate)}
              </li>
            ))}
          </ol>
        ) : (
          <ul key={key}>
            {block.items.map((item, itemIdx) => (
              <li key={`${key}-li${itemIdx}`}>
                {renderInlineNodes(item, `${key}-li${itemIdx}`, onNavigate)}
              </li>
            ))}
          </ul>
        );
      case 'image':
        return <InlineImage key={key} url={block.url} alt={block.alt} />;
      default:
        return null;
    }
  });
}

export const ContentRenderer: React.FC<ContentRendererProps> = ({
  content,
  onNavigate,
  className,
}) => {
  const blocks = useMemo(() => parseContent(content), [content]);
  const referencedPubkeys = useMemo(() => extractReferencedPubkeys(content), [content]);
  useHydrateProfiles(referencedPubkeys);

  return (
    <div className={`doc${className ? ` ${className}` : ''}`}>
      {renderBlocks(blocks, 'md', onNavigate)}
    </div>
  );
};
