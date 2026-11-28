import { Component, createElement } from 'react';
import type { ReactNode } from 'react';
import { Streamdown } from 'streamdown';
import { code } from '@streamdown/code';
import { createMathPlugin } from '@streamdown/math';
import { createMermaidPlugin } from '@streamdown/mermaid';
import 'streamdown/styles.css';
import 'katex/dist/katex.min.css';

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
};

class SafeBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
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
  return (
    <SafeBoundary fallback={fallback}>
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        controls={false}
        skipHtml={true}
        urlTransform={() => ''}
        plugins={plugins}
        components={safeComponents}
      >
        {text}
      </Streamdown>
    </SafeBoundary>
  );
}
