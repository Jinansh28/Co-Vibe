import { expect } from '@playwright/test';
import { largeDocumentScenario, waitForUnload } from '../acceptance/scenarios/largeDocuments.js';
import { hostedTest } from './hostedTest.js';

/**
 * BUG-029, for the SQLite storage of staging only. Production uses key-value storage, which has
 * another limit for one value, so a pass here says nothing about production documents.
 */
hostedTest(
  'hosted room keeps the last saved version of a large document',
  900_000,
  async (fixture) => {
    expect(fixture.target.storage, 'this test describes SQLite storage').toBe('sqlite');
    // The room refuses more than 7.68 MB. The scenario measures the real limit.
    await largeDocumentScenario(
      fixture,
      { nearBytes: 1_900_000, stepBytes: 1_000_000, maximumBytes: 9_500_000 },
      waitForUnload
    );
  }
);
