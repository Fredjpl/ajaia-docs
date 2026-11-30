// Captures README screenshots. Usage: start the server on a fresh DB, then `node scripts/screenshots.js [baseUrl]`.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('@playwright/test');

const base = process.argv[2] || 'http://localhost:3000';
const out = path.join(__dirname, '..', 'docs', 'screenshots');
fs.mkdirSync(out, { recursive: true });

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const shot = (name) => page.screenshot({ path: path.join(out, name) });
  const signInAs = async (name) => {
    await page.getByRole('button', { name: new RegExp(name) }).click();
    await page.getByRole('heading', { name: 'Documents', exact: true }).waitFor();
  };

  await page.goto(base);
  await page.getByRole('heading', { name: 'Sign in to Ajaia Docs' }).waitFor();
  await page.waitForTimeout(300); // web fonts
  await shot('1-login.png');
  await signInAs('Alice Chen');

  // A second doc so the dashboard isn't empty-looking.
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByLabel('Document title').fill('Q3 Product Roadmap');
  await page.locator('.ql-editor').click();
  await page.keyboard.type('This quarter we focus on reliability and faster onboarding.');
  await page.locator('#save-status[data-state="saved"]').waitFor();
  await page.getByRole('link', { name: 'Back to documents' }).click();
  await page.locator('.doc-card').first().waitFor();
  await shot('2-dashboard-alice.png');

  await page.locator('.doc-title', { hasText: 'Welcome to Ajaia Docs' }).click();
  await page.locator('.ql-editor h1').waitFor();
  await page.locator('.ql-editor h1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' (updated)');
  await page.locator('#save-status[data-state="saved"]').waitFor();
  await shot('3-editor-owner.png');

  await page.getByRole('button', { name: 'Share' }).click();
  await page.locator('#share-list li').first().waitFor();
  await shot('4-share-dialog.png');
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'History' }).click();
  await page.locator('.version').first().waitFor();
  await page.locator('.version').nth(1).click();
  await page.getByRole('button', { name: 'Restore this version' }).waitFor();
  await shot('6-version-history.png');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Log out' }).click();
  await signInAs('Bob Rivera');
  await shot('5-dashboard-bob-shared.png');

  await browser.close();
  console.log(`Saved screenshots to ${out}`);
})();
