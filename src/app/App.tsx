import {LocalKnowledge} from '../components/LocalKnowledge';
export function App() {
 return <main aria-label="VaultLens workspace">
  <header><h1>VaultLens</h1><p>Privacy-first knowledge workspace</p></header>
  <p role="status">Device Only: on by default. AI is not configured.</p>
  <LocalKnowledge/>
  <section aria-label="Chat composer">
   <label htmlFor="composer">Message</label>
   <textarea id="composer" placeholder="AI is not available yet" disabled />
   <button type="button" disabled>Send</button>
  </section>
 </main>;
}
