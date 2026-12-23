const { test, expect } = require('@playwright/test');

const readFile = (name = '"Students.txt"') => `DECLARE LineOfText : STRING
OPENFILE ${name} FOR READ
WHILE NOT EOF(${name}) DO
    READFILE ${name}, LineOfText
    OUTPUT LineOfText
ENDWHILE
CLOSEFILE ${name}`;
const writeFile = (value, mode = 'WRITE') => `OPENFILE "Students.txt" FOR ${mode}
WRITEFILE "Students.txt", "${value}"
CLOSEFILE "Students.txt"`;
const editor = page => page.locator('#ide-src');
const status = page => page.locator('#ide-status');
const output = page => page.locator('#ide-output');
const files = page => page.getByRole('dialog', {name:'Text Files'});
const contents = page => files(page).getByRole('textbox', {name:'File contents'});
async function openFiles(page) {
  await page.getByRole('button', {name:'Text Files', exact:true}).click();
  await expect(files(page)).toBeVisible();
}
async function closeFiles(page) {
  await files(page).getByRole('button', {name:'Done', exact:true}).click();
}
async function run(page) {
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Finished');
}

test.beforeEach(async ({page}) => {
  await page.route('**/_vercel/insights/**', route => route.fulfill({status:204}));
  await page.goto('/');
});

test('suggests quotes with a line number while allowing a filename variable', async ({page}) => {
  await editor(page).fill('DECLARE NameOfFile : STRING\nOPENFILE Students.txt FOR READ');
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Line 2: File names need quotes. Try OPENFILE "Students.txt" FOR READ.');

  await editor(page).fill('OPENFILE "missing.txt" FOR READ');
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Text Files');

  await editor(page).fill(`DECLARE FileName : STRING
FileName ← "Students" & ".txt"
${writeFile('Alpha')}
${readFile('FileName')}`);
  await run(page);
  await expect(output(page)).toHaveText('Alpha');
});

test('one-click example saves Alpha and Beta for another Run and after reload', async ({page}) => {
  await editor(page).fill('OUTPUT "Keep this code"');
  await openFiles(page);
  await files(page).getByRole('button', {name:'Run text file example'}).click();
  await expect(status(page)).toContainText('Finished');
  await expect(output(page)).toHaveText('Alpha\nBeta');
  await expect(editor(page)).toHaveValue(/WHILE NOT EOF\("Students\.txt"\) DO/);
  await expect(page.getByRole('tab', {name:'main.csm'})).toBeVisible();

  await editor(page).fill(readFile());
  await run(page);
  await expect(output(page)).toHaveText('Alpha\nBeta');
  await openFiles(page);
  await expect(contents(page)).toHaveValue('Alpha\nBeta');
  await closeFiles(page);

  await page.reload();
  await editor(page).fill(readFile());
  await run(page);
  await expect(output(page)).toHaveText('Alpha\nBeta');
  await editor(page).fill(writeFile('Replacement') + '\n' + readFile());
  await run(page);
  await expect(output(page)).toHaveText('Replacement');

  await editor(page).fill('OPENFILE "Students.txt" FOR WRITE\nCLOSEFILE "Students.txt"\nOPENFILE "Students.txt" FOR READ\nOUTPUT EOF("Students.txt")\nCLOSEFILE "Students.txt"');
  await run(page);
  await expect(output(page)).toHaveText('TRUE');
  await openFiles(page);
  await expect(contents(page)).toHaveValue('');
  await files(page).getByRole('button', {name:'Run text file example'}).click();
  await expect(status(page)).toContainText('Finished');
  await expect(editor(page)).toHaveValue(/WHILE NOT EOF\("Students-2\.txt"\) DO/);
  await openFiles(page);
  await files(page).getByLabel('Workspace file').selectOption('Students.txt');
  await expect(contents(page)).toHaveValue('');
});

test('creates and edits text files and imports CRLF text without an extra EOF line', async ({page}) => {
  await openFiles(page);
  await files(page).getByRole('textbox', {name:'New file name'}).fill('Students.txt');
  await files(page).getByRole('button', {name:'Create', exact:true}).click();
  await contents(page).fill('From editor');
  await files(page).getByRole('button', {name:'Save file'}).click();
  // Creating the file already showed "Saved Students.txt". Wait for the edit to commit.
  const importFile = files(page).getByLabel('Import .txt');
  await expect(importFile).toBeEnabled();
  await expect(files(page).getByRole('status')).toContainText('Saved Students.txt');
  await importFile.setInputFiles({
    name:'Imported.txt', mimeType:'text/plain', buffer:Buffer.from('First\r\n\r\nLast\r\n')
  });
  await expect(files(page).getByRole('status')).toContainText('Saved Imported.txt');
  await expect(contents(page)).toHaveValue('First\n\nLast');
  await closeFiles(page);
  await editor(page).fill(readFile('"Imported.txt"'));
  await run(page);
  await expect(output(page)).toHaveText('First\n\nLast');
  await editor(page).fill(readFile());
  await run(page);
  await expect(output(page)).toHaveText('From editor');
});

test('Stop, Reset, and runtime errors discard writes; a completed Step commits once', async ({page}) => {
  await editor(page).fill(writeFile('Alpha'));
  await run(page);
  const append = writeFile('Beta', 'APPEND');
  await editor(page).fill(append + '\nDECLARE Name : STRING\nINPUT Name');
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Waiting for a value');
  await page.getByRole('button', {name:'Stop', exact:true}).click();
  await expect(status(page)).toContainText('Stopped');

  await editor(page).fill(append + '\nOPENFILE "Missing.txt" FOR READ');
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Line 4:');

  await editor(page).fill(append);
  const step = page.getByRole('button', {name:'Step', exact:true});
  await step.click();
  await step.click();
  await page.getByRole('button', {name:'Reset', exact:true}).click();
  await step.click();
  await step.click();
  await step.click();
  await step.click();
  await expect(status(page)).toContainText('Finished');
  await step.click();
  await expect(status(page)).toContainText('This run has finished');
  await editor(page).fill(readFile());
  await run(page);
  await expect(output(page)).toHaveText('Alpha\nBeta');
});

test('Practice Run and hidden marking cannot read or modify an IDE file', async ({page}) => {
  await editor(page).fill(writeFile('Only in the IDE'));
  await run(page);
  await page.goto('/onboarding');
  await page.locator('[data-qual="0478"]').click();
  await page.getByRole('button', {name:'2027', exact:true}).click();
  await page.getByRole('button', {name:'Start learning'}).click();
  await page.goto('/practice');

  const answer = page.getByLabel('Your pseudocode');
  const original = await answer.inputValue();
  await answer.fill(original + '\n' + readFile());
  await page.getByRole('button', {name:'Run', exact:true}).click();
  await expect(page.locator('#q-status')).toContainText('no file called Students.txt');
  await page.getByRole('button', {name:'Check answer'}).click();
  await expect(page.getByRole('region', {name:'Review this answer'})).toContainText('no file called Students.txt');

  await page.goto('/');
  await editor(page).fill(readFile());
  await run(page);
  await expect(output(page)).toHaveText('Only in the IDE');
});

test('a paused run cannot overwrite a newer file saved in another browser tab', async ({page, context}) => {
  await editor(page).fill(writeFile('Original'));
  await run(page);
  await editor(page).fill(writeFile('Stale append', 'APPEND') + '\nDECLARE Name : STRING\nINPUT Name');
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Waiting for a value');

  const other = await context.newPage();
  await other.route('**/_vercel/insights/**', route => route.fulfill({status:204}));
  await other.goto('/');
  await editor(other).fill(writeFile('Newer'));
  await run(other);

  await page.locator('#ide-ask-value').fill('Continue');
  await page.locator('#ide-ask-send').click();
  await expect(status(page)).toContainText('Text files were not saved');
  await editor(page).fill(readFile());
  await run(page);
  await expect(output(page)).toHaveText('Newer');
});

test('suggests the three file modes after OPENFILE FOR without inserting a loop', async ({page}) => {
  const suggestions = page.getByRole('listbox', {name:'Suggestions'});
  await editor(page).fill('OPENFILE "Students.txt" FOR');
  await editor(page).press('Space');
  await expect(suggestions.getByRole('option')).toHaveCount(3);
  for (const mode of ['READ', 'WRITE', 'APPEND']) {
    await expect(suggestions.getByRole('option', {name:new RegExp('^' + mode)})).toBeVisible();
  }
  await editor(page).pressSequentially('AP');
  await expect(suggestions.getByRole('option')).toHaveCount(1);
  await editor(page).press('Tab');
  await expect(editor(page)).toHaveValue('OPENFILE "Students.txt" FOR APPEND');

  await editor(page).fill('OPENFILE FileName ');
  await editor(page).pressSequentially('FO');
  await editor(page).press('Tab');
  await expect(editor(page)).toHaveValue('OPENFILE FileName FOR ');
  await suggestions.getByRole('option', {name:/^WRITE/}).click();
  await expect(editor(page)).toHaveValue('OPENFILE FileName FOR WRITE');

  await editor(page).fill('');
  await editor(page).pressSequentially('FO');
  await editor(page).press('Tab');
  await expect(editor(page)).toHaveValue(/NEXT i/);
});

test('points to the misplaced loop header on line 6 and reports other unmatched NEXTs', async ({page}) => {
  const header = 'OPENFILE "AllScores.txt" FOR i ← 1 TO';
  const reproduction = '\n'.repeat(5) + header + '\n\nNEXT i';
  await editor(page).fill(reproduction);
  await page.getByRole('tab', {name:/^Problems/}).click();
  const problems = page.locator('#ide-problems');
  const primary = problems.getByRole('button', {name:/^6.*Expected READ, WRITE, or APPEND/i});
  await expect(primary).toContainText('Move the FOR loop to its own line and complete its upper bound');
  await expect(problems.getByRole('button')).toHaveCount(1);
  await primary.click();
  expect(await editor(page).evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('i');
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Line 6: Expected READ, WRITE, or APPEND');
  expect(await editor(page).evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('i');
  await expect(problems.getByRole('button')).toHaveCount(1);
  await expect(page.locator('#ide-paint .t-str')).toHaveText('"AllScores.txt"');
  await page.getByRole('button', {name:'Auto-fix code'}).click();
  await expect(editor(page)).toHaveValue(reproduction);

  await editor(page).fill(reproduction + '\nNEXT j');
  await expect(problems.getByRole('button', {name:/^9.*NEXT with no matching FOR/i})).toBeVisible();
  await editor(page).fill('NEXT i');
  await expect(problems.getByRole('button', {name:/^1.*NEXT with no matching FOR/i})).toBeVisible();
  await editor(page).fill('IF TRUE THEN\n' + header + '\nENDIF\nNEXT i');
  await expect(problems.getByRole('button', {name:/^4.*NEXT with no matching FOR/i})).toBeVisible();
  await editor(page).fill('DECLARE i : INTEGER\nFOR i ← 1 TO\nNEXT i');
  await expect(problems.getByRole('button', {name:/^2.*Expected an upper bound after TO/i})).toBeVisible();
  await page.locator('#ide-run').click();
  await expect(status(page)).toContainText('Line 2: Expected an upper bound after TO');
});

test('offers file modes immediately after FOR and runs them with a separate loop', async ({page}) => {
  const suggestions = page.getByRole('listbox', {name:'Suggestions'});
  for (const separator of [' ', '']) {
    await editor(page).fill('OPENFILE "AllScores.txt"' + separator);
    await editor(page).pressSequentially('FOR');
    await expect(suggestions.getByRole('option')).toHaveCount(3);
    await suggestions.getByRole('option', {name:/^READ/}).click();
    await expect(editor(page)).toHaveValue('OPENFILE "AllScores.txt"' + separator + 'FOR READ');
    await expect(page.locator('#ide-paint .t-kw').filter({hasText:/^READ$/})).toBeVisible();
  }
  const program = `DECLARE i : INTEGER
DECLARE LineOfText : STRING
OPENFILE "AllScores.txt" FOR WRITE
FOR i ← 1 TO 2
    WRITEFILE "AllScores.txt", i
NEXT i
CLOSEFILE "AllScores.txt"
OPENFILE "AllScores.txt" FOR APPEND
WRITEFILE "AllScores.txt", 3
CLOSEFILE "AllScores.txt"
OPENFILE "AllScores.txt" FOR READ
WHILE NOT EOF("AllScores.txt") DO
    READFILE "AllScores.txt", LineOfText
    OUTPUT LineOfText
ENDWHILE
CLOSEFILE "AllScores.txt"`;
  await editor(page).fill('DECLARE Scores ARRAY : [1:2] OF INTEGER\n' + program);
  await page.getByRole('button', {name:'Auto-fix code'}).click();
  await expect(editor(page)).toHaveValue('DECLARE Scores : ARRAY[1:2] OF INTEGER\n' + program);
  await run(page);
  await expect(output(page)).toHaveText('1\n2\n3');
});

test('completes EOF with a filename slot and lists all text file operations', async ({page}) => {
  const source = 'OPENFILE "Students.txt" FOR WRITE\nCLOSEFILE "Students.txt"\nOPENFILE "Students.txt" FOR READ\nOUTPUT ';
  const suggestions = page.getByRole('listbox', {name:'Suggestions'});
  await editor(page).fill(source);
  await editor(page).pressSequentially('EO');
  await expect(suggestions.getByRole('option', {name:/^EOF/})).toBeVisible();
  await editor(page).press('Tab');
  await expect(editor(page)).toHaveValue(source + 'EOF()');
  await editor(page).pressSequentially('"Students.txt"');
  await expect(editor(page)).toHaveValue(source + 'EOF("Students.txt")');
  await expect(page.locator('#ide-paint .t-kw').filter({hasText:/^EOF$/})).toBeVisible();
  await run(page);
  await expect(output(page)).toHaveText('TRUE');

  for (const operation of ['OPENFILE', 'READFILE', 'WRITEFILE', 'CLOSEFILE']) {
    await editor(page).fill('');
    await editor(page).pressSequentially(operation.slice(0, -1));
    await expect(suggestions.getByRole('option', {name:new RegExp('^' + operation)})).toBeVisible();
  }
  await openFiles(page);
  await files(page).getByText('Text file operations', {exact:true}).click();
  for (const operation of ['OPENFILE', 'READFILE', 'WRITEFILE', 'CLOSEFILE', 'EOF']) {
    await expect(files(page).locator('code').filter({hasText:new RegExp('^' + operation)})).toBeVisible();
  }
});
