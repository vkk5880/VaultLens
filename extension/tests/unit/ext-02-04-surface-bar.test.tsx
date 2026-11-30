// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtensionSurfaceBar } from '../../src/ui/ExtensionSurfaceBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const currentDir = dirname(fileURLToPath(import.meta.url));
const iconGeneratorScript = resolve(currentDir, '../../scripts/generate-icons.mjs');
const iconsDir = resolve(currentDir, '../../public/icons');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function parsePngChunks(buffer: Buffer): Array<{ type: string; data: Buffer }> {
  const chunks: Array<{ type: string; data: Buffer }> = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, data });
    offset += 12 + length;
  }
  return chunks;
}

describe('EXT02.04 — Deterministic MV3 PNG Icons & Shared ExtensionSurfaceBar Chrome', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('generates deterministic valid RGBA PNG icons for 16, 32, 48, and 128px with IHDR, IDAT, and IEND chunks', () => {
    execFileSync(process.execPath, [iconGeneratorScript]);
    const expectedSizes = [16, 32, 48, 128] as const;

    const firstPassBuffers = new Map<number, Buffer>();
    for (const size of expectedSizes) {
      const iconPath = resolve(iconsDir, `icon-${size}.png`);
      expect(existsSync(iconPath)).toBe(true);

      const bytes = readFileSync(iconPath);
      firstPassBuffers.set(size, bytes);

      expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

      const chunks = parsePngChunks(bytes);
      expect(chunks[0]?.type).toBe('IHDR');
      expect(chunks[chunks.length - 1]?.type).toBe('IEND');

      const ihdr = chunks[0]!.data;
      expect(ihdr.length).toBe(13);
      expect(ihdr.readUInt32BE(0)).toBe(size);
      expect(ihdr.readUInt32BE(4)).toBe(size);
      expect(ihdr[8]).toBe(8); // 8-bit depth
      expect(ihdr[9]).toBe(6); // RGBA color type

      const idatBuffers = chunks.filter(c => c.type === 'IDAT').map(c => c.data);
      expect(idatBuffers.length).toBeGreaterThan(0);
      const rawScanlines = inflateSync(Buffer.concat(idatBuffers));
      expect(rawScanlines.length).toBe(size * (1 + size * 4));
    }

    // Re-running generator yields byte-identical PNGs
    execFileSync(process.execPath, [iconGeneratorScript]);
    for (const size of expectedSizes) {
      const secondBytes = readFileSync(resolve(iconsDir, `icon-${size}.png`));
      expect(secondBytes.equals(firstPassBuffers.get(size)!)).toBe(true);
    }
  });

  it('renders Device Only vs Hybrid Ready privacy pill states and invokes onToggleDeviceOnly', () => {
    const onToggleDeviceOnly = vi.fn();

    act(() => {
      root.render(
        <ExtensionSurfaceBar
          surface="sidepanel"
          deviceOnly={true}
          vaultLocked={true}
          onToggleDeviceOnly={onToggleDeviceOnly}
        />,
      );
    });

    const pill = container.querySelector('[data-testid="ext-privacy-pill"]') as HTMLButtonElement | null;
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toContain('Device Only');

    act(() => {
      pill?.click();
    });
    expect(onToggleDeviceOnly).toHaveBeenCalledTimes(1);
    expect(onToggleDeviceOnly).toHaveBeenCalledWith(false);

    act(() => {
      root.render(
        <ExtensionSurfaceBar
          surface="sidepanel"
          deviceOnly={false}
          vaultLocked={true}
          onToggleDeviceOnly={onToggleDeviceOnly}
        />,
      );
    });

    expect(pill?.textContent).toContain('Hybrid Ready');
    act(() => {
      pill?.click();
    });
    expect(onToggleDeviceOnly).toHaveBeenCalledTimes(2);
    expect(onToggleDeviceOnly).toHaveBeenLastCalledWith(true);
  });

  it('renders Clip Page, Clip Table, Open Studio, and Lock Vault actions contextually and invokes callbacks', () => {
    const onClipPage = vi.fn();
    const onClipTable = vi.fn();
    const onOpenStudio = vi.fn();
    const onLockVault = vi.fn();

    // Locked Vault in Popup: Lock Vault hidden, Clip & Open Studio visible
    act(() => {
      root.render(
        <ExtensionSurfaceBar
          surface="popup"
          deviceOnly={true}
          vaultLocked={true}
          onClipPage={onClipPage}
          onClipTable={onClipTable}
          onOpenStudio={onOpenStudio}
          onLockVault={onLockVault}
        />,
      );
    });

    expect(container.querySelector('[data-testid="ext-lock-vault-btn"]')).toBeNull();

    const clipPageBtn = container.querySelector(
      '[data-testid="ext-clip-page-btn"]',
    ) as HTMLButtonElement | null;
    const clipTableBtn = container.querySelector(
      '[data-testid="ext-clip-table-btn"]',
    ) as HTMLButtonElement | null;
    const openStudioBtn = container.querySelector(
      '[data-testid="ext-open-studio-btn"]',
    ) as HTMLButtonElement | null;

    expect(clipPageBtn).not.toBeNull();
    expect(clipTableBtn).not.toBeNull();
    expect(openStudioBtn).not.toBeNull();

    act(() => {
      clipPageBtn?.click();
      clipTableBtn?.click();
      openStudioBtn?.click();
    });
    expect(onClipPage).toHaveBeenCalledTimes(1);
    expect(onClipTable).toHaveBeenCalledTimes(1);
    expect(onOpenStudio).toHaveBeenCalledTimes(1);

    // Unlocked Vault in Studio Tab: Lock Vault + Side Panel hint shown, Clip/Open Studio omitted
    act(() => {
      root.render(
        <ExtensionSurfaceBar
          surface="workspace"
          deviceOnly={true}
          vaultLocked={false}
          onLockVault={onLockVault}
        />,
      );
    });

    expect(container.querySelector('[data-testid="ext-clip-page-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="ext-open-studio-btn"]')).toBeNull();
    expect(container.textContent).toContain('Side Panel');

    const lockBtn = container.querySelector(
      '[data-testid="ext-lock-vault-btn"]',
    ) as HTMLButtonElement | null;
    expect(lockBtn).not.toBeNull();

    act(() => {
      lockBtn?.click();
    });
    expect(onLockVault).toHaveBeenCalledTimes(1);
  });

  it('maintains a persistent aria-live="polite" status region (never display: none) and announces status updates', () => {
    act(() => {
      root.render(
        <ExtensionSurfaceBar surface="sidepanel" deviceOnly={true} vaultLocked={true} />,
      );
    });

    const statusEl = container.querySelector(
      '[data-testid="ext-surface-status"]',
    ) as HTMLElement | null;
    expect(statusEl).not.toBeNull();
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');
    expect(window.getComputedStyle(statusEl!).display).not.toBe('none');

    act(() => {
      root.render(
        <ExtensionSurfaceBar
          surface="sidepanel"
          deviceOnly={true}
          vaultLocked={true}
          statusMessage="Vault locked across all views"
          statusTone="privacy"
        />,
      );
    });

    expect(statusEl?.textContent).toContain('Vault locked across all views');
    expect(window.getComputedStyle(statusEl!).display).not.toBe('none');
  });
});
