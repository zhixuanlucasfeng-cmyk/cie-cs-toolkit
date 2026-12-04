const {test, expect} = require('@playwright/test');
const samples = require('./classroom-programs.cjs');
test('classroom procedures and functions run through the actual Run button', async ({page}) => {
  await page.goto('/');
  for (const sample of samples) {
    await page.locator('#ide-src').fill(sample.code);
    await page.locator('#ide-inputs').fill(sample.inputs || '');
    await page.getByRole('button',{name:'Run',exact:true}).click();
    await expect(page.locator('#ide-status'), sample.name).toContainText('Finished');
    await expect(page.locator('#ide-output'), sample.name).toHaveText(sample.output);
  }
  await page.getByRole('button',{name:'Run',exact:true}).click();
  await expect(page.locator('#ide-status')).toContainText('Finished');
  await expect(page.locator('#ide-output')).toHaveText('X');
});
test('function INPUT accepts correction and resumes; function trace is visible', async ({page}) => {
  await page.goto('/');
  await page.locator('#ide-src').fill(samples.find(s=>s.name==='function reads input').code);
  await page.locator('#ide-inputs').fill('');
  await page.getByRole('button',{name:'Run',exact:true}).click();
  await expect(page.locator('#ide-ask')).toBeVisible();
  await page.locator('#ide-ask-value').fill('wrong');
  await page.locator('#ide-ask-send').click();
  await expect(page.locator('#ide-ask-err')).toContainText('whole number');
  await page.locator('#ide-ask-value').fill('8');
  await page.locator('#ide-ask-send').click();
  await expect(page.locator('#ide-output')).toHaveText('16');
  await page.getByRole('tab',{name:'Trace',exact:true}).click();
  await expect(page.locator('#ide-trace')).toContainText('Value');
});
test('interactive INPUT shows the preceding OUTPUT next to the answer field', async ({page}) => {
  await page.goto('/');
  await page.locator('#ide-src').fill([
    'DECLARE Participant : STRING',
    'DECLARE Height : REAL',
    'DECLARE Answer : STRING',
    'OUTPUT "What is your name?"',
    'INPUT Participant',
    'OUTPUT Participant, ", what is your height in cm?"',
    'INPUT Height',
    'INPUT Answer',
    'OUTPUT "Recorded."'
  ].join('\n'));
  await page.locator('#ide-inputs').fill('');
  await page.getByRole('button',{name:'Run',exact:true}).click();
  const heading = page.locator('#ide-ask .ask-head');
  const answer = page.locator('#ide-ask-value');
  await expect(heading).toHaveText('What is your name?');
  await expect(answer).toBeFocused();
  await answer.fill('<Alex>');
  await answer.press('Enter');
  await expect(heading).toHaveText('<Alex>, what is your height in cm?');
  await answer.fill('tall');
  await answer.press('Enter');
  await expect(page.locator('#ide-ask-err')).toBeVisible();
  await expect(heading).toHaveText('<Alex>, what is your height in cm?');
  await answer.fill('180');
  await answer.press('Enter');
  await expect(heading).toHaveText('Program waiting for input');
  await answer.fill('Y');
  await answer.press('Enter');
  await expect(page.locator('#ide-ask')).toBeHidden();
  await expect(page.locator('#ide-output')).toHaveText('What is your name?\n<Alex>, what is your height in cm?\nRecorded.');
});
for (const [label, width, height] of [['MacBook',1440,900],['Windows',1366,768],['iPad landscape',1180,820],['iPad portrait',820,1180],['phone',390,844]]) {
  test(`logic workspace fits ${label} and works with keyboard or touch`, async ({page}, testInfo) => {
    await page.setViewportSize({width,height});
    await page.goto('/logic');
    await expect(page.locator('#circ-out svg')).toBeVisible();
    const bounds = await page.locator('#circ-out').boundingBox();
    expect(bounds.width).toBeGreaterThan(width * (width>=1000 ? .55 : .8));
    expect(bounds.height).toBeGreaterThan(250);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const toggle = page.getByRole('button',{name:'Toggle input A',exact:true});
    if (testInfo.project.use.hasTouch) await toggle.tap();
    else await toggle.click();
    await expect(page.locator('#logic-inputs')).toContainText('A = 1');
    await expect(page.locator('#logic-output')).toHaveText('Q = 1');
    await page.locator('#tt-out tbody tr').first().press('Enter');
    await expect(page.locator('#logic-output')).toHaveText('Q = 0');
    const before = await page.locator('#circ-out svg').boundingBox();
    await page.getByRole('button',{name:'Zoom in',exact:true}).click();
    const after = await page.locator('#circ-out svg').boundingBox();
    expect(after.width).toBeGreaterThan(before.width);
    await page.getByRole('button',{name:'Fit circuit',exact:true}).click();
    await page.getByRole('button',{name:'Open navigation',exact:true}).click();
    await page.getByRole('link',{name:'Editor',exact:true}).click();
    await expect(page.locator('#view-ide')).toBeVisible();
  });
}
test('editing an expression never leaves a stale circuit or stale table active', async ({page})=>{
  await page.goto('/logic');
  await page.getByLabel('Expression',{exact:true}).fill('A AND');
  await page.getByRole('button',{name:'Generate',exact:true}).click();
  await expect(page.locator('#logic-status')).toHaveClass(/err/);
  await expect(page.locator('#circ-out svg')).toHaveCount(0);
  await page.getByLabel('Expression',{exact:true}).fill('A NAND B');
  await page.getByLabel('Expression',{exact:true}).press('Enter');
  await expect(page.locator('#logic-output')).toHaveText('Q = 1');
});

test('portrait editor restores Midnight and brings Run output into view', async ({ page }) => {
  await page.setViewportSize({ width:320, height:700 });
  await page.emulateMedia({ colorScheme:'light' });
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('dryrun.theme', 'light'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#ide-src').fill('OUTPUT "Ready"');
  await page.getByRole('button', {name:'Run',exact:true}).click();
  await expect(page.locator('#ide-output')).toHaveText('Ready');
  await expect(page.locator('#ide-output')).toBeInViewport();
  await expect(page.getByRole('tab', {name:'Problems',exact:true})).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('portrait tablet uses the whole editor width and stacks the circuit over its truth table', async ({ page }) => {
  await page.setViewportSize({ width:1024, height:1366 });
  await page.goto('/');
  const menu = page.getByRole('button', {name:'Open navigation'});
  await expect(menu).toBeVisible();
  await expect(page.locator('#rail')).toBeHidden();
  expect((await page.locator('#ide-src').boundingBox()).width).toBeGreaterThan(900);
  await menu.click();
  await page.getByRole('link', {name:'Logic',exact:true}).click();
  const diagram = await page.locator('#circ-out').boundingBox();
  const table = await page.locator('#tt-out').boundingBox();
  expect(table.y).toBeGreaterThan(diagram.y + diagram.height);
  expect(diagram.width).toBeGreaterThan(990);
});
