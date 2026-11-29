import {
  Component,
  cloneElement,
  createElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Streamdown } from 'streamdown';
import { code } from '@streamdown/code';
import { createMathPlugin } from '@streamdown/math';
import { createMermaidPlugin } from '@streamdown/mermaid';
import { UiButton } from './UiButton';
import './streamdown.css';

const mathPlugin = createMathPlugin({ singleDollarTextMath: false });
const mermaidPlugin = createMermaidPlugin({
  config: {
    securityLevel: 'strict',
    startOnLoad: false,
    htmlLabels: false,
  },
});

const plugins = {
  code,
  math: mathPlugin,
  mermaid: mermaidPlugin,
};

function sanitizeLanguage(className?: string): string {
  if (!className) return '';
  const match = /\blanguage-([a-zA-Z0-9_+-]{1,32})\b/.exec(className);
  return match?.[1] ? match[1].toLowerCase() : '';
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractNodeText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return '';
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mql.matches);
    sync();
    mql.addEventListener?.('change', sync);
    return () => mql.removeEventListener?.('change', sync);
  }, []);

  return reduced;
}

function CodeBlockWithCopy({ language, codeText }: { language: string; codeText: string }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'unavailable'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    const showTemporary = (next: 'copied' | 'unavailable') => {
      setCopyState(next);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopyState('idle');
      }, 1500);
    };
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      showTemporary('unavailable');
      return;
    }
    try {
      await navigator.clipboard.writeText(codeText);
      showTemporary('copied');
    } catch {
      showTemporary('unavailable');
    }
  }

  return (
    <div className="vl-code-block" data-language={language || undefined}>
      <div className="vl-code-block__header">
        {language ? (
          <span className="vl-code-block__lang">{language}</span>
        ) : (
          <span className="vl-code-block__lang" aria-hidden="true" />
        )}
        <UiButton
          variant="ghost"
          icon={copyState === 'copied' ? 'check' : copyState === 'unavailable' ? 'warning' : 'copy'}
          iconSize={16}
          className="vl-code-block__copy"
          onClick={() => void handleCopy()}
        >
          {copyState === 'copied' ? 'Copied' : copyState === 'unavailable' ? 'Unavailable' : 'Copy code'}
        </UiButton>
      </div>
      <pre className="vl-markdown__pre">
        <code>{codeText}</code>
      </pre>
    </div>
  );
}

const safeComponents = {
  h1: ({ children }: { children?: ReactNode | undefined }) => createElement('h3', null, children),
  h2: ({ children }: { children?: ReactNode | undefined }) => createElement('h4', null, children),
  h3: ({ children }: { children?: ReactNode | undefined }) => createElement('h5', null, children),
  h4: ({ children }: { children?: ReactNode | undefined }) => createElement('h6', null, children),
  h5: ({ children }: { children?: ReactNode | undefined }) => createElement('h6', null, children),
  h6: ({ children }: { children?: ReactNode | undefined }) => createElement('h6', null, children),
  a: ({ children }: { children?: ReactNode | undefined }) => createElement('span', null, children),
  img: ({ alt }: { alt?: string | undefined }) =>
    createElement('span', null, alt ? `[image: ${alt}]` : '[image blocked]'),
  th: ({ children }: { children?: ReactNode | undefined }) =>
    createElement('th', { scope: 'col' }, children),
  pre: ({ children }: { children?: ReactNode | undefined }) => {
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      const language = sanitizeLanguage(children.props.className);
      if (language === 'mermaid') {
        return cloneElement(children as ReactElement<Record<string, unknown>>, {
          'data-block': 'true',
        });
      }
      const rawCode = extractNodeText(children.props.children).replace(/\n$/, '');
      return <CodeBlockWithCopy language={language} codeText={rawCode} />;
    }
    const rawCode = extractNodeText(children).replace(/\n$/, '');
    return <CodeBlockWithCopy language="" codeText={rawCode} />;
  },
};

class SafeBoundary extends Component<
  { resetKey: string; fallback: ReactNode; children: ReactNode },
  { failed: boolean; failedKey: string }
> {
  override state = { failed: false, failedKey: '' };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: { failed: boolean; failedKey: string },
  ) {
    if (state.failed && state.failedKey !== props.resetKey) {
      return { failed: false, failedKey: props.resetKey };
    }
    if (!state.failed && state.failedKey !== props.resetKey) {
      return { failedKey: props.resetKey };
    }
    return null;
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export default function StreamdownRenderer({
  text,
  streaming,
  fallback,
}: {
  text: string;
  streaming: boolean;
  fallback: ReactNode;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const animating = streaming && !reducedMotion;

  return (
    <SafeBoundary resetKey={text} fallback={fallback}>
      <div className="vl-streamdown" data-animating={animating ? 'true' : 'false'}>
        <Streamdown
          mode={streaming ? 'streaming' : 'static'}
          isAnimating={animating}
          controls={false}
          skipHtml={true}
          urlTransform={() => ''}
          plugins={plugins}
          components={safeComponents}
        >
          {text}
        </Streamdown>
      </div>
    </SafeBoundary>
  );
}
