import { describe, expect, it } from 'vitest';
import { agentClients } from '../../src/lib/components/agent-clients.ts';

const token = `ptk_${'a'.repeat(64)}`;
const url = 'https://project.supabase.co/functions/v1/portfolio-api/mcp';
const connection = { url, urlWithToken: `${url}/${token}`, token };

describe('assistant connection instructions', () => {
  const clients = agentClients(connection);

  it('lists each assistant once, with steps and something to copy that carries the token', () => {
    expect(new Set(clients.map(client => client.id)).size).toBe(clients.length);
    expect(clients.map(client => client.id)).toEqual(expect.arrayContaining(['claude', 'chatgpt', 'claude-code', 'codex', 'gemini', 'cursor', 'vscode', 'windsurf', 'cline', 'zed', 'opencode', 'other']));
    for (const client of clients) {
      expect(client.steps, client.id).toMatch(/\S/);
      expect(client.fields.length, client.id).toBeGreaterThan(0);
      expect(client.fields.some(field => field.value.includes(token)), client.id).toBe(true);
    }
  });

  it('writes JSON configs that parse and send the token as a bearer header', () => {
    const configs = clients.flatMap(client => client.fields.filter(field => field.multiline).map(field => [client.id, JSON.parse(field.value)] as const));
    expect(configs.length).toBeGreaterThanOrEqual(6);
    for (const [id, config] of configs) {
      const server = config.mcpServers?.portfolio ?? config.context_servers?.portfolio ?? config.mcp?.servers?.portfolio;
      expect(server, id).toBeDefined();
      expect(server.headers, id).toEqual({ Authorization: `Bearer ${token}` });
      expect(server.url ?? server.serverUrl, id).toBe(url);
    }
  });

  it('builds commands with the endpoint quoted and a valid JSON argument for VS Code', () => {
    const command = (id: string) => clients.find(client => client.id === id)!.fields[0].value;
    expect(command('claude-code')).toBe(`claude mcp add --scope user --transport http portfolio "${url}" --header "Authorization: Bearer ${token}"`);
    expect(command('codex')).toBe(`codex mcp add portfolio --url "${url}/${token}"`);
    expect(command('gemini')).toBe(`gemini mcp add --transport http --header "Authorization: Bearer ${token}" portfolio "${url}"`);
    const vscode = /^code --add-mcp '(.*)'$/.exec(command('vscode'));
    expect(JSON.parse(vscode![1])).toEqual({ name: 'portfolio', type: 'http', url, headers: { Authorization: `Bearer ${token}` } });
  });

  it('gives chat apps the URL with the token, since they take only a URL', () => {
    for (const id of ['claude', 'chatgpt']) expect(clients.find(client => client.id === id)!.fields).toEqual([expect.objectContaining({ value: `${url}/${token}` })]);
  });
});
