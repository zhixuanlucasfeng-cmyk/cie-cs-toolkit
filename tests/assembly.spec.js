const {test, expect, devices} = require('@playwright/test');

test('opens from the sidebar and traces the example through interactive input', async ({page}) => {
  await page.goto('/');
  await page.locator('#rail-nav').getByRole('link', {name:'Assembly', exact:true}).click();
  await expect(page).toHaveURL(/\/assembly$/);
  await page.getByRole('button', {name:'Step', exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Waiting for one ASCII character'})).toBeVisible();
  await page.getByRole('textbox', {name:'ASCII character'}).fill('A');
  await page.getByRole('button', {name:'Enter', exact:true}).click();
  await expect(page.locator('#asm-registers')).toContainText('65');
  await page.getByRole('button', {name:'Run assembly'}).click();
  await expect(page.locator('#asm-output')).toHaveText('B');
  await expect(page.locator('#asm-memory')).toContainText('66');
  await expect(page.locator('#asm-trace')).toContainText('STO');
  await expect(page.locator('#asm-status')).toContainText('Finished');
  await page.getByRole('button', {name:'Reset CPU'}).click();
  await expect(page.locator('#asm-output')).toHaveText('No output yet.');
  await expect(page.getByRole('textbox', {name:'Assembly source'})).toHaveValue(/STO Result/);
});

test('works in phone portrait and keeps edits after reloading', async ({browser, baseURL}) => {
  const context = await browser.newContext({...devices['iPhone 14'], defaultBrowserType:undefined});
  try {
    const page = await context.newPage();
    await page.goto(baseURL + '/assembly');
    const source = page.getByRole('textbox', {name:'Assembly source'});
    await source.fill('LDM #90\nOUT\nEND');
    await page.reload();
    await expect(source).toHaveValue('LDM #90\nOUT\nEND');
    await page.getByRole('button', {name:'Run assembly'}).click();
    await expect(page.locator('#asm-output')).toHaveText('Z');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await source.fill('JMP Missing');
    await page.getByRole('button', {name:'Run assembly'}).click();
    await expect(page.locator('#asm-status')).toContainText('Line 1');
    await expect(page.locator('#asm-output')).toHaveText('No output yet.');
  } finally {
    await context.close();
  }
});
