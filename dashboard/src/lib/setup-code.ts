import fs from 'fs';
import { timingSafeEqual } from 'crypto';
import { stateFilePaths } from './state-storage';

// The first account on a new server is its owner. So that the person who
// installed the server is the one who creates it, the installer leaves a setup
// code in the state directory and shows it once, at the end of the install.
// Creating the first account asks for that code. A server with no code file
// (a source checkout, an install from before this existed) is not asked.
const FILE = 'setup_code.json';

const clean = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

function codeFile(): string | null {
  return stateFilePaths(FILE).find((p) => fs.existsSync(p)) ?? null;
}

export function setupCodeRequired(): boolean {
  return codeFile() !== null;
}

/** True when no code is asked for, or when `given` is the server's code. */
export function setupCodeAccepted(given: string): boolean {
  const file = codeFile();
  if (!file) return true;
  let expected = '';
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { code?: unknown };
    expected = typeof raw.code === 'string' ? clean(raw.code) : '';
  } catch {
    // A code file that cannot be read never opens setup to everyone.
    return false;
  }
  const candidate = clean(given);
  if (expected.length < 8 || candidate.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
}

/** The code has done its job once the owner exists. */
export function forgetSetupCode(): void {
  for (const p of stateFilePaths(FILE)) {
    try { fs.unlinkSync(p); } catch { /* not there */ }
  }
}
