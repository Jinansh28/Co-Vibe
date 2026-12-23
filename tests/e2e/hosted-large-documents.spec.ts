import { expect } from '@playwright/test';
import { largeDocumentScenario, waitForUnload } from '../acceptance/scenarios/largeDocuments.js';
import { hostedTest } from './hostedTest.js';

/**
 * BUG-029, for the SQLite storage of staging only. Production uses key-value storage with a
 * limit of 131,072 bytes, so a pass here says nothing about production documents.
 */
hostedTest(
  'hosted room keeps the last saved version of a large document',
  900_000,
  async (fixture) => {
    expect(fixture.target.storage, 'this test describes SQLite storage').toBe('sqlite');
    // Cloudflare documents 8 MB for one value. The scenario measures the real limit.
    await largeDocumentScenario(
      fixture,
      { nearBytes: 1_900_000, stepBytes: 1_000_000, maximumBytes: 9_500_000 },
      waitForUnload
    );
  }
);
