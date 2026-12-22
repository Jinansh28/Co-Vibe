import { test, expect, type Page } from '@playwright/test';

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required E2E environment variable ${name}. ` +
        'Configure E2E_BASE_URL, E2E_USER_EMAIL, and E2E_USER_PASSWORD against a live frontend + Worker API + Supabase + Runtime environment.'
    );
  }
  return value;
}

async function signInUser(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/');

  const projectsPage = page.getByTestId('projects-page');
  const emailInput = page.locator('#email');
  await Promise.race([
    projectsPage.waitFor({ state: 'visible', timeout: 15_000 }),
    emailInput.waitFor({ state: 'visible', timeout: 15_000 }),
  ]);

  if (await projectsPage.isVisible()) {
    return;
  }

  await emailInput.fill(email);
  await page.locator('#password').fill(password);
  await page.locator('button[type="submit"]').click();
  await expect(projectsPage).toBeVisible({ timeout: 20_000 });
}

async function readNormalizedEditorText(page: Page): Promise<string> {
  const text = await page.locator('.monaco-editor .view-lines').first().innerText();
  return text.replace(/\u00a0/g, ' ').trim();
}

async function pairRuntimeInBrowser(page: Page): Promise<void> {
  const statusBadge = page.getByTestId('runtime-status-badge');
  await expect(statusBadge).toBeVisible();
  await expect
    .poll(() => statusBadge.getAttribute('data-connection-state'), { timeout: 15_000 })
    .toMatch(/^(connected|disconnected|lost|error)$/);
  if ((await statusBadge.getAttribute('data-connection-state')) !== 'connected') {
    await statusBadge.click();
    await page.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
  }
  await expect(
    statusBadge,
    'Enter the code shown in the browser into the local runtime terminal'
  ).toHaveAttribute('data-connection-state', 'connected', { timeout: 60_000 });
  const dialog = page.getByTestId('runtime-connection-dialog');
  if (await dialog.isVisible())
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
}

test.use({ trace: 'off' });

test.describe('End-to-End Workspace Lifecycle (BUG-021)', () => {
  test('authenticates, creates project, pairs runtime, syncs multi-client Yjs edits, and reviews AI agent diff', async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    test.skip(
      !['E2E_USER_EMAIL', 'E2E_USER_PASSWORD', 'E2E_USER_B_EMAIL', 'E2E_USER_B_PASSWORD'].every(
        (name) => process.env[name]?.trim()
      ),
      'Dedicated two-account staged environment is required.'
    );
    const email = requireEnv('E2E_USER_EMAIL');
    const password = requireEnv('E2E_USER_PASSWORD');
    const userBEmail = requireEnv('E2E_USER_B_EMAIL');
    const userBPassword = requireEnv('E2E_USER_B_PASSWORD');
    expect(userBEmail.toLowerCase()).not.toBe(email.toLowerCase());
    const diffAction = process.env.E2E_DIFF_ACTION === 'reject' ? 'reject' : 'accept';

    const projectName = `E2E Project ${Date.now()}`;
    const targetFileName = `e2e-collab-${Date.now()}.ts`;
    let joinCode: string | null = null;

    await test.step('1. Authenticate / enter session', async () => {
      await signInUser(page, email, password);
    });

    await test.step('2. Create project in ProjectsPage / CreateProjectModal and verify project card', async () => {
      await page.getByTestId('create-project-btn').click();
      await expect(page.getByTestId('create-project-modal')).toBeVisible();

      await page.locator('#projectName').fill(projectName);
      await page
        .locator('#projectDescription')
        .fill('Playwright E2E collaborative workspace lifecycle test');
      await page.getByTestId('create-project-submit-btn').click();

      await expect(page.getByTestId('app-layout')).toBeVisible({ timeout: 15_000 });

      // Navigate back to Projects dashboard to assert the project card renders cleanly
      await page.getByRole('button', { name: 'Back to Projects' }).click();
      await expect(page.getByTestId('projects-page')).toBeVisible();

      const projectCard = page.locator('[data-testid^="project-card-"]', { hasText: projectName });
      await expect(projectCard).toBeVisible();

      const codeButton = projectCard.locator('button[aria-label^="Copy collaboration code "]');
      if ((await codeButton.count()) > 0) {
        const aria = await codeButton.first().getAttribute('aria-label');
        joinCode = aria?.replace('Copy collaboration code ', '').trim() || null;
      }

      await projectCard.getByRole('button', { name: `Open workspace for ${projectName}` }).click();
      await expect(page.getByTestId('app-layout')).toBeVisible();
    });

    await test.step('3. Verify runtime pairing / status in TopBar', async () => {
      await pairRuntimeInBrowser(page);
    });

    await test.step('4. Open workspace, create/select file in FileTree, and verify Monaco mounts', async () => {
      const sidebar = page.getByTestId('sidebar-panel');
      if (!(await sidebar.isVisible())) {
        await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
      }
      await expect(sidebar).toBeVisible();

      await sidebar.getByRole('button', { name: 'New File' }).first().click();
      const inlineInput = sidebar.locator('input[type="text"]').first();
      await expect(inlineInput).toBeVisible();
      await inlineInput.fill(targetFileName);
      await inlineInput.press('Enter');

      const createdFileItem = sidebar.getByText(targetFileName, { exact: true });
      await expect(createdFileItem).toBeVisible({ timeout: 10_000 });
      await createdFileItem.click();

      await expect(page.getByTestId('active-editor-tab')).toContainText(targetFileName);
      await expect(page.getByTestId('monaco-editor-container')).toBeVisible();
      await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 20_000 });
    });

    await test.step('5. Perform concurrent Yjs edits across two browser contexts and assert convergence', async () => {
      await expect(
        page.getByTestId('editor-pane').getByText('Synchronized', { exact: true })
      ).toBeVisible({
        timeout: 15_000,
      });

      const contextB = await browser.newContext();
      const pageB = await contextB.newPage();

      try {
        await signInUser(pageB, userBEmail, userBPassword);

        if (!joinCode) throw new Error('Owner did not receive a collaboration code');
        await pageB.getByTestId('join-project-btn').click();
        await expect(pageB.getByTestId('join-project-modal')).toBeVisible();
        await pageB.locator('#joinCode').fill(joinCode);
        await pageB.getByTestId('join-project-submit-btn').click();

        await expect(pageB.getByTestId('app-layout')).toBeVisible({ timeout: 15_000 });
        await pairRuntimeInBrowser(pageB);
        const sidebarB = pageB.getByTestId('sidebar-panel');
        await expect(sidebarB.getByText(targetFileName, { exact: true })).toBeVisible({
          timeout: 15_000,
        });
        await sidebarB.getByText(targetFileName, { exact: true }).click();

        await expect(pageB.locator('.monaco-editor').first()).toBeVisible({ timeout: 20_000 });
        await expect(
          pageB.getByTestId('editor-pane').getByText('Synchronized', { exact: true })
        ).toBeVisible({
          timeout: 15_000,
        });

        await Promise.all([
          (async () => {
            await page.locator('.monaco-editor .view-lines').first().click();
            await page.keyboard.type('export const clientA = 1;\n', { delay: 15 });
          })(),
          (async () => {
            await pageB.locator('.monaco-editor .view-lines').first().click();
            await pageB.keyboard.type('export const clientB = 2;\n', { delay: 15 });
          })(),
        ]);

        await expect
          .poll(
            async () => {
              const textA = await readNormalizedEditorText(page);
              const textB = await readNormalizedEditorText(pageB);
              return (
                textA.includes('clientA') &&
                textA.includes('clientB') &&
                textB.includes('clientA') &&
                textB.includes('clientB') &&
                textA === textB
              );
            },
            { timeout: 15_000 }
          )
          .toBe(true);
      } finally {
        await contextB.close();
      }
    });

    await test.step('6. Submit AI Agent prompt, verify progress timeline, and accept/reject diff', async () => {
      const agentPanel = page.getByTestId('agent-panel');
      if (!(await agentPanel.isVisible())) {
        await page.getByRole('button', { name: 'Toggle Agent Panel' }).click();
      }
      await expect(agentPanel).toBeVisible();

      const promptText =
        process.env.E2E_AGENT_PROMPT?.trim() ||
        `Add a helper function add(a, b) in ${targetFileName} and validate with tests`;
      await agentPanel.locator('textarea').fill(promptText);
      await agentPanel.getByRole('button', { name: 'Send prompt' }).click();

      const activity = agentPanel.getByTestId('agent-timeline');
      await expect(activity).toContainText(promptText);
      await expect(activity.getByText('Gather Context', { exact: true })).toBeVisible({
        timeout: 30_000,
      });

      const diffModal = page.getByTestId('diff-review-modal');
      if (!(await diffModal.isVisible())) {
        const reviewButton = page.getByTestId('review-diff-button').first();
        await expect(reviewButton).toBeVisible({ timeout: 45_000 });
        await reviewButton.click();
      }

      await expect(diffModal).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('diff-viewer')).toBeVisible();

      if (diffAction === 'reject') {
        await page.getByTestId('reject-button').click();
        await page.getByTestId('confirm-reject-button').click();
        await expect(diffModal.getByText('Rejected', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Return to editor' }).click();
        await expect(diffModal).toBeHidden();
        await expect(page.locator('[role="alert"][data-toast-type="info"]')).toContainText(
          'Rejected changes'
        );
      } else {
        await page.getByTestId('accept-button').click();
        await expect(diffModal.getByText('Applied', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Return to editor' }).click();
        await expect(diffModal).toBeHidden();
        await expect(page.locator('[role="alert"][data-toast-type="success"]')).toContainText(
          'Accepted and saved changes'
        );
        await expect(page.getByTestId('monaco-editor-container')).toBeVisible();
      }
    });
  });
});
