import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// findBy... and waitFor give up after this long. The default (1 s) is too short when all
// 30 test files run at once on a busy PC, which made a few tests fail at random.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  // Database tests run in the "node" environment, which has no DOM.
  if (typeof document === 'undefined') return;
  cleanup();
  localStorage.clear();
  delete document.body.dataset.navigated;
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.textSize;
});
