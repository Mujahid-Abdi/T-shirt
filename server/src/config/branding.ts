import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));

export function resolveBrandingAsset(filename: string): string | null {
  const candidates = [
    resolve(currentDir, '../../../dashboard/public/branding', filename),
    resolve(process.cwd(), '../dashboard/public/branding', filename),
    resolve(process.cwd(), 'dashboard/public/branding', filename),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
