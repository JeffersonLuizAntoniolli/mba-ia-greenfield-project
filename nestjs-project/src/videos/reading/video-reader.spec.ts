import { InvalidRange, parseRange } from './video-reader';
describe('HTTP byte ranges', () => {
  it.each([
    ['bytes=0-9', { start: 0, end: 9 }],
    ['bytes=90-', { start: 90, end: 99 }],
    ['bytes=-20', { start: 80, end: 99 }],
    ['bytes=-200', { start: 0, end: 99 }],
    ['bytes=0-1000', { start: 0, end: 99 }],
    ['bytes=0-1,3-4', undefined],
    ['items=1-3', undefined],
    [undefined, undefined],
  ])('parses %s', (header, expected) =>
    expect(parseRange(header, 100)).toEqual(expected),
  );
  it.each([
    'bytes=100-',
    'bytes=5-4',
    'bytes=-0',
    'bytes=-',
    'bytes=a-5',
    'bytes=9007199254740993-',
  ])('rejects %s', (header) =>
    expect(() => parseRange(header, 100)).toThrow(InvalidRange),
  );
});
