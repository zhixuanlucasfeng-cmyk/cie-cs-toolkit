const {test,expect} = require('@playwright/test');

test('a first visit can trace the loop, change its condition and protect edits', async ({page}) => {
  await page.goto('/classroom');
  await page.click('#week-one-open');
  await expect(page).toHaveURL(/\/pseudocode-tools$/);
  await expect(page.locator('#tab-code-trace')).toHaveAttribute('aria-selected','true');
  const code = page.locator('#code-trace-src');
  await expect(code).toHaveValue(/IF i <> 3 THEN/);
  await expect(page.locator('#code-trace-status')).toContainText('Built 15 trace rows');
  const last = page.locator('#code-trace-out tbody tr').last();
  await expect(last).toContainText('7');
  await code.fill((await code.inputValue()).replace('<>', '='));
  await page.click('#code-trace-run');
  await expect(last).toContainText('3');
  await page.goBack();
  page.once('dialog', d=>d.dismiss());
  await page.click('#week-one-open');
  await expect(page).toHaveURL(/\/classroom$/);
  await page.goForward();
  await expect(code).toHaveValue(/IF i = 3 THEN/);
});

test('classroom challenge runs in a new editor file and keeps the original', async ({page}) => {
  await page.goto('/');
  await page.fill('#ide-src','OUTPUT "keep this file"');
  await page.locator('footer [data-route=classroom]').click();
  await page.click('#week-two-open');
  const code = page.locator('#ide-src');
  await expect(code).toHaveValue(/IF Score > 10 THEN/);
  await page.click('#ide-run');
  await expect(page.locator('#ide-output')).toHaveText('0 0 2');
  await code.fill((await code.inputValue()).replace('> 10','>= 10'));
  await page.click('#ide-run');
  await expect(page.locator('#ide-output')).toHaveText('0 2 2');
  await page.locator('#ide-tabs .ide-tab-pick').first().click();
  await expect(code).toHaveValue('OUTPUT "keep this file"');
});

test('guide example runs and Send to trace lab transfers the current source and inputs', async ({page}) => {
  await page.goto('/9618-pseudocode');
  await page.click('#guide-open');
  await page.click('#ide-run');
  await expect(page.locator('#ide-output')).toHaveText('12');
  const source = 'DECLARE x : INTEGER\nINPUT x\nOUTPUT x + 2';
  await page.fill('#ide-src',source);
  await page.fill('#ide-inputs','40');
  await page.click('#ide-send');
  await expect(page.locator('#code-trace-src')).toHaveValue(source);
  await expect(page.locator('#code-trace-inputs')).toHaveValue('40');
  await expect(page.locator('#code-trace-out')).toContainText('42');
});

test('classroom feedback is optional, labelled and excludes code',async ({page})=>{
  const reports=[];
  await page.route('**/api/feedback', async route=>{
    reports.push(route.request().postDataJSON());
    await route.fulfill({status:201,json:{receipt:'12345abcde'}});
  });
  await page.goto('/classroom');
  await page.click('#classroom-feedback');
  await expect(page.locator('#feedback-attachment')).toBeHidden();
  await expect(page.locator('#feedback-message')).toHaveAttribute('placeholder',/Week/);
  expect(reports).toEqual([]);
  await page.fill('#feedback-message','Week 1. 17 of 20 explained the repeated value.');
  await page.click('#feedback-submit');
  await expect.poll(()=>reports.length).toBe(1);
  expect(reports[0].includeCode).toBe(false);
  expect(reports[0].message).toContain('[Classroom] Week 1.');
  expect(reports[0].code).toBeUndefined();
});

test('printed student worksheet omits solutions even after they were opened',async ({page,browserName},info)=>{
  await page.goto('/classroom');
  for (const item of await page.locator('#view-classroom summary').all()) await item.click();
  await page.locator('#week-one-grid input').first().fill('99');
  await page.click('#week-one-check');
  await page.emulateMedia({media:'print'});
  await expect(page.locator('#week-one-code')).toBeVisible();
  await expect(page.locator('#week-two-code')).toBeVisible();
  await expect(page.locator('#view-classroom details:visible')).toHaveCount(0);
  await expect(page.locator('#classroom-feedback')).toBeHidden();
  await expect(page.locator('.worksheet-grid input:visible')).toHaveCount(0);
  await expect(page.locator('#week-one-note')).toBeHidden();
  await expect(page.locator('.appbar')).toBeHidden();
  if (browserName === 'chromium') {
    const margin='14mm';
    await page.pdf({path:info.outputPath('worksheet.pdf'),format:'A4',margin:{top:margin,right:margin,bottom:margin,left:margin}});
  }
});

test('students get a specific hint, can retry and keep their predictions while tracing',async({page})=>{
  const sent=[];
  await page.route('**/api/**',route=>{sent.push(route.request().url());return route.abort()});
  await page.setViewportSize({width:375,height:812});
  await page.goto('/classroom');
  const fillRow=async (selector,values)=>{
    const inputs=page.locator(selector+' input');
    await expect(inputs).toHaveCount(values.length);
    for (let i=0;i<values.length;i++) await inputs.nth(i).fill(String(values[i]));
  };
  await page.click('#week-one-check');
  await expect(page.locator('#week-one-note')).toContainText('Total at i = 1');
  await fillRow('#week-one-grid',[1,3,6,7]);
  await page.click('#week-one-check');
  const wrong=page.getByLabel('Total at i = 3');
  await expect(wrong).toHaveAttribute('aria-invalid','true');
  await expect(page.locator('#week-one-note')).toContainText('skipped');
  await page.click('#week-one-open');
  await page.goBack();
  await expect(wrong).toHaveValue('6');
  await wrong.fill('3');
  await page.click('#week-one-check');
  await expect(page.locator('#week-one-note')).toContainText('All four');
  await fillRow('#week-two-grid',[0,2,2,0,2,2]);
  await page.click('#week-two-check');
  await expect(page.locator('#week-two-note')).toContainText('Actual at Score = 10');
  await page.getByLabel('Actual at Score = 10').fill('0');
  await page.click('#week-two-check');
  await expect(page.locator('#week-two-note')).toContainText('Both rows');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.click('#classroom-feedback');
  await expect(page.locator('#feedback-message')).toHaveValue('');
  expect(sent).toEqual([]);
  await page.reload();
  await expect(wrong).toHaveValue('');
});

test('trace keeps a comma in a name and discards writes to the editor workspace',async ({page})=>{
  await page.goto('/');
  const filename = '"Roster.txt"';
  await page.fill('#ide-src','OPENFILE '+filename+' FOR WRITE\nWRITEFILE '+filename+', "Alpha"\nCLOSEFILE '+filename);
  await page.click('#ide-run');
  await expect(page.locator('#ide-status')).toContainText('Text files saved');
  const read='DECLARE S : STRING\nOPENFILE '+filename+' FOR READ\nREADFILE '+filename+', S\nOUTPUT S\nCLOSEFILE '+filename;
  await page.fill('#ide-src',read+'\nINPUT S\nOUTPUT S\nOPENFILE '+filename+' FOR WRITE\nCLOSEFILE '+filename);
  await page.fill('#ide-inputs','Smith, Alex');
  await page.click('#ide-send');
  await expect(page.locator('#code-trace-out')).toContainText('Alpha');
  await expect(page.locator('#code-trace-out')).toContainText('Smith, Alex');
  await page.goBack();
  await page.fill('#ide-src',read);
  await page.click('#ide-run');
  await expect(page.locator('#ide-output')).toHaveText('Alpha');
});

test('lessons and worked examples are readable without JS on a narrow screen',async ({browser,baseURL})=>{
  const context=await browser.newContext({javaScriptEnabled:false,viewport:{width:375,height:812}});
  const page=await context.newPage();
  for (const [path,selector,words] of [['/classroom','#week-one-code','FOR i'],['/9618-pseudocode','#guide-code','RETURNS'],['/pseudocode-tools','#trace-lesson','Total']]) {
    const response=await page.goto(baseURL+path);
    expect(response.status()).toBe(200);
    await expect(page.locator(selector)).toBeVisible();
    await expect(page.locator(selector)).toContainText(words);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  }
  await context.close();
});
