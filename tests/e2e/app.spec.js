const { test, expect } = require('@playwright/test');
const path = require('node:path');

async function login(page, email) {
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'My documents' })).toBeVisible();
}

async function logout(page) {
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
}

test('R1: login rejects bad password, accepts seeded user', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill('alice@ajaia.test');
  await page.getByLabel('Password', { exact: true }).fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Invalid email or password.');
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#user-email')).toHaveText('alice@ajaia.test'); await expect(page.locator('#user-name')).toBeVisible();
});

test('R3–R6: create, rename, format, save, reload and reopen', async ({ page }) => {
  await login(page, 'alice@ajaia.test');
  await page.getByRole('button', { name: 'New document' }).click();
  await expect(page).toHaveURL(/#\/doc\/\d+$/);
  const docUrl = page.url();

  const title = page.getByLabel('Document title');
  await expect(title).toHaveValue('Untitled document');
  await title.fill('E2E Formatting Doc');

  const editor = page.locator('.ql-editor');
  await editor.click();
  // Heading 1 via toolbar picker
  await page.locator('.ql-header .ql-picker-label').click();
  await page.locator('.ql-header .ql-picker-item[data-value="1"]').click();
  await page.keyboard.type('Big Heading');
  await page.keyboard.press('Enter');

  await page.keyboard.press('Control+b');
  await page.keyboard.type('bold');
  await page.keyboard.press('Control+b');
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+i');
  await page.keyboard.type('italic');
  await page.keyboard.press('Control+i');
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+u');
  await page.keyboard.type('under');
  await page.keyboard.press('Control+u');
  await page.keyboard.press('Enter');

  await page.locator('button.ql-list[value="bullet"]').click();
  await page.keyboard.type('bullet one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('bullet two');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // exit list
  await page.locator('button.ql-list[value="ordered"]').click();
  await page.keyboard.type('number one');

  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });

  await page.reload();
  await expect(page.getByLabel('Document title')).toHaveValue('E2E Formatting Doc');
  await expect(editor.locator('h1')).toHaveText('Big Heading');
  await expect(editor.locator('strong')).toHaveText('bold');
  await expect(editor.locator('em')).toHaveText('italic');
  await expect(editor.locator('u')).toHaveText('under');
  await expect(editor.locator('li[data-list="bullet"]')).toHaveText(['bullet one', 'bullet two']);
  await expect(editor.locator('li[data-list="ordered"]')).toHaveText(['number one']);

  // Reopen from dashboard
  await page.getByRole('link', { name: 'Back to documents' }).click();
  await page.getByTestId('owned-list').locator('.doc-title').getByText('E2E Formatting Doc').click();
  await expect(page).toHaveURL(docUrl);
  await expect(editor.locator('h1')).toHaveText('Big Heading');
});

test('R7: import a .md file into a new editable document', async ({ page }) => {
  await login(page, 'alice@ajaia.test');
  await expect(page.getByText('.txt')).toBeVisible(); // supported types stated in UI
  await page.locator('#import-input').setInputFiles(path.join(__dirname, 'fixtures', 'meeting-notes.md'));
  await expect(page).toHaveURL(/#\/doc\/\d+$/);
  await expect(page.getByLabel('Document title')).toHaveValue('meeting-notes');
  const editor = page.locator('.ql-editor');
  await expect(editor.locator('h1')).toHaveText('Meeting Notes');
  await expect(editor.locator('strong')).toHaveText('Decisions');
  await expect(editor.locator('li')).toHaveCount(2);
  // Editable
  await editor.locator('h1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' (edited)');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
});

test('R7: unsupported file type shows an error toast', async ({ page }) => {
  await login(page, 'alice@ajaia.test');
  await page.locator('#import-input').setInputFiles({ name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
  await expect(page.locator('#toast')).toContainText('Unsupported file type');
});

test('R9–R11: share as viewer → read-only for recipient; upgrade to editor → editable', async ({ page }) => {
  await login(page, 'alice@ajaia.test');
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByLabel('Document title').fill('Shared Spec');
  await page.locator('.ql-editor').click();
  await page.keyboard.type('Owner text');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
  const docUrl = page.url();

  await page.getByRole('button', { name: 'Share' }).click();
  const dialog = page.locator('#share-dialog');
  await dialog.getByPlaceholder(/email/i).fill('carol@ajaia.test');
  await dialog.getByLabel('Role', { exact: true }).selectOption('viewer');
  await dialog.getByRole('button', { name: 'Invite' }).click();
  await expect(dialog.locator('select[data-email="carol@ajaia.test"]')).toHaveValue('viewer');

  // Unknown user error is surfaced
  await dialog.getByPlaceholder(/email/i).fill('ghost@ajaia.test');
  await dialog.getByRole('button', { name: 'Invite' }).click();
  await expect(dialog.locator('#share-error')).toContainText('No user with email');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await logout(page);

  // Carol sees it under "Shared with me", read-only
  await login(page, 'carol@ajaia.test');
  const shared = page.getByTestId('shared-list');
  await expect(shared.locator('.doc-title').getByText('Shared Spec')).toBeVisible();
  await expect(shared).toContainText('Alice Chen · edited');
  await expect(page.getByTestId('owned-list').locator('.doc-title').getByText('Shared Spec')).toHaveCount(0);
  await shared.locator('.doc-title').getByText('Shared Spec').click();
  await expect(page.getByText('You have view-only access')).toBeVisible();
  await expect(page.locator('.ql-editor')).toHaveAttribute('contenteditable', 'false');
  await expect(page.getByRole('button', { name: 'Share' })).toBeHidden();
  await expect(page.locator('.ql-editor')).toContainText('Owner text');
  await logout(page);

  // Alice upgrades Carol to editor
  await login(page, 'alice@ajaia.test');
  await page.goto(docUrl);
  await page.getByRole('button', { name: 'Share' }).click();
  const carolRole = dialog.locator('select[data-email="carol@ajaia.test"]');
  await carolRole.selectOption('editor');
  await expect(page.locator('#toast')).toHaveText('Access updated');
  await expect(carolRole).toHaveValue('editor');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await logout(page);

  await login(page, 'carol@ajaia.test');
  await page.getByTestId('shared-list').locator('.doc-title').getByText('Shared Spec').click();
  await expect(page.getByText('You have view-only access')).toBeHidden();
  await page.locator('.ql-editor').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' + Carol edit');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
  await page.reload();
  await expect(page.locator('.ql-editor')).toContainText('Owner text + Carol edit');
});

test('Dashboard: tabs and search filter documents', async ({ page }) => {
  await login(page, 'bob@ajaia.test');
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByLabel('Document title').fill('Bob Budget Notes');
  await page.locator('.ql-editor').click();
  await page.keyboard.type('quarterly numbers');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
  await page.getByRole('link', { name: 'Back to documents' }).click();

  const owned = page.getByTestId('owned-list');
  const shared = page.getByTestId('shared-list');
  await expect(owned.locator('.doc-title').getByText('Bob Budget Notes')).toBeVisible();
  await expect(shared.locator('.doc-title').getByText('Welcome to Ajaia Docs')).toBeVisible();

  await page.getByRole('button', { name: /^Shared with me/ }).click();
  await expect(owned).toBeHidden();
  await expect(shared).toBeVisible();
  await page.getByRole('button', { name: /^All/ }).click();

  // Search matches body text too, not just titles
  await page.getByPlaceholder('Search documents').fill('quarterly');
  await expect(owned.locator('.doc-title')).toHaveText(['Bob Budget Notes']);
  await expect(shared).toContainText('No documents match');
});

test('Stretch: version history shows who edited and restores an earlier version', async ({ page }) => {
  await login(page, 'alice@ajaia.test');
  await page.locator('#import-input').setInputFiles(path.join(__dirname, 'fixtures', 'meeting-notes.md'));
  await expect(page.getByLabel('Document title')).toHaveValue('meeting-notes');
  const editor = page.locator('.ql-editor');
  await editor.locator('h1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' EDITED');
  await expect(page.locator('#save-status')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });

  await page.getByRole('button', { name: 'History' }).click();
  const dialog = page.locator('#history-dialog');
  const versions = dialog.locator('.version');
  await expect(versions).toHaveCount(2); // imported + edit
  await expect(versions.first()).toContainText('Current version');
  await expect(versions.first()).toContainText('Alice Chen');
  await expect(dialog.getByRole('button', { name: 'This is the current version' })).toBeDisabled();

  await versions.nth(1).click();
  await expect(versions.nth(1)).toContainText('Imported');
  await expect(dialog.locator('.version-content h1')).toHaveText('Meeting Notes');
  await dialog.getByRole('button', { name: 'Restore this version' }).click();
  await expect(page.locator('#toast')).toHaveText('Version restored');
  await expect(editor.locator('h1')).toHaveText('Meeting Notes');

  await page.reload();
  await expect(editor.locator('h1')).toHaveText('Meeting Notes');
  await page.getByRole('button', { name: 'History' }).click();
  await expect(versions).toHaveCount(3);
  await expect(versions.first()).toContainText('Restored an earlier version');
});

test('Stretch: live co-editing — simultaneous typing merges, cursors and presence show, latency is low', async ({ browser }) => {
  const alice = await (await browser.newContext()).newPage();
  const bob = await (await browser.newContext()).newPage();
  await login(alice, 'alice@ajaia.test');
  await alice.getByRole('button', { name: 'New document' }).click();
  await alice.getByLabel('Document title').fill('Live Doc');
  await alice.locator('.ql-editor').click();
  await alice.keyboard.type('Hello from Alice.');
  await expect(alice.locator('#save-status')).toHaveAttribute('data-state', 'saved', { timeout: 5000 });
  await alice.getByRole('button', { name: 'Share' }).click();
  await alice.getByPlaceholder(/email/i).fill('bob@ajaia.test');
  await alice.getByLabel('Role', { exact: true }).selectOption('editor');
  await alice.getByRole('button', { name: 'Invite' }).click();
  await alice.getByRole('button', { name: 'Done' }).click();
  const docUrl = alice.url();

  await login(bob, 'bob@ajaia.test');
  await bob.goto(docUrl);
  await expect(bob.locator('.ql-editor')).toContainText('Hello from Alice.');
  await expect(bob.getByLabel('Document title')).toHaveValue('Live Doc');

  // Presence: each sees the other
  await expect(alice.locator('#live')).toContainText('Bob is viewing');
  await expect(bob.locator('#live')).toContainText('Alice is viewing');

  // Latency: one keystroke from Bob reaches Alice's screen fast (no save debounce, no polling).
  await bob.locator('.ql-editor').click();
  await bob.keyboard.press('Control+End');
  const t0 = Date.now();
  await bob.keyboard.type('!');
  await expect(alice.locator('.ql-editor')).toContainText('Hello from Alice.!', { timeout: 2000 });
  const latency = Date.now() - t0;
  console.log(`keystroke → other screen: ${latency} ms`);
  expect(latency).toBeLessThan(1000);
  await expect(alice.locator('#live')).toContainText('Bob is editing');

  // Bob's caret is drawn in Alice's view with his name.
  await expect(alice.locator('.remote-cursor-flag')).toHaveText('Bob');

  // Simultaneous typing at both ends of the doc: nothing is lost, both converge.
  await alice.locator('.ql-editor').click();
  await alice.keyboard.press('Control+Home');
  await Promise.all([
    alice.keyboard.type('AAAA AAAA ', { delay: 15 }),
    bob.keyboard.type(' BBBB BBBB', { delay: 15 }),
  ]);
  const expected = 'AAAA AAAA Hello from Alice.! BBBB BBBB';
  await expect(alice.locator('.ql-editor')).toHaveText(expected, { timeout: 5000 });
  await expect(bob.locator('.ql-editor')).toHaveText(expected, { timeout: 5000 });
  await expect(alice.locator('#save-status')).toHaveAttribute('data-state', 'saved');
  await expect(bob.locator('#save-status')).toHaveAttribute('data-state', 'saved');

  // Formatting from one user shows up for the other.
  await bob.keyboard.press('Control+a');
  await bob.keyboard.press('Control+b');
  await expect(alice.locator('.ql-editor strong')).toHaveText(expected, { timeout: 2000 });

  // It's all persisted: a fresh load shows the merged, formatted text.
  await alice.reload();
  await expect(alice.locator('.ql-editor strong')).toHaveText(expected);

  // Title edits propagate too.
  await bob.getByLabel('Document title').fill('Live Doc (renamed)');
  await expect(alice.getByLabel('Document title')).toHaveValue('Live Doc (renamed)', { timeout: 3000 });
});

test('Stretch: export to Markdown downloads a .md file', async ({ page }) => {
  await login(page, 'alice@ajaia.test');
  await page.locator('.doc-title', { hasText: 'Welcome to Ajaia Docs' }).click();
  await page.getByText('Export').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Markdown (.md)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('Welcome to Ajaia Docs.md');
  const fs = require('node:fs');
  const md = fs.readFileSync(await download.path(), 'utf8');
  expect(md).toContain('# Welcome to Ajaia Docs');
  expect(md).toContain('- Try <u>formatting</u>');
  await expect(page.getByRole('button', { name: /PDF/ })).toBeHidden(); // menu closed
});
