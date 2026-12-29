const {test,expect} = require('@playwright/test');

async function collect(page) {
  const sent = [];
  await page.context().route('**/api/return-visit', async route => {
    const data = route.request().postDataJSON();
    expect(Object.keys(data).sort()).toEqual(data.first === undefined ? ['day','kind'] : ['day','first','kind']);
    sent.push(data);
    await route.fulfill({status:204});
  });
  return sent;
}
async function run(page, code, status='Finished') {
  await page.locator('#ide-src').fill(code);
  await page.click('#ide-run');
  await expect(page.locator('#ide-status')).toContainText(status);
}
async function enableLearning(page) {
  await page.goto('/settings');
  await page.check('#share-learning-counts');
  await page.goto('/');
}
test('an optional inline choice covers only the current and future successful outcomes',async({page})=>{
  const sent=await collect(page);
  await page.goto('/');
  await run(page,'OUTPUT "not uploaded"');
  await expect(page.locator('#count-invite')).toBeVisible();
  expect(sent).toEqual([]);
  await page.click('#ide-reset');
  await expect(page.locator('#count-invite')).toBeHidden();
  await run(page,'OUTPUT 42');
  await page.click('#counts-allow');
  await expect.poll(()=>sent.map(s=>s.kind)).toEqual(['new','run']);
  await expect(page.locator('#count-invite')).toBeHidden();
  await page.goto('/settings');
  await page.uncheck('#share-learning-counts');
  await page.goto('/');
  await run(page,'OUTPUT 12');
  await expect(page.locator('#count-invite')).toBeHidden();
  expect(sent).toHaveLength(2);
});
test('declining, earlier visit-only consent and privacy signals do not report activity',async({page})=>{
  const sent=await collect(page);
  await page.goto('/settings');
  await page.check('#share-visit-counts');
  await expect.poll(()=>sent.length).toBe(1);
  await page.goto('/');
  await run(page,'OUTPUT 1');
  await page.click('#counts-decline');
  await page.reload();
  await run(page,'OUTPUT 2');
  await expect(page.locator('#count-invite')).toBeHidden();
  await page.addInitScript(()=>{
    localStorage.setItem('dryrun.learningCounts.enabled','yes');
    Object.defineProperty(navigator,'globalPrivacyControl',{value:true});
  });
  await page.goto('/');
  await run(page,'OUTPUT 3');
  expect(sent.map(x=>x.kind)).toEqual(['new']);
});
test('only a completed run counts, and a changed failed program counts as one fix',async({page})=>{
  const sent=await collect(page);
  await enableLearning(page);
  await run(page,'DECLARE n : INTEGER\nINPUT n\nOUTPUT n','Waiting');
  await page.click('#ide-stop');
  await expect(page.locator('#ide-status')).toContainText('Stopped');
  await run(page,'OUTPUT 1 / 0','Cannot divide by 0');
  expect(sent).toHaveLength(0);
  await run(page,'OUTPUT 1 / 2');
  await expect.poll(()=>sent.map(e=>[e.kind,e.first])).toEqual([['fix',true]]);
  await page.locator('#ide-src').fill('DECLARE n : INTEGER\nINPUT n\nOUTPUT n');
  await page.click('#ide-step');
  await expect(page.locator('#ide-status')).toContainText('Step');
  await page.click('#ide-continue');
  await expect(page.locator('#ide-ask')).toBeVisible();
  expect(sent).toHaveLength(1);
  await page.fill('#ide-ask-value','42');
  await page.click('#ide-ask-send');
  await expect(page.locator('#ide-output')).toContainText('42');
  await expect.poll(()=>sent.map(e=>[e.kind,e.first])).toEqual([['fix',true],['run',false]]);
  await run(page,'OUTPUT (','Line');
  await page.click('#ide-newfile');
  await run(page,'OUTPUT "other file"');
  await expect.poll(()=>sent.map(e=>e.kind)).toEqual(['fix','run','run']);
});
test('first solve per session item counts, a reveal or repeated Check does not',async({page})=>{
  const sent=await collect(page);
  await enableLearning(page);
  await page.goto('/onboarding');
  await page.locator('[data-qual="0478"]').click();
  await page.getByRole('button',{name:'2027',exact:true}).click();
  await page.getByRole('button',{name:'Start learning'}).click();
  await page.goto('/practice');
  const code=page.getByLabel('Your pseudocode');
  const starter=await code.inputValue();
  const check=page.locator('#btn-q-check');
  await code.fill(starter+'\nOUTPUT 5');
  await check.click();
  expect(sent).toEqual([]);
  const answer=starter+'\nIF a > b THEN\nOUTPUT a\nELSE\nOUTPUT b\nENDIF';
  await code.fill(answer);
  await check.click();
  await expect.poll(()=>sent.map(x=>[x.kind,x.first])).toEqual([['solve',true]]);
  await code.fill(answer+'\n// Done');
  await check.click();
  await page.click('#btn-q-next');
  for (let i=0;i<2;i++) await page.getByRole('button',{name:'Skip',exact:true}).click();
  await page.fill('#q-out','wrong');
  await check.click();
  await page.fill('#q-out','still wrong');
  await check.click();
  page.on('dialog', d=>d.accept());
  await page.click('#btn-q-show');
  await check.click();
  await expect(page.locator('#q-status')).toContainText('answer shown');
  expect(sent).toHaveLength(1);
});
test('failed count writes can retry, and two tabs agree on the first run each Dubai day',async({page,context})=>{
  const events=[];
  await context.route('**/api/return-visit',async route=>{
    events.push(route.request().postDataJSON());
    await route.fulfill({status:events.length===1 ? 503 : 204});
  });
  await page.clock.setFixedTime(new Date('2026-12-28T19:59:00Z'));
  await page.goto('/settings');
  await page.check('#share-visit-counts');
  await expect.poll(()=>events.length).toBe(1);
  await page.reload();
  await expect.poll(()=>events.map(x=>x.kind)).toEqual(['new','new']);
  await page.check('#share-learning-counts');
  await page.goto('/');
  const other=await context.newPage();
  await other.goto('/');
  await Promise.all([run(page,'OUTPUT 11'),run(other,'OUTPUT 22')]);
  await expect.poll(()=>events.filter(x=>x.kind==='run').map(x=>x.first)).toEqual([true,false]);
  await page.clock.setFixedTime(new Date('2026-12-28T20:01:00Z'));
  await run(page,'OUTPUT 33');
  await expect.poll(()=>events.slice(-2)).toEqual([{day:'2026-12-29',kind:'returning'},{day:'2026-12-29',kind:'run',first:true}]);
  await other.close();
});
test('a stale tab cannot double count a browser, and opting out clears shared dates',async({page,context})=>{
  const sent=await collect(page);
  await enableLearning(page);
  const other=await context.newPage();
  // WebKit can grant the lock before propagating the other tab's localStorage write.
  await other.addInitScript(()=>{
    const read=Storage.prototype.getItem;
    Storage.prototype.getItem=function(key){
      return key==='dryrun.learningCounts.runDay' ? null : read.call(this,key);
    };
  });
  await other.goto('/');
  await run(page,'OUTPUT 11');
  await run(other,'OUTPUT 22');
  await expect.poll(()=>sent.length).toBe(2);
  expect(sent.map(e=>e.first)).toEqual([true,false]);
  await other.close();
  await page.goto('/settings');
  await page.uncheck('#share-learning-counts');
  await page.check('#share-learning-counts');
  await page.locator('footer a[data-route="ide"]').click();
  await run(page,'OUTPUT 33');
  await expect.poll(()=>sent.map(e=>e.first)).toEqual([true,false,true]);
});
test('a browser without IndexedDB can still deduplicate runs',async({page})=>{
  const sent=await collect(page);
  await page.addInitScript(()=>Object.defineProperty(window,'indexedDB',{value:undefined}));
  await enableLearning(page);
  await run(page,'OUTPUT 7');
  await run(page,'OUTPUT 8');
  await expect.poll(()=>sent.map(e=>e.first)).toEqual([true,false]);
});
test('owner can view and lock the counts in the private inbox',async({page})=>{
  await page.route('**/api/feedback*',async route=>{
    expect(route.request().headers().authorization).toBe('Bearer '+'x'.repeat(43));
    const counts=route.request().url().includes('?activity=week');
    await route.fulfill({json:counts ? {days:[{day:'2026-12-29',runs:7,fixes:2,solved:1,runBrowsers:4,practiceBrowsers:1,new:3,returning:2}]}:{total:0,reports:[]}});
  });
  await page.goto('/feedback-inbox');
  await expect(page.locator('#show-activity')).toBeHidden();
  await page.fill('#key','x'.repeat(43));
  await page.click('#login button');
  await page.click('#show-activity');
  await expect(page.locator('#daily-counts td')).toHaveText(['2026-12-29','7','2','1','4','1','3','2']);
  await page.click('#lock');
  await expect(page.locator('#daily-counts')).toBeEmpty();
});
