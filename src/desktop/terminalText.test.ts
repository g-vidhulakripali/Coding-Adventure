import { describe, expect, it } from 'vitest';
import { appendOutput, linkify, toProjectPath, type RunContext } from './terminalText';
import { commonTop, splitArgs } from './bridge';

describe('appendOutput', () => {
  it('joins partial lines of the same stream and splits on newlines', () => {
    let lines = appendOutput([], 'stdout', 'hel');
    lines = appendOutput(lines, 'stdout', 'lo\nwor');
    lines = appendOutput(lines, 'stdout', 'ld\n');
    expect(lines.map((l) => l.text)).toEqual(['hello', 'world']);
    expect(lines.every((l) => l.done)).toBe(true);
  });

  it('keeps streams apart, drops colour codes and honours carriage returns', () => {
    let lines = appendOutput([], 'stdout', 'a');
    lines = appendOutput(lines, 'stderr', '\u001b[31mboom\u001b[0m\r\n');
    lines = appendOutput(lines, 'stdout', '10%\r50%\r100%\n');
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ['stdout', 'a'],
      ['stderr', 'boom'],
      ['stdout', '100%'],
    ]);
  });
});

describe('links to project files', () => {
  const files = new Set(['proj/main.py', 'proj/pkg/util.py', 'proj/src/Main.java']);
  const win: RunContext = { root: 'D:\\work\\proj', prefix: 'proj/', windows: true };

  it('maps absolute Windows paths, relative paths and bare names', () => {
    expect(toProjectPath('D:\\work\\proj\\pkg\\util.py', win, files)).toBe('proj/pkg/util.py');
    expect(toProjectPath('d:/WORK/proj/main.py', win, files)).toBe('proj/main.py');
    expect(toProjectPath('file:///D:/work/proj/main.py', win, files)).toBe('proj/main.py');
    expect(toProjectPath('pkg/../main.py', win, files)).toBe('proj/main.py');
    expect(toProjectPath('Main.java', win, files)).toBe('proj/src/Main.java');
    expect(toProjectPath('C:\\Python\\lib\\os.py', win, files)).toBeNull();
    expect(toProjectPath('../escape.py', win, files)).toBeNull();
  });

  it('finds Python traceback and compiler locations in a line', () => {
    const py = linkify('  File "D:\\work\\proj\\pkg\\util.py", line 7, in f', win, files);
    expect(py.find((s) => s.target)?.target).toEqual({ path: 'proj/pkg/util.py', line: 7 });
    const gcc = linkify('main.py:12:5: error: oops', win, files);
    expect(gcc[0]).toEqual({ text: 'main.py:12', target: { path: 'proj/main.py', line: 12 } });
    expect(linkify('nothing here', win, files)).toEqual([{ text: 'nothing here' }]);
  });

  it('finds locations in folders whose names contain spaces', () => {
    const spaced: RunContext = { root: 'C:\\Users\\Jane Doe\\proj', prefix: 'proj/', windows: true };
    const node = linkify('    at f (C:\\Users\\Jane Doe\\proj\\pkg\\util.py:2:9)', spaced, files);
    expect(node.find((s) => s.target)).toEqual({ text: 'C:\\Users\\Jane Doe\\proj\\pkg\\util.py:2', target: { path: 'proj/pkg/util.py', line: 2 } });
    const url = linkify('file:///C:/Users/Jane%20Doe/proj/main.py:4', spaced, files);
    expect(url.some((s) => s.target)).toBe(false);
    const py = linkify('  File "C:\\Users\\Jane Doe\\proj\\main.py", line 3, in <module>', spaced, files);
    expect(py.find((s) => s.target)?.target).toEqual({ path: 'proj/main.py', line: 3 });
  });
});

describe('helpers', () => {
  it('splits argument lines and finds a common top folder', () => {
    expect(splitArgs('a "b c" \'d\'  e')).toEqual(['a', 'b c', 'd', 'e']);
    expect(commonTop(['p/a.py', 'p/b/c.py'])).toBe('p');
    expect(commonTop(['a.py', 'p/b.py'])).toBe('');
  });
});
