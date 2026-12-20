const { test, expect } = require('@playwright/test');

test('the public self-test route passes every test in a real browser', async ({ page }) => {
  await page.goto('/?selftest=1');

  const heading = await page.locator('#selftest h2').textContent();
  const counts = heading && heading.match(/^Self-test: (\d+) \/ (\d+) passed$/);
  expect(counts).not.toBeNull();
  expect(Number(counts[1])).toBe(Number(counts[2]));
  expect(Number(counts[2])).toBeGreaterThanOrEqual(235);
  await expect(page.locator('#selftest .f')).toHaveCount(0);
});

test('the ordinary application boots without an uncaught browser error', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto('/');

  await expect(page.locator('.appbar')).toBeVisible();
  await expect(page.locator('.brand-name')).toHaveText('DryRun');
  await expect(page.locator('#view-ide')).toHaveClass(/is-active/);
  await expect(page.getByLabel('Pseudocode editor. Click a line number to set a breakpoint.')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('the editor can safely auto-fix a misplaced ARRAY declaration', async ({ page }) => {
  await page.goto('/#/ide');
  const editor = page.getByLabel('Pseudocode editor. Click a line number to set a breakpoint.');
  await editor.fill('DECLARE');
  await page.getByRole('button', { name:'Run', exact:true }).click();
  await expect(page.locator('#dtab-problems')).toHaveText('Problems (1)');

  await editor.fill('DECLARE Map ARRAY : [1:20, 1:30] OF CHAR');
  await page.getByRole('button', { name:'Auto-fix code' }).click();

  await expect(editor).toHaveValue('DECLARE Map : ARRAY[1:20, 1:30] OF CHAR');
  await expect(page.locator('#dtab-problems')).toHaveText('Problems');
  await expect(page.locator('#ide-problems')).toHaveText('No problems found.');
});

test('mark-scheme notation runs while the editor shows non-blocking warnings', async ({ page }) => {
  await page.goto('/#/ide');
  const editor = page.getByLabel('Pseudocode editor. Click a line number to set a breakpoint.');
  await editor.fill('DECLARE x : INTEGER;\nx = 1;\nPRINT x;');

  await expect(page.locator('#dtab-problems')).toHaveText('Problems');
  await expect(page.locator('#ide-problems .is-warning')).toHaveCount(5);
  await page.getByRole('button', { name:'Run', exact:true }).click();

  await expect(page.locator('#ide-status')).toContainText('accepted with benefit of doubt');
  await expect(page.locator('#ide-output')).toContainText('1');
  await expect(page.locator('#dtab-problems')).toHaveText('Problems');
});

test('typing less-than and hyphen inserts the Cambridge assignment arrow', async ({ page }) => {
  await page.goto('/#/ide');
  const editor = page.getByLabel('Pseudocode editor. Click a line number to set a breakpoint.');
  await editor.fill('total ');
  await editor.pressSequentially('<-');

  await expect(editor).toHaveValue('total ←');
});

test('students can view the source and suggest a feature from the navigation', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('link', { name:'View on GitHub' }))
    .toHaveAttribute('href', 'https://github.com/zhixuanlucasfeng-cmyk/cie-cs-toolkit');
  await expect(page.getByRole('link', { name:'Suggest a feature' }))
    .toHaveAttribute('href', /issues\/new\?template=feature_request\.md$/);
});

test('the retired dashboard route opens the editor and course setup sits below the tools', async ({ page }) => {
  await page.goto('/#/dashboard');

  await expect(page.locator('#view-ide')).toHaveClass(/is-active/);
  expect(new URL(page.url()).pathname).toBe('/');
  expect(new URL(page.url()).hash).toBe('');
  await expect(page.getByRole('heading', { name:'Dashboard' })).toHaveCount(0);

  const order = await page.evaluate(() => ({
    tools:document.querySelector('#rail-nav').getBoundingClientRect().top,
    course:document.querySelector('#rail-course-group').getBoundingClientRect().top
  }));
  expect(order.course).toBeGreaterThan(order.tools);
  await expect(page.getByRole('button', { name:'Choose or change course' })).toBeVisible();
});

test('students can choose a readable editor colour theme', async ({ page }) => {
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.goto('/#/settings');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#btn-theme')).toHaveText('Midnight');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#15181d');
  expect(await page.evaluate(() => localStorage.getItem('dryrun.theme'))).toBeNull();
  await page.getByRole('button', { name:'Paper theme' }).click();
  await page.reload();
  await expect(page.locator('#btn-theme')).toHaveText('Paper');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#faf9f6');

  const themes = page.getByRole('group', { name:'Colour theme' }).getByRole('button');
  await expect(themes).toHaveCount(6);
  await page.getByRole('button', { name:'Crimson theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'crimson');
  const crimson = await page.locator('#btn-start').evaluate(button =>
    getComputedStyle(button).backgroundColor.match(/\d+/g).slice(0, 3).map(Number));
  expect(crimson[0]).toBeGreaterThan(140);
  expect(crimson[1]).toBeLessThan(60);
  expect(crimson[2]).toBeLessThan(70);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'crimson');
});

test('Cyber Mode gives code words live colour without ignoring reduced motion', async ({ page }) => {
  await page.goto('/#/settings');
  await page.getByRole('button', { name:'Cyber Mode theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cyber');

  await page.goto('/#/ide');
  const keyword = page.locator('#ide-paint .t-kw').first();
  await expect(keyword).toBeVisible();
  expect(await keyword.evaluate(node => getComputedStyle(node).animationName)).toBe('cyber-word-shift');

  await page.emulateMedia({ reducedMotion:'reduce' });
  expect(await keyword.evaluate(node => getComputedStyle(node).animationName)).toBe('none');
});

test('anonymous traffic measurement is installed and honestly disclosed', async ({ page }) => {
  await page.goto('/#/about');

  await expect(page.locator('script[src="/_vercel/insights/script.js"]')).toHaveCount(1);
  await expect(page.getByText('Vercel Web Analytics', { exact:false })).toBeVisible();
  await expect(page.locator('#view-about .panel-body').first())
    .toContainText('It does not receive your code, answers, progress, feedback or keystrokes.');
  await expect(page.locator('script[data-cf-beacon]')).toHaveCount(0);
});

test('the flowchart builder exposes guided editing controls', async ({ page }) => {
  await page.goto('/#/lab-pseudocode');

  await page.getByRole('tab', { name:'Build a flowchart' }).click();
  await expect(page.getByRole('toolbar', { name:'Add a flowchart step' })).toBeVisible();
  await expect(page.getByRole('button', { name:'Input', exact:true })).toBeVisible();
  await expect(page.getByRole('button', { name:'IF / ELSE', exact:true })).toBeVisible();
  await expect(page.getByRole('region', { name:'Editable flowchart canvas' })).toBeVisible();
});

test('a student adds and edits a subroutine call in the flowchart builder', async ({ page }) => {
  await page.goto('/#/lab-pseudocode');
  await page.getByRole('tab', { name:'Build a flowchart' }).click();

  await page.getByRole('button', { name:'Add a step at position 1 in the main flow' }).click();
  await page.getByRole('button', { name:'Subroutine', exact:true }).click();
  await page.getByLabel('Procedure name').fill('CalculateTotal');
  await page.getByLabel('Arguments').fill('Values, Count');

  await expect(page.getByLabel('Generated Cambridge pseudocode'))
    .toContainText('CALL CalculateTotal(Values, Count)');
  await expect(page.getByLabel('Generated structured English'))
    .toContainText('Call CalculateTotal with Values and Count');
  await expect(page.getByRole('button', { name:'Subroutine: CALL CalculateTotal(Values, Count)' }))
    .toBeVisible();
  await page.getByRole('button', { name:'Run trace' }).click();
  await expect(page.locator('#flow-builder-status'))
    .toContainText('Open the generated code in the IDE and define the procedure');
});

test('a student can swap the visible Yes and No sides of a decision', async ({ page }) => {
  await page.goto('/#/lab-pseudocode');
  await page.getByRole('tab', { name:'Build a flowchart' }).click();
  await page.getByRole('button', { name:'Add a step at position 1 in the main flow' }).click();
  await page.getByRole('button', { name:'IF / ELSE', exact:true }).click();

  const branchDirection = page.getByRole('group', { name:'Decision branch direction' });
  await expect(branchDirection).toBeVisible();
  await page.getByRole('button', { name:'Yes on right' }).click();

  const positions = await page.locator('#flow-builder-canvas svg text.lbl').evaluateAll(labels => {
    const byText = Object.fromEntries(labels.map(label => [label.textContent.trim(), Number(label.getAttribute('x'))]));
    return { yes:byText.Yes, no:byText.No };
  });
  expect(positions.yes).toBeGreaterThan(positions.no);
  await expect(page.getByLabel('Generated Cambridge pseudocode')).toContainText('IF value = 0 THEN');
});

test('a touch drag on a decision moves the branch instead of scrolling the drawing', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Playwright exposes touch-drag input through Chromium CDP.');
  const page = await browser.newPage({hasTouch:true, isMobile:true, viewport:{width:390,height:844}});
  try {
    await page.goto(baseURL + '/flowchart');
    await page.locator('#flow-example').tap();
    const arm = page.locator('#flow-builder-canvas [data-flow-arm=yes]');
    const label = await arm.locator('.arm-label').boundingBox();
    const diamond = await page.locator('#flow-builder-canvas .flow-diamond').boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type,touchPoints) => cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
    const x = label.x + label.width/2, y = label.y + label.height/2;
    const dx = diamond.x + diamond.width/2 - x, dy = diamond.y + diamond.height + 14 - y;
    await touch('touchStart',[{x,y}]);
    for (let i=1; i<=8; i++) await touch('touchMove',[{x:x+dx*i/8, y:y+dy*i/8}]);
    await touch('touchEnd',[]);
    await expect(arm).toHaveAttribute('data-side','down');
    await page.locator('#flow-undo').tap();
    await expect(arm).toHaveAttribute('data-side','left');
  } finally {
    await page.close();
  }
});

test('a student builds, runs and restores a flowchart', async ({ page }) => {
  await page.goto('/#/lab-pseudocode');
  await page.getByRole('tab', { name:'Build a flowchart' }).click();

  await page.getByRole('button', { name:'Add a step at position 1 in the main flow' }).click();
  await page.getByRole('button', { name:'Input', exact:true }).click();
  await page.getByLabel('Variable name').fill('n');

  await page.getByRole('button', { name:'Add a step at position 2 in the main flow' }).click();
  await page.getByRole('button', { name:'Process', exact:true }).click();
  await page.getByLabel('Variable', { exact:true }).fill('total');
  await page.getByLabel('Value or expression').fill('0');

  await page.getByRole('button', { name:'Add a step at position 3 in the main flow' }).click();
  await page.getByRole('button', { name:'WHILE', exact:true }).click();
  await page.getByLabel('Condition', { exact:true }).fill('n > 0');

  await page.getByRole('button', { name:'Add a step at position 1 in the loop' }).click();
  await page.getByRole('button', { name:'Process', exact:true }).click();
  await page.getByLabel('Variable', { exact:true }).fill('total');
  await page.getByLabel('Value or expression').fill('total + n');
  await page.getByRole('button', { name:'Process', exact:true }).click();
  await page.getByLabel('Variable', { exact:true }).fill('n');
  await page.getByLabel('Value or expression').fill('n - 1');

  await page.getByRole('button', { name:'Add a step at position 4 in the main flow' }).click();
  await page.getByRole('button', { name:'Output', exact:true }).click();
  await page.getByLabel('Value or expression').fill('total');

  await expect(page.getByLabel('Generated Cambridge pseudocode')).toContainText('WHILE n > 0 DO');
  await expect(page.getByLabel('Generated Cambridge pseudocode')).toContainText('OUTPUT total');
  await page.getByLabel('Values for INPUT', { exact:true }).fill('4');
  await page.getByRole('button', { name:'Run trace' }).click();
  await expect(page.getByRole('region', { name:'Trace table of your flowchart' })).toContainText('10');
  await expect(page.locator('#flow-builder-status')).toHaveClass(/ok/);

  await page.reload();
  await page.getByRole('tab', { name:'Build a flowchart' }).click();
  await expect(page.getByLabel('Generated Cambridge pseudocode')).toContainText('WHILE n > 0 DO');
});

test('a keyboard user can insert, select and edit a flowchart step', async ({ page }) => {
  await page.goto('/#/lab-pseudocode');
  await page.getByRole('tab', { name:'Build a flowchart' }).click();

  const firstSlot = page.getByRole('button', { name:'Add a step at position 1 in the main flow' });
  await firstSlot.focus();
  await page.keyboard.press('Enter');
  const inputButton = page.getByRole('button', { name:'Input', exact:true });
  await inputButton.focus();
  await page.keyboard.press('Enter');

  const node = page.getByRole('button', { name:'Input: value' });
  await node.focus();
  await page.keyboard.press('Enter');
  const variable = page.getByLabel('Variable name');
  await variable.focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  for (const key of ['c', 'o', 'u', 'n', 't']) await page.keyboard.press(key);

  await expect(page.getByLabel('Generated Cambridge pseudocode')).toContainText('INPUT count');
});

test('the flowchart builder fits a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width:390, height:844 });
  await page.goto('/#/lab-pseudocode');
  await page.getByRole('tab', { name:'Build a flowchart' }).click();
  await page.getByRole('button', { name:'Example' }).click();

  await expect(page.getByRole('toolbar', { name:'Add a flowchart step' })).toBeVisible();
  await expect(page.getByRole('region', { name:'Editable flowchart canvas' })).toBeVisible();
  await expect(page.getByRole('heading', { name:'Selected step' })).toBeVisible();
  await expect(page.getByRole('heading', { name:'Cambridge pseudocode' })).toBeVisible();
  const sizes = await page.evaluate(() => ({
    scrollWidth:document.documentElement.scrollWidth,
    clientWidth:document.documentElement.clientWidth
  }));
  expect(sizes.scrollWidth).toBe(sizes.clientWidth);
});

test('a student can run SQL DDL and DML in the SQL Lab', async ({ page }) => {
  await page.goto('/#/lab-sql');

  await expect(page.getByRole('heading', { name:'SQL Lab' })).toBeVisible();
  await page.getByLabel('SQL editor').fill(
    'CREATE TABLE Students (id INTEGER PRIMARY KEY, name TEXT);\n' +
    "INSERT INTO Students VALUES (1, 'Ada');\n" +
    'SELECT * FROM Students;');
  await page.getByRole('button', { name:'Run SQL' }).click();

  await expect(page.getByRole('region', { name:'SQL result' })).toContainText('Ada');
  await expect(page.getByRole('region', { name:'Database schema' })).toContainText('Students');
  await expect(page.locator('#sql-status')).toHaveClass(/ok/);
});

test('a student can convert pseudocode directly into a trace table', async ({ page }) => {
  await page.goto('/#/lab-pseudocode');
  await page.getByRole('tab', { name:'Code → table' }).click();

  await page.getByLabel('Pseudocode to trace').fill(
    'DECLARE n : INTEGER\n' +
    'INPUT n\n' +
    'n ← n + 1\n' +
    'OUTPUT n');
  await page.getByLabel('Input values for trace').fill('4');
  await page.getByRole('button', { name:'Build trace table' }).click();

  const trace = page.getByRole('region', { name:'Trace table from pseudocode' });
  await expect(trace).toContainText('n');
  await expect(trace).toContainText('5');
  await expect(page.locator('#code-trace-status')).toHaveClass(/ok/);
});

test('anonymous return counts are optional and count each browser once per Dubai day', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-05T19:50:00Z'));
  const sent = [];
  await page.context().route('**/api/return-visit', async route => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({status:204});
  });

  await page.goto('/settings');
  const share = page.getByRole('checkbox', {name:'Share anonymous visit counts', exact:true});
  await expect(share).not.toBeChecked();
  expect(sent).toEqual([]);
  await share.check();
  await expect.poll(() => sent).toEqual([{kind:'new', day:'2026-12-05'}]);

  await page.reload();
  await expect(share).toBeChecked();
  await page.goto('/logic');
  await expect(page.locator('#circ-out svg')).toBeVisible();
  expect(sent).toHaveLength(1);

  await page.clock.setFixedTime(new Date('2026-12-05T20:01:00Z'));
  await page.goto('/');
  await expect.poll(() => sent).toEqual([
    {kind:'new', day:'2026-12-05'},
    {kind:'returning', day:'2026-12-06'}
  ]);

  await page.goto('/settings');
  await share.uncheck();
  await page.clock.setFixedTime(new Date('2026-12-06T20:01:00Z'));
  await page.reload();
  await expect(share).not.toBeChecked();
  await page.goto('/');
  await expect(page.locator('#view-ide')).toBeVisible();
  expect(sent).toHaveLength(2);
});
