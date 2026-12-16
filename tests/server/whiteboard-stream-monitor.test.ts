import { describe, expect, it } from 'vitest';
import { WhiteboardStreamMonitor } from '@/lib/server/teaching-model/whiteboard-stream-monitor';
import { privateFailureText } from '@/lib/persistence/whiteboard-stream-diagnostics';

describe('whiteboard stream observations', () => {
  it('handles escaped quotes, backslashes, braces and split Unicode without exposing content', () => {
    const monitor = new WhiteboardStreamMonitor();
    const text = JSON.stringify({ a: ['secret }{ " \\ 🌍', { x: 'نص' }] });
    for (const part of text.split('')) monitor.observe(part, 300);
    monitor.observe('\n', 500);
    const info = monitor.summary(text + '\n', 800);
    expect(info).toMatchObject({
      chars: text.length + 1,
      lastNonWhitespaceMs: 300,
      rootClosedMs: 300,
      afterJsonChars: 1,
      afterJsonNonWhitespace: 0,
      flags: { repetition: false, whitespace: false, structureStall: false, afterJson: false },
    });
    expect(JSON.stringify(info)).not.toContain('secret');
  });

  it('distinguishes trailing whitespace from extra text after a valid JSON value', () => {
    const monitor = new WhiteboardStreamMonitor();
    monitor.observe('{} ', 100);
    monitor.observe(' '.repeat(299), 40000);
    expect(monitor.summary('{}' + ' '.repeat(300), 40000)).toMatchObject({
      lastNonWhitespaceMs: 100,
      afterJsonChars: 300,
      whitespaceRatio: 300 / 302,
      flags: { whitespace: true, afterJson: true, structureStall: false, repetition: false },
    });
    monitor.observe('oops', 45000);
    expect(monitor.summary('{}' + ' '.repeat(300) + 'oops', 45000).afterJsonNonWhitespace).toBe(4);
  });

  it('sees repetitions and structural stalls inside a string across arbitrary chunk boundaries', () => {
    const monitor = new WhiteboardStreamMonitor();
    const text = '{"x":"' + 'معادلة {x},'.repeat(100);
    monitor.observe(text.slice(0, 6), 50);
    for (let i = 6; i < text.length; i += 5) monitor.observe(text.slice(i, i + 5), 40000);
    const result = monitor.summary(text, 42000);
    expect(result.flags).toMatchObject({
      repetition: true,
      structureStall: true,
      afterJson: false,
    });
    expect(result.sampledRepetitionRatio).toBeGreaterThan(0.8);
    expect(result.lastStructureMs).toBe(50);
    expect(result.lastNonWhitespaceMs).toBe(40000);
  });

  it('does not mistake invalid JSON, an empty stream or a normal short repeat for a loop', () => {
    const monitor = new WhiteboardStreamMonitor();
    monitor.observe('', 2000);
    expect(monitor.summary('', 60000)).toMatchObject({ deltas: 0, lastNonWhitespaceMs: null });
    monitor.observe('{oops}testtest', 61000);
    expect(monitor.summary('{oops}testtest', 62000).flags).toEqual({
      repetition: false,
      whitespace: false,
      structureStall: false,
      afterJson: false,
    });
  });

  it('redacts links, media, credentials and caps the head and tail without corrupting Arabic', () => {
    const sample = privateFailureText(
      'أول https://example.test/secret sk-private Bearer abc /api/classroom-media/x {"password":"test"}' +
        'ب'.repeat(200000) +
        'آخر',
    );
    expect(sample.truncated).toBe(true);
    expect(Buffer.byteLength(sample.body)).toBeLessThanOrEqual(256 * 1024);
    expect(sample.body).toMatch(/^أول .*\n.*\n.*آخر$/u);
    expect(sample.body).not.toMatch(/�|secret|private|abc|test|classroom-media/);
  });
});
