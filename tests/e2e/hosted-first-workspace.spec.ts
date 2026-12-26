import { firstWorkspaceScenario } from '../acceptance/scenarios/firstWorkspace.js';
import { hostedTest } from './hostedTest.js';

/** The published site in two browser contexts, which stand in for two people. */
hostedTest(
  'hosted first visits at the same moment open one workspace',
  240_000,
  (fixture, browser) =>
    firstWorkspaceScenario(fixture, async () =>
      (
        await browser.newContext({
          baseURL: fixture.target.web,
          viewport: { width: 1440, height: 900 },
        })
      ).newPage()
    )
);
