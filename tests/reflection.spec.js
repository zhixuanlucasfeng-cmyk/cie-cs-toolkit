const {test, expect} = require('@playwright/test');

async function enterPractice(page) {
  await page.goto('/onboarding');
  await page.locator('[data-qual="0478"]').click();
  await page.getByRole('button', {name:'2027', exact:true}).click();
  await page.getByRole('button', {name:'Start learning'}).click();
  await page.goto('/practice');
  await expect(page.locator('#q-prompt')).toContainText('output the larger');
}

test('a mistake keeps its feedback and reflection through a retry, and progress shows the correction', async ({page}) => {
  await enterPractice(page);
  const code = page.getByLabel('Your pseudocode');
  const starter = await code.inputValue();
  await code.fill(starter + '\nOUTPUT 58');
  await page.getByRole('button', {name:'Check answer'}).click();
  const feedback = page.getByRole('region', {name:'Review this answer'});
  await expect(feedback).toContainText('What went wrong');
  await expect(feedback).toContainText('Try this next');
  const note = 'Compare both inputs and test the equal case.';
  await page.getByText('Write a reflection', {exact:true}).click();
  await page.getByLabel('What will you change?').fill(note);
  await page.getByRole('button', {name:'Save reflection'}).click();
  await expect(feedback).toContainText('Reflection saved');
  await page.goto('/progress');
  const mistakes = page.getByRole('region', {name:'Mistakes and review'});
  await expect(mistakes).toContainText('Needs a retry');
  await mistakes.getByText('Feedback and reflection', {exact:true}).click();
  await expect(mistakes).toContainText(note);
  await mistakes.getByRole('button', {name:'Retry question'}).click();
  await expect(page.locator('#q-prompt')).toContainText('output the larger');
  await expect(page.getByLabel('What will you change?')).toHaveValue(note);
  await code.fill(starter + '\nIF a > b THEN\n    OUTPUT a\nELSE\n    OUTPUT b\nENDIF');
  await page.getByRole('button', {name:'Check answer'}).click();
  await expect(feedback).toContainText('Corrected');
  await page.getByRole('button', {name:'Finish session'}).click();
  await expect(mistakes).toContainText('Corrected');
  await expect(mistakes).toContainText('1/5 → 5/5');
  await page.reload();
  await expect(mistakes).toContainText('Corrected');
  await expect(mistakes.getByRole('button', {name:'Retry question'})).toHaveCount(0);
  await page.goto('/practice');
  await expect(page.locator('#session-count')).toHaveText('Question 1 of 6');
});

test('a generated output question can be reopened with the same code', async ({page}) => {
  await enterPractice(page);
  for (let i = 0; i < 3; i++) await page.getByRole('button', {name:'Skip', exact:true}).click();
  await expect(page.locator('#q-prompt')).toHaveText('What does this program output?');
  const program = await page.locator('#q-example pre').innerText();
  await page.locator('#q-out').fill('wrong');
  await page.getByRole('button', {name:'Check answer'}).click();
  await expect(page.getByRole('region', {name:'Review this answer'})).toContainText(/output 1/i);
  await page.goto('/progress');
  await page.getByRole('button', {name:'Retry question'}).click();
  await expect(page.locator('#q-example pre')).toHaveText(program);
});

test('a revealed answer stays in the retry queue until an independent review', async ({page}) => {
  await enterPractice(page);
  const code = page.getByLabel('Your pseudocode');
  const starter = await code.inputValue();
  const feedback = page.getByRole('region', {name:'Review this answer'});
  const check = page.getByRole('button', {name:'Check answer'});
  await code.fill(starter + '\nOUTPUT 58');
  await check.click();
  await feedback.getByRole('button', {name:'Edit answer'}).click();
  await expect(code).toBeFocused();
  await code.fill(starter + '\nOUTPUT 57');
  await check.click();
  await page.getByRole('button', {name:'Show answer'}).click();
  const workedAnswer = await code.inputValue();
  await check.click();
  await expect(feedback).toContainText('Correct with answer shown');

  const mistakes = page.getByRole('region', {name:'Mistakes and review'});
  await page.goto('/progress');
  await mistakes.getByRole('button', {name:'Retry question'}).click();
  await code.fill(workedAnswer);
  await check.click();
  await expect(feedback).toContainText('Correct with answer shown');
  await page.getByRole('button', {name:'Finish session'}).click();
  await expect(mistakes).toContainText('Needs a retry');

  await page.clock.setFixedTime(new Date(Date.now() + 25 * 60 * 60 * 1000));
  await page.reload();
  await expect(mistakes).toContainText('Review due now');
  await mistakes.getByRole('button', {name:'Review due questions'}).click();
  await code.fill(workedAnswer);
  await check.click();
  await expect(feedback).toContainText('Corrected');
});

test('trace and truth tables identify the first wrong cell without shifting blank answers', async ({page}) => {
  await enterPractice(page);
  const check = page.getByRole('button', {name:'Check answer'});
  const feedback = page.getByRole('region', {name:'Review this answer'});
  await page.getByRole('button', {name:'Skip', exact:true}).click();
  await expect(page.locator('#q-kind-label')).toHaveText('Complete the trace table');
  const traceCell = page.locator('#q-answer input').first();
  await traceCell.fill('wrong');
  await check.click();
  await expect(feedback).toContainText(/Row 1, line \d+/);
  await expect(traceCell).toHaveAttribute('aria-invalid', 'true');

  page.once('dialog', dialog => dialog.accept());
  await page.locator('#rail-topics [data-topic="0478.10"]').click();
  if (await page.locator('#q-kind-label').innerText() !== 'Complete the truth table') {
    await page.getByRole('button', {name:'Skip', exact:true}).click();
  }
  await expect(page.locator('#q-kind-label')).toHaveText('Complete the truth table');
  await page.locator('#q-answer input').nth(1).fill('true');
  await check.click();
  await expect(feedback).toContainText('Row 1: you entered a blank');
  await expect(page.locator('#q-answer input').first()).toHaveAttribute('aria-invalid', 'true');
  await expect(feedback).toContainText('innermost brackets');
  await page.goto('/progress');
  const mistakes = page.getByRole('region', {name:'Mistakes and review'});
  await expect(mistakes).toContainText('Trace table');
  await expect(mistakes).toContainText('Truth table');
});
