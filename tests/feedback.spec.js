const {test, expect} = require('@playwright/test');

test('sending feedback uses only DryRun, even with an old mail provider header', async ({page}) => {
  await page.goto('/');
  const origin = new URL(page.url()).origin;
  const external = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (url.pathname === '/api/feedback') {
      return route.fulfill({status:201, json:{receipt:'ab12345678'}, headers:{'X-Feedback-Form':'a'.repeat(32)}});
    }
    return route.continue();
  });
  await page.click('#ide-feedback');
  await expect(page.locator('#feedback-dialog')).toContainText('The site owner gets your message and any code you attach by email');
  await expect(page.locator('#feedback-dialog')).toContainText('Leave out personal details and passwords');
  await page.fill('#feedback-message','Private feedback');
  await page.click('#feedback-submit');
  await expect(page.locator('#feedback-status')).toContainText('#ab12345678');
  await page.click('#feedback-cancel');
  expect(external).toEqual([]);
});

test('a private report needs no course, retries without data loss and only sends code on request', async ({page}) => {
  const received = [];
  await page.route('**/api/feedback', async route => {
    received.push(route.request().postDataJSON());
    if (received.length === 1) return route.fulfill({status:503});
    await route.fulfill({status:201, json:{receipt:'abcdef0123'}});
  });
  await page.goto('/');
  const source = 'OUTPUT "only if selected"';
  await page.fill('#ide-src', source);
  await page.fill('#ide-inputs', 'do not send');
  await page.click('#ide-feedback');
  await page.fill('#feedback-message', '  ');
  await page.click('#feedback-submit');
  await expect(page.locator('#feedback-status')).toContainText('Write a message');
  await page.fill('#feedback-message', 'Please check the output.');
  await page.locator('#feedback-message').press('Control+Enter');
  await expect(page.locator('#ide-output')).toBeEmpty();
  await page.click('#feedback-submit');
  await expect(page.locator('#feedback-status')).toContainText('Delivery unconfirmed');
  await expect(page.locator('#feedback-message')).toHaveValue('Please check the output.');
  await page.click('#feedback-submit');
  await expect(page.locator('#feedback-status')).toContainText('#abcdef0123');
  expect(received).toHaveLength(2);
  expect(received[0]).toEqual({category:'bug', message:'Please check the output.', includeCode:false, emailCopy:true, nonce:expect.any(String)});
  expect(received[1]).toEqual(received[0]);
  await page.click('#feedback-cancel');
  await page.click('#ide-feedback');
  await page.check('#feedback-include');
  await expect(page.locator('#feedback-preview')).toHaveText(source);
  await page.fill('#feedback-message', 'Please check my program.');
  await page.click('#feedback-submit');
  await expect(page.locator('#feedback-status')).toContainText('Feedback sent');
  expect(received[2]).toEqual({category:'bug', message:'Please check my program.', includeCode:true, code:source, emailCopy:true, nonce:expect.any(String)});
  await page.click('#feedback-cancel');
  await page.click('#ide-feedback');
  await expect(page.locator('#feedback-include')).not.toBeChecked();
  await expect(page.locator('#feedback-preview')).toBeEmpty();
  await page.keyboard.press('Escape');
  await expect(page.locator('#ide-feedback')).toBeFocused();
});

test('Progress separates local notes from deliberate submissions', async ({page}) => {
  const reports = [];
  await page.route('**/api/feedback', route => {
    reports.push(route.request().postDataJSON());
    return route.fulfill({status:201, json:{receipt:'123456abcd'}});
  });
  await page.goto('/onboarding');
  await page.locator('[data-qual="0478"]').click();
  await page.getByRole('button', {name:'2027', exact:true}).click();
  await page.getByRole('button', {name:'Start learning'}).click();
  await page.goto('/progress');
  await page.fill('#fb-text','My local note');
  await page.click('#btn-fb-save');
  await page.reload();
  await expect(page.locator('#ev-feedback-list')).toContainText('My local note');
  expect(reports).toHaveLength(0);
  await page.selectOption('#fb-role','teacher');
  await page.selectOption('#fb-rating','4');
  await page.fill('#fb-text','More exercises please');
  await page.click('#btn-fb-send');
  await expect(page.locator('#feedback-rating')).toContainText('teacher');
  await expect(page.locator('#feedback-attachment')).toBeHidden();
  await page.selectOption('#feedback-category','feature');
  await page.click('#feedback-submit');
  await expect(page.locator('#feedback-status')).toContainText('#123456abcd');
  expect(reports).toEqual([{category:'feature', role:'teacher', rating:4, message:'More exercises please', includeCode:false, emailCopy:true, nonce:expect.any(String)}]);
});

test('inbox keeps the key out of URLs, renders reports as text and can lock again', async ({page}) => {
  const key = 'x'.repeat(43);
  await page.route('**/api/feedback*', route => {
    const request = route.request();
    expect(request.url()).not.toContain(key);
    if (request.headers().authorization !== 'Bearer ' + key) return route.fulfill({status:401});
    const older = request.url().includes('?after=');
    return route.fulfill({json:{total:2, next:older ? null : 'older', reports:[{
      category:'result', receipt:'0123456789', date:'2026-12-01T04:01:00Z',
      message:older ? 'Earlier' : '<img src=x>', code:'<b>Test</b>'
    }]}});
  });
  await page.goto('/feedback-inbox');
  await page.fill('#key', 'wrong');
  await page.click('#login button');
  await expect(page.locator('#status')).toContainText('not accepted');
  await page.fill('#key',key);
  await page.click('#login button');
  await expect(page.locator('#reports')).toContainText('<img src=x>');
  await expect(page.locator('#reports img, #reports b')).toHaveCount(0);
  await page.click('summary');
  await expect(page.locator('pre')).toHaveText('<b>Test</b>');
  await page.click('#older');
  await expect(page.locator('article')).toHaveCount(2);
  await page.click('#refresh');
  await expect(page.locator('article')).toHaveCount(1);
  await page.click('#lock');
  await expect(page.locator('#reports')).toBeEmpty();
  await expect(page.locator('#key')).toHaveValue('');
  expect(await page.evaluate(() => JSON.stringify([localStorage,sessionStorage]))).not.toContain(key);
});
