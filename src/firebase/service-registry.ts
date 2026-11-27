export type ServiceDisposer = () => void | Promise<void>;

/** Owns one disposable generation. Registration after revocation is forbidden. */
export class ServiceRegistry {
 #controller = new AbortController();
 #services = new Map<string, ServiceDisposer>();
 #closing: Promise<boolean> | undefined;
 get signal(): AbortSignal { return this.#controller.signal; }
 add(name: string, dispose: ServiceDisposer): void {
  if (this.signal.aborted || this.#services.has(name)) throw new Error('POLICY_DENIED');
  this.#services.set(name, dispose);
 }
 closeAdmission(): void { this.#controller.abort(); }
 dispose(): Promise<boolean> {
  this.closeAdmission();
  if (!this.#closing) {
   const services = [...this.#services.values()].reverse();
   this.#services.clear();
   this.#closing = (async () => {
    let clean = true;
    for (const close of services) {
     try { await close(); } catch { clean = false; }
    }
    return clean;
   })();
  }
  return this.#closing;
 }
}
