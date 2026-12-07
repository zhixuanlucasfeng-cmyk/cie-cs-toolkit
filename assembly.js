'use strict';

const DryRunAssembly = (() => {
  const operandModes = {
    LDM:'denary', LDD:'address', LDI:'address', LDX:'address', LDR:'denary',
    MOV:'index register', STO:'address', ADD:'value', SUB:'value',
    INC:'register', DEC:'register', JMP:'jump', CMP:'compare', CMI:'address',
    JPE:'jump', JPN:'jump', IN:'none', OUT:'none', END:'none',
    AND:'value', XOR:'value', OR:'value', LSL:'shift', LSR:'shift'
  };
  const identifier = /^[A-Z_][A-Z_0-9]*$/i;
  const stepLimit = 1000;
  const maxAddress = 0xffffffff;
  const lineError = (line, message) => new Error('Line ' + line + ': ' + message);

  function numberValue(source) {
    if (/^#-?\d+$/.test(source)) return Number(source.slice(1));
    if (/^B[01]+$/.test(source)) return parseInt(source.slice(1), 2);
    if (/^&[0-9A-F]+$/.test(source)) return parseInt(source.slice(1), 16);
    return NaN;
  }

  function parseOperand(instruction, labels, instructions, wordMask) {
    const {mode, operand, line, op} = instruction;
    if (mode === 'none') {
      if (operand) throw lineError(line, op + ' takes no operand.');
      return;
    }
    if (mode === 'register' || mode === 'index register') {
      if (operand === 'IX' || (mode === 'register' && operand === 'ACC')) return operand.toLowerCase();
      throw lineError(line, op + ' expects ' + (mode === 'register' ? 'ACC or IX.' : 'IX.'));
    }
    if (['denary', 'shift'].includes(mode) ||
        (mode === 'compare' && operand.startsWith('#')) ||
        (mode === 'value' && /^(#|&|B[01]+$)/.test(operand))) {
      const number = numberValue(operand);
      if ((mode !== 'value' && !operand.startsWith('#')) || !Number.isSafeInteger(number)) {
        throw lineError(line, op + ' expects ' + (mode === 'value' ? 'a number such as #5, B101 or &05.' : 'a denary operand such as #5.'));
      }
      if ((mode === 'shift' && number < 0) || number < -wordMask - 1 || number > wordMask) {
        throw lineError(line, 'Operand is out of range for the selected word size.');
      }
      instruction.immediate = true;
      return number;
    }
    const address = /^\d+$/.test(operand) ? Number(operand) : labels.get(operand);
    if (!Number.isSafeInteger(address) || address < 0 || address > maxAddress) {
      throw lineError(line, 'Missing or unknown address' + (operand ? ' "' + operand + '".' : '.'));
    }
    if (mode === 'jump' && !instructions.has(address)) {
      throw lineError(line, 'Jump target ' + operand + ' has no instruction.');
    }
    return address;
  }

  function createMachine(source, wordBits = 8) {
    const wordMask = 2 ** wordBits - 1;
    const labels = new Map();
    const instructions = new Map();
    const memory = new Map();
    let address = 0;

    // First pass assigns an address to each instruction or data word.
    for (const [index, raw] of source.split(/\r?\n/).entries()) {
      const line = index + 1;
      let code = raw.split(/;|\/\//, 1)[0].trim().toUpperCase();
      if (!code) continue;
      const prefix = code.match(/^(\w+)\s*:\s*/);
      if (prefix) {
        const name = prefix[1];
        if (/^\d+$/.test(name)) {
          address = Number(name);
        } else {
          if (!identifier.test(name) || labels.has(name)) throw lineError(line, 'Invalid or repeated label "' + name + '".');
          labels.set(name, address);
        }
        code = code.slice(prefix[0].length);
      }
      if (!Number.isSafeInteger(address) || address > maxAddress || instructions.has(address) || memory.has(address)) {
        throw lineError(line, 'Invalid or repeated address ' + address + '.');
      }
      if (!code) continue;
      const [op, ...rest] = code.split(/\s+/);
      if (Object.hasOwn(operandModes, op)) {
        instructions.set(address, {line, op, operand:rest.join(' '), mode:operandModes[op]});
      } else {
        const value = prefix ? numberValue(code) : NaN;
        if (!Number.isFinite(value)) throw lineError(line, 'Unknown instruction "' + op + '".');
        if (!Number.isSafeInteger(value) || value < -wordMask - 1 || value > wordMask) {
          throw lineError(line, 'Data is out of range for the selected word size.');
        }
        memory.set(address, (value & wordMask) >>> 0);
      }
      address++;
    }
    if (!instructions.size) throw new Error('Write at least one instruction.');
    // Resolve forward references once every instruction and label is known.
    for (const instruction of instructions.values()) {
      instruction.value = parseOperand(instruction, labels, instructions, wordMask);
    }
    return {
      wordBits, wordMask, instructions, memory, pc:instructions.keys().next().value,
      acc:0, ix:0, equal:null, output:'', halted:false, trace:[]
    };
  }

  function step(cpu, input) {
    if (cpu.halted) return false;
    if (cpu.trace.length >= stepLimit) throw new Error('Stopped after 1,000 instructions. Check for an endless loop.');
    const address = cpu.pc;
    const instruction = cpu.instructions.get(address);
    if (!instruction) throw new Error('No instruction at address ' + address + '. Check for a missing END or jump.');
    const {line, op, operand, value, immediate} = instruction;
    const wrap = number => (number & cpu.wordMask) >>> 0;
    const checkData = location => {
      if (location > maxAddress || cpu.instructions.has(location)) {
        throw lineError(line, 'Address ' + location + ' is not a data location.');
      }
    };
    const read = location => {
      checkData(location);
      return cpu.memory.get(location) ?? 0;
    };
    const data = () => immediate ? wrap(value) : read(value);
    let next = address + 1;
    let write = null;
    let printed = '';
    switch (op) {
      case 'LDM': cpu.acc = data(); break;
      case 'LDD': cpu.acc = read(value); break;
      case 'LDI': cpu.acc = read(read(value)); break;
      case 'LDX': cpu.acc = read(value + cpu.ix); break;
      case 'LDR': cpu.ix = data(); break;
      case 'MOV': cpu.ix = cpu.acc; break;
      case 'STO':
        checkData(value);
        cpu.memory.set(value, cpu.acc);
        write = [value, cpu.acc];
        break;
      case 'ADD': cpu.acc = wrap(cpu.acc + data()); break;
      case 'SUB': cpu.acc = wrap(cpu.acc - data()); break;
      case 'INC': cpu[value] = wrap(cpu[value] + 1); break;
      case 'DEC': cpu[value] = wrap(cpu[value] - 1); break;
      case 'CMP': cpu.equal = cpu.acc === data(); break;
      case 'CMI': cpu.equal = cpu.acc === read(read(value)); break;
      case 'JMP': next = value; break;
      case 'JPE':
      case 'JPN':
        if (cpu.equal === null) throw lineError(line, 'Execute CMP or CMI before ' + op + '.');
        if (cpu.equal === (op === 'JPE')) next = value;
        break;
      case 'IN':
        if (input === undefined) return false;
        if (!/^[\x00-\x7f]$/.test(input)) throw lineError(line, 'Enter exactly one ASCII character.');
        cpu.acc = input.charCodeAt(0);
        break;
      case 'OUT':
        if (cpu.acc > 127) throw lineError(line, 'OUT expects an ASCII code (0–127) in ACC.');
        printed = String.fromCharCode(cpu.acc);
        cpu.output += printed;
        break;
      case 'AND': cpu.acc = wrap(cpu.acc & data()); break;
      case 'XOR': cpu.acc = wrap(cpu.acc ^ data()); break;
      case 'OR': cpu.acc = wrap(cpu.acc | data()); break;
      case 'LSL': cpu.acc = value < cpu.wordBits ? wrap(cpu.acc << value) : 0; break;
      case 'LSR': cpu.acc = value < cpu.wordBits ? cpu.acc >>> value : 0; break;
      case 'END': cpu.halted = true; break;
    }
    cpu.pc = cpu.halted ? null : next;
    cpu.trace.push({line, address, op, operand, acc:cpu.acc, ix:cpu.ix, equal:cpu.equal, next:cpu.pc, write, printed});
    return true;
  }

  return {createMachine, step};
})();

if (typeof module !== 'undefined') module.exports = DryRunAssembly;
