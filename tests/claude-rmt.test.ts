import { describe, expect, it, vi } from 'vitest';
import { ClaudeRmt, isAnthropicKey, parseRmtAdvice, type RmtEvidence } from '../electron/autopilot/claude-rmt';

const evidence: RmtEvidence = { level: 226, objective: 'drops', area: 'outland', activeMinutes: 20,
  killsPerHour: 800, netGoldPerHour: 20_000, outlandAvailable: true, lootBonus: false, shinyBonus: false, items: [], testInProgress: true };

const answer = (objective: string) => ({
  stop_reason: 'end_turn',
  content: [
    { type: 'web_search_tool_result', content: [
      { type: 'web_search_result', url: 'https://pokeidle.io/termos', title: 'Termos' },
      { type: 'web_search_result', url: 'https://pokeidle.io.evil.example/', title: 'Fake' },
    ] },
    { type: 'text', text: JSON.stringify({ objective, reason: 'Compare encontros e vendas recentes.' }) },
  ],
});

describe('Claude RMT', () => {
  it('accepts Anthropic API keys without assuming a generation marker', () => {
    const payload = 'x'.repeat(90);
    expect(isAnthropicKey('sk-ant-api03-' + payload)).toBe(true);
    expect(isAnthropicKey('sk-ant-' + payload)).toBe(true);
    expect(isAnthropicKey('sk-ant-admin01-' + payload)).toBe(false);
    expect(isAnthropicKey('sk-ant-oat01-' + payload)).toBe(false);
  });

  it('accepts only supported goals and takes sources from actual search results', () => {
    expect(parseRmtAdvice(answer('drops'), evidence)).toMatchObject({ objective: 'drops', sources: [{ url: 'https://pokeidle.io/termos', title: 'Termos' }] });
    expect(parseRmtAdvice(answer('drops'), { ...evidence, outlandAvailable: false })).toBeNull();
    expect(parseRmtAdvice(answer('buy'), evidence)).toBeNull();
    expect(parseRmtAdvice({ ...answer('drops'), stop_reason: 'pause_turn' }, evidence)).toBeNull();
  });

  it('bounds web research and sends only the provided trading evidence', async () => {
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(init?.headers).toMatchObject({ 'x-api-key': 'fixture' });
      return Response.json(answer('shiny'));
    });
    const claude = new ClaudeRmt('fixture', transport as typeof fetch);
    expect(await claude.advise(evidence, 1000)).toMatchObject({ objective: 'shiny' });
    await claude.advise(evidence, 2000);
    const first = JSON.parse(String(transport.mock.calls[0][1]?.body));
    const second = JSON.parse(String(transport.mock.calls[1][1]?.body));
    expect(first.tools[0]).toMatchObject({ max_uses: 1, name: 'web_search' });
    expect(second.tools).toBeUndefined();
    expect(JSON.parse(first.messages[0].content)).toEqual(evidence);
  });
});
