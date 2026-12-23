const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const context = { module:{exports:{}}, console };
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
const { runProgram, createRun, createStore, memoryBackend, autoFixPseudo, checkSource } = context.module.exports;
test('Auto-fix closes nested blocks from the inside and only assigns at a statement target', () => {
  const source = 'DECLARE i INTEGER\nFOR i = 1 TO 2\n    IF i = 1 THEN\n        PRINT "Yes";';
  const fixed = autoFixPseudo(source).code;
  assert.equal(fixed,'DECLARE i : INTEGER\nFOR i ← 1 TO 2\n    IF i = 1 THEN\n        OUTPUT "Yes"\n    ENDIF\nNEXT i');
  assert.equal(runProgram(fixed,'').env.output.join(''),'Yes');
  assert.equal(autoFixPseudo(fixed).code, fixed);
  assert.equal(autoFixPseudo(source + '\nNEXT i').code, fixed);
  for (const [header,body,end] of [
    ['PROCEDURE Test()', 'OUTPUT 2','ENDPROCEDURE'],
    ['FUNCTION Test() RETURNS INTEGER','RETURN 2','ENDFUNCTION'],
    ['WHILE FALSE DO','OUTPUT 0','ENDWHILE'],
    ['CASE OF 2','2: OUTPUT "Pass"','ENDCASE']
  ]) {
    const text = header + '\n    ' + body;
    assert.equal(autoFixPseudo(text).code, text + '\n' + end);
  }
});
test('Auto-fix leaves uncertain boundaries, modes, bounds, stray ends and literal text alone', () => {
  for (const source of ['REPEAT\n    OUTPUT 2','IF FALSE THEN\n    OUTPUT 2\nOUTPUT 3',
    'FOR i ← 1 TO\nNEXT i','NEXT i','OPENFILE "AllScores.txt" FOR i ← 1 TO\n\nNEXT i']) {
    const fix = autoFixPseudo(source);
    assert.equal(fix.code,source);
    assert.ok(fix.error?.line);
  }
  const literal = 'OUTPUT "Don’t change ( // = == [0] or ;" // ‘x’ == ;';
  assert.equal(autoFixPseudo(literal).code,literal);
  assert.equal(checkSource(literal).length,0);
  const files = 'OPENFILE Students.txt FOR READ\nWHILE NOT EOF(Students.txt) DO\n    READFILE Students.txt, name\nENDWHILE\nCLOSEFILE Students.txt';
  assert.equal(autoFixPseudo(files).code,files.replaceAll('Students.txt','"Students.txt"'));
  const variable = 'DECLARE f : STRING\nf ← "Students.txt"\nOPENFILE f FOR READ\nCLOSEFILE f';
  assert.equal(autoFixPseudo(variable).code,variable);
});
for (const sample of require('./classroom-programs.cjs')) {
  test(sample.name, () => {
    const result = runProgram(sample.code, sample.inputs || '');
    assert.equal(result.env.output.join('\n'), sample.output);
  });
}
test('backup merge keeps the latest reflection and the original marks exactly once', () => {
  const original = createStore(memoryBackend());
  original.setProfile({ qualification:'0478', syllabusId:'0478-2026-2028', examYear:2027, level:'IGCSE' });
  original.recordAttempt({ attemptId:'first', questionId:'trace:42', topicId:'0478.7',
    kind:'trace', correct:false, marksAwarded:2, marksAvailable:4, reviewFeedback:'Check row 2.' });
  const earlyBackup = original.exportJSON();
  assert.equal(original.saveReflection('first', 'Recalculate the loop counter.'), true);
  const backupWithNote = original.exportJSON();
  const restored = createStore(memoryBackend());
  assert.equal(restored.importJSON(earlyBackup).ok, true);
  assert.equal(restored.importJSON(backupWithNote).ok, true);
  assert.equal(restored.importJSON(earlyBackup).ok, true);
  const [entry] = restored.attempts();
  assert.equal(restored.attempts().length, 1);
  assert.equal(entry.marksAwarded, 2);
  assert.equal(entry.reflection, 'Recalculate the loop counter.');
  assert.equal(entry.reviewFeedback, 'Check row 2.');
  assert.equal(restored.reviews()['trace:42'].topicId, '0478.7');
  assert.equal(restored.exportAnonymised().includes(entry.reflection), false);
});
test('interactive INPUT inside a function suspends and resumes without losing execution', () => {
  const sample = require('./classroom-programs.cjs').find(s => s.name === 'function reads input');
  const run = createRun(sample.code, '', {interactive:true});
  run.advance(100);
  assert.equal(run.state, 'WAITING_FOR_INPUT');
  assert.equal(run.provideInput('8').ok, true);
  while (run.advance(100)) {}
  assert.equal(run.state, 'FINISHED');
  assert.equal(run.env.output.join('\n'), '16');
});
test('a called routine sees globals, not the caller local variables', () => {
  assert.equal(runProgram(`DECLARE n : INTEGER
n ← 10
FUNCTION ReadGlobal() RETURNS INTEGER
RETURN n
ENDFUNCTION
PROCEDURE Outer(n : INTEGER)
OUTPUT ReadGlobal()
ENDPROCEDURE
CALL Outer(99)`, '').env.output.join('\n'), '10');
});
test('grouped parameters share an explicit type', () => {
  assert.equal(runProgram(`FUNCTION Add(a, b : INTEGER) RETURNS INTEGER
RETURN a + b
ENDFUNCTION
OUTPUT Add(3, 4)`, '').env.output.join('\n'), '7');
});
test('function execution yields so Stop and step limits can interrupt it', () => {
  const code = 'FUNCTION Forever() RETURNS INTEGER\nWHILE TRUE\nENDWHILE\nRETURN 0\nENDFUNCTION\nOUTPUT Forever()';
  const run = createRun(code, '', {maxSteps:20});
  run.advance(2);
  assert.equal(run.state, 'RUNNING');
  assert.equal(run.stepCount, 2);
  run.stop();
  assert.equal(run.stopped, true);
  assert.throws(() => runProgram(code, '', {maxSteps:20}), /Execution passed 20 steps/);
});
test('RETURN values and CALL/FUNCTION distinctions still produce useful errors', () => {
  assert.throws(() => runProgram('FUNCTION Bad() RETURNS INTEGER\nRETURN "x"\nENDFUNCTION\nOUTPUT Bad()', ''), /INTEGER/);
  assert.throws(() => runProgram('FUNCTION Missing() RETURNS INTEGER\nOUTPUT "hi"\nENDFUNCTION\nOUTPUT Missing()', ''), /without a RETURN/);
  assert.throws(() => runProgram('PROCEDURE P()\nENDPROCEDURE\nOUTPUT P()', ''), /PROCEDURE/);
});

test('file runs copy their starting state and hidden cases start independently', () => {
  const { gradeSubmission, questionById } = context.module.exports;
  const read = 'DECLARE s : STRING\nOPENFILE "Students.txt" FOR READ\nWHILE NOT EOF("Students.txt") DO\nREADFILE "Students.txt", s\nOUTPUT s\nENDWHILE\nCLOSEFILE "Students.txt"';
  const files = new Map([['Students.txt', ['Alpha']]]);
  const append = 'OPENFILE "Students.txt" FOR APPEND\nWRITEFILE "Students.txt", "Beta"\nCLOSEFILE "Students.txt"';
  assert.equal(runProgram(append + '\n' + read, '', {files}).env.output.join('|'), 'Alpha|Beta');
  assert.deepEqual(files.get('Students.txt'), ['Alpha']);
  assert.throws(() => runProgram(read, ''), /no file called Students\.txt/);

  const question = {
    ...questionById('q-larger-of-two'),
    requiredConstructs:[],
    hiddenCases:[{inputs:[], expect:['Beta']}, {inputs:[], expect:['Beta']}]
  };
  assert.equal(gradeSubmission(question, append + '\n' + read).passedCases, 2);
  assert.equal(gradeSubmission(question, read).passedCases, 0);
});
