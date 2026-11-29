import { createElement, Fragment, lazy, Suspense, useEffect, useState } from 'react';
import { canUseStreamdown, parseSafeMarkdown, safeInline } from '../core/policy/safe-content';
import './streamdown.css';

const StreamdownRenderer = lazy(() => import('./StreamdownRenderer'));

function inline(text: string) {
  return safeInline(text).map((part, i) =>
    part.kind === 'text' ? (
      <Fragment key={i}>{part.text}</Fragment>
    ) : (
      createElement(part.kind === 'emphasis' ? 'em' : part.kind, { key: i }, part.text)
    ),
  );
}

function LiteralMarkdown({ text }: { text: string }) {
  const blocks = parseSafeMarkdown(text);
  if (!blocks) return <p role="status">Content exceeds the local preview limit.</p>;
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'heading':
            return createElement(
              'h' + Math.min(6, block.level + 2),
              { key: index, className: 'vl-markdown__heading' },
              inline(block.text),
            );
          case 'code':
            return (
              <pre key={index} className="vl-markdown__pre" style={{ overflowX: 'auto' }}>
                <code>{block.text}</code>
              </pre>
            );
          case 'paragraph':
            return (
              <p key={index} className="vl-markdown__p" style={{ whiteSpace: 'pre-wrap' }}>
                {inline(block.text)}
              </p>
            );
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
              <Tag key={index} className="vl-markdown__list">
                {block.items.map((item, i) => (
                  <li key={i}>{inline(item)}</li>
                ))}
              </Tag>
            );
          }
          case 'table':
            return (
              <div key={index} className="vl-markdown__table-wrap" style={{ overflowX: 'auto' }}>
                <table className="vl-markdown__table">
                  <thead>
                    <tr>
                      {block.header.map((cell, i) => (
                        <th key={i} scope="col">
                          {inline(cell)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) => (
                          <td key={j}>{inline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </>
  );
}

/**
 * Safe Markdown renderer governed strictly by safe-content.ts:
 * - Zero remote fetches, zero raw HTML, zero active links/images/SVG/scripts.
 * - Any block failing safety checks renders via the pure literal fallback.
 * - Client-only Streamdown enhancement activates only for verified-safe content.
 */
export function SafeMarkdown({
  text,
  streaming = false,
  enhanced = false,
}: {
  text: string;
  streaming?: boolean;
  enhanced?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  const blocks = parseSafeMarkdown(text);
  if (!blocks) return <p role="status">Content exceeds the local preview limit.</p>;

  const fallback = <LiteralMarkdown text={text} />;
  const allowEnhanced = mounted && (enhanced || streaming) && canUseStreamdown(text);

  return (
    <div aria-label="Markdown preview" className="vl-markdown" style={{ overflowWrap: 'anywhere' }}>
      {allowEnhanced ? (
        <Suspense fallback={fallback}>
          <StreamdownRenderer text={text} streaming={streaming} fallback={fallback} />
        </Suspense>
      ) : (
        fallback
      )}
    </div>
  );
}
