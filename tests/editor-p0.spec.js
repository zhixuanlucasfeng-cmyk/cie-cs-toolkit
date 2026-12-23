const {test, expect} = require('@playwright/test');

test.beforeEach(async ({page}) => { await page.goto('/'); });

test('Auto-fix closes the reported IF, explains the edit and supports undo', async ({page}) => {
  const editor = page.locator('#ide-src');
  const source = 'DECLARE score : INTEGER\nscore ← 50\nIF score >= 50 THEN\n    OUTPUT "Pass"';
  await editor.fill(source);
  await page.click('#ide-run');
  await expect(page.locator('#ide-status')).toContainText('Line 3:');
  await expect(page.locator('#ide-status')).toContainText('no matching ENDIF');
  await expect(page.locator('#dtab-problems')).toHaveText('Problems (1)');
  await page.click('#ide-autofix');
  await expect(editor).toHaveValue(source + '\nENDIF');
  await expect(page.locator('#ide-status')).toContainText('ENDIF');
  await expect(page.locator('#dtab-problems')).toHaveText('Problems');
  await editor.press('Control+Enter');
  await expect(page.locator('#ide-output')).toHaveText('Pass');
  await expect(editor).toHaveValue(source + '\nENDIF');
  await editor.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect(editor).toHaveValue(source);
  await page.click('#ide-autofix');
  await page.click('#ide-undo-fix');
  await expect(editor).toHaveValue(source);
  await expect(page.locator('#ide-undo-fix')).toBeHidden();
  await page.click('#ide-autofix');
  await page.click('#ide-newfile');
  await expect(page.locator('#ide-undo-fix')).toBeHidden();
});

test('Auto-fix preserves filenames, strings and comparisons and never invents a loop bound', async ({page}) => {
  const editor = page.locator('#ide-src');
  const status = page.locator('#ide-status');
  await editor.fill('DECLARE x INTEGER\nx = 1; // =\nIF x = 1 THEN\n    PRINT "https://a.b/?a==b"');
  await page.click('#ide-autofix');
  await expect(editor).toHaveValue('DECLARE x : INTEGER\nx ← 1 // =\nIF x = 1 THEN\n    OUTPUT "https://a.b/?a==b"\nENDIF');
  await expect(status).toContainText('assign');
  await expect(page.locator('#dtab-problems')).toHaveText('Problems');
  await page.click('#ide-run');
  await expect(page.locator('#ide-output')).toHaveText('https://a.b/?a==b');
  await editor.fill('OPENFILE Students.txt FOR WRITE\nCLOSEFILE "Students.txt"');
  await page.click('#ide-autofix');
  await expect(editor).toHaveValue('OPENFILE "Students.txt" FOR WRITE\nCLOSEFILE "Students.txt"');
  const bound = 'DECLARE i : INTEGER\nFOR i ← 1 TO\nNEXT i';
  await editor.fill(bound);
  await page.click('#ide-autofix');
  await expect(editor).toHaveValue(bound);
  await expect(status).toContainText('Line 2: Expected an upper bound after TO');
  await editor.fill('OUTPUT unknown');
  await page.click('#ide-run');
  await expect(status).toContainText('Line 1: Variable unknown is not declared');
  const error = await status.textContent();
  await page.click('#ide-autofix');
  await expect(status).toHaveText(error);
});

test('Tab, Shift+Tab and comment shortcuts preserve the selected lines and allow exit', async ({page}) => {
  const editor = page.locator('#ide-src');
  const first = 'OUTPUT 1\nOUTPUT 2\n';
  await editor.fill(first + 'OUTPUT 3');
  await editor.evaluate((el,n) => el.setSelectionRange(0,n), first.length);
  await editor.press('Tab');
  await expect(editor).toHaveValue('    OUTPUT 1\n    OUTPUT 2\nOUTPUT 3');
  await editor.press('Shift+Tab');
  await expect(editor).toHaveValue(first + 'OUTPUT 3');
  await editor.press('Control+/');
  await expect(editor).toHaveValue('// OUTPUT 1\n// OUTPUT 2\nOUTPUT 3');
  await editor.press('Control+/');
  await expect(editor).toHaveValue(first + 'OUTPUT 3');
  await editor.press('ArrowRight');
  await editor.press('Shift+Tab');
  await expect(editor).toHaveValue(first + 'OUTPUT 3');
  await editor.press('Escape');
  await editor.press('Tab');
  // Native Tab order may skip buttons in WebKit.
  await expect(page.locator('#ide-autofix:focus, #dpanel-output:focus')).toHaveCount(1);
  await page.click('#ide-shortcuts');
  await expect(page.locator('#ide-keys')).toContainText('Esc, then Tab');
  await page.keyboard.press('Escape');
  await expect(page.locator('#ide-keys')).toBeHidden();
});

test('a visible completion does not swallow Shift+Tab or the run shortcut', async ({page}) => {
  const editor = page.locator('#ide-src');
  await editor.fill('    ');
  await editor.pressSequentially('OU');
  await expect(page.locator('#ide-ac')).toBeVisible();
  await editor.press('Shift+Tab');
  await expect(editor).toHaveValue('OU');
  await expect(page.locator('#ide-ac')).toBeHidden();
  await editor.fill('OUTPUT 2');
  await editor.press('Meta+Enter');
  await expect(page.locator('#ide-output')).toHaveText('2');
  await expect(editor).toHaveValue('OUTPUT 2');
});
