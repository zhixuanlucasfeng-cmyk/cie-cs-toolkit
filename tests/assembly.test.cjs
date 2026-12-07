const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createMachine, step} = require('../assembly.js');

function finish(cpu) {
  for (let i = 0; i < 100 && !cpu.halted; i++) assert(step(cpu));
  assert(cpu.halted);
}

test('executes indexed and indirect addressing, labels, compares and ASCII output', () => {
  const cpu = createMachine(`
    JMP Start
    Value: #64
    Letter: #65
    Pointer: #2
    Start: LDR #1
    LDX Value
    CMI Pointer
    JPN Fail
    STO 100
    LDI Pointer
    CMP #65
    JPE Print
    Fail: LDM #33
    Print: OUT
    END
  `);
  assert(step(cpu));
  assert.equal(cpu.pc, 4);
  finish(cpu);
  assert.equal(cpu.ix, 1);
  assert.equal(cpu.acc, 65);
  assert.equal(cpu.memory.get(100), 65);
  assert.equal(cpu.output, 'A');
  assert.deepEqual(cpu.trace.find(row => row.op === 'STO').write, [100, 65]);
  assert.equal(cpu.trace.some(row => row.address === 12), false);
});

test('pauses before IN and applies the configured unsigned word size', () => {
  const cpu = createMachine('IN\nADD B11000000\nXOR &01\nLSL #1\nLSR #1\nOUT\nEND', 8);
  assert.equal(step(cpu), false);
  assert.equal(cpu.pc, 0);
  assert.equal(cpu.trace.length, 0);
  assert.throws(() => step(cpu, 'é'), /ASCII/);
  assert(step(cpu, 'A'));
  finish(cpu);
  assert.equal(cpu.output, '\0');
  assert.equal(createMachine('END', 16).wordBits, 16);
});

test('reports source lines for invalid programs and stops unbounded execution', () => {
  assert.throws(() => createMachine('LDM #1\nJMP Missing'), /Line 2.*unknown/);
  assert.throws(() => createMachine('IN #1'), /Line 1.*operand/);
  assert.throws(() => createMachine('LDM 1'), /Line 1.*denary/);
  assert.throws(() => step(createMachine('JPE 0')), /Line 1.*CMP/);
  const cpu = createMachine('Loop: JMP Loop');
  for (let i = 0; i < 1000; i++) step(cpu);
  assert.throws(() => step(cpu), /1,000/);
});
