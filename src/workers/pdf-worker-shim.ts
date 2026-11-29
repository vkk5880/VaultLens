/** Must execute before pdfjs-dist/build/pdf.worker.mjs so its top-level worker handshake does not leak onto the VaultLens RPC port. */
if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  const rawPostMessage = self.postMessage.bind(self);
  const filterPdfInternal = (msg: unknown) =>
    Boolean(
      msg &&
        typeof msg === 'object' &&
        (msg as { sourceName?: unknown }).sourceName === 'worker' &&
        (msg as { targetName?: unknown }).targetName === 'main',
    );
  self.postMessage = ((message: unknown, transferOrOptions?: unknown) => {
    if (filterPdfInternal(message)) return;
    if (Array.isArray(transferOrOptions)) {
      rawPostMessage(message, transferOrOptions as Transferable[]);
    } else if (transferOrOptions !== undefined) {
      rawPostMessage(message, transferOrOptions as StructuredSerializeOptions);
    } else {
      rawPostMessage(message);
    }
  }) as typeof self.postMessage;
}
