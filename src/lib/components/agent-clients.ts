/**
 * How to connect each popular AI assistant to the portfolio's MCP server. Every entry is one thing to copy and the
 * steps around it; the formats follow each assistant's documentation.
 */

export interface AgentClient {
  id: string;
  label: string;
  group: 'Chat apps' | 'Coding agents' | 'Editors' | 'Other';
  /** What to do with the copied text. */
  steps: string;
  fields: { label: string; value: string; multiline?: boolean }[];
}

export interface Connection {
  /** The MCP endpoint, for a token sent in the Authorization header. */
  url: string;
  /** The endpoint with the token in its path, for clients that accept only a URL. */
  urlWithToken: string;
  token: string;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

export function agentClients({ url, urlWithToken, token }: Connection): AgentClient[] {
  const bearer = `Bearer ${token}`;
  const headers = { Authorization: bearer };
  return [
    {
      id: 'claude', label: 'Claude (web, desktop, mobile)', group: 'Chat apps',
      steps: 'In Claude, open Settings → Connectors → Add custom connector, name it Portfolio and paste this URL. Leave the OAuth fields empty.',
      fields: [{ label: 'Connector URL', value: urlWithToken }]
    },
    {
      id: 'chatgpt', label: 'ChatGPT', group: 'Chat apps',
      steps: 'On chatgpt.com, turn on Developer mode in Settings → Apps → Advanced settings, then create an app: paste this URL as the MCP server URL and choose No authentication.',
      fields: [{ label: 'MCP server URL', value: urlWithToken }]
    },
    {
      id: 'claude-code', label: 'Claude Code', group: 'Coding agents',
      steps: 'Run this in your own terminal, then start a new Claude Code session.',
      fields: [{ label: 'Command', value: `claude mcp add --scope user --transport http portfolio "${url}" --header "Authorization: ${bearer}"` }]
    },
    {
      id: 'codex', label: 'Codex (CLI, app, IDE)', group: 'Coding agents',
      steps: 'Run this in your own terminal, then start a new Codex chat. The CLI, the app and the IDE extension share this setting.',
      fields: [{ label: 'Command', value: `codex mcp add portfolio --url "${urlWithToken}"` }]
    },
    {
      id: 'gemini', label: 'Gemini CLI', group: 'Coding agents',
      steps: 'Run this in your own terminal, then restart Gemini CLI.',
      fields: [{ label: 'Command', value: `gemini mcp add --transport http --header "Authorization: ${bearer}" portfolio "${url}"` }]
    },
    {
      id: 'opencode', label: 'OpenCode', group: 'Coding agents',
      steps: 'Add this to your opencode.jsonc (merge it with what is already there), then restart OpenCode.',
      fields: [{ label: 'opencode.jsonc', multiline: true, value: json({ $schema: 'https://opencode.ai/config.json', mcp: { servers: { portfolio: { type: 'remote', url, oauth: false, headers } } } }) }]
    },
    {
      id: 'cline', label: 'Cline', group: 'Coding agents',
      steps: 'In Cline, open MCP Servers → Configure → Configure MCP Servers and add this to cline_mcp_settings.json.',
      fields: [{ label: 'cline_mcp_settings.json', multiline: true, value: json({ mcpServers: { portfolio: { type: 'streamableHttp', url, headers } } }) }]
    },
    {
      id: 'cursor', label: 'Cursor', group: 'Editors',
      steps: 'Add this to ~/.cursor/mcp.json (merge it with servers already there), then reload Cursor.',
      fields: [{ label: '~/.cursor/mcp.json', multiline: true, value: json({ mcpServers: { portfolio: { url, headers } } }) }]
    },
    {
      id: 'vscode', label: 'VS Code (GitHub Copilot)', group: 'Editors',
      steps: 'Run this in your own terminal; it adds the server to your VS Code profile. Then start the server from the MCP Servers list.',
      fields: [{ label: 'Command', value: `code --add-mcp '${JSON.stringify({ name: 'portfolio', type: 'http', url, headers })}'` }]
    },
    {
      id: 'windsurf', label: 'Windsurf', group: 'Editors',
      steps: 'In Cascade, open MCP servers → View raw config and add this to mcp_config.json, then refresh the server list.',
      fields: [{ label: 'mcp_config.json', multiline: true, value: json({ mcpServers: { portfolio: { serverUrl: url, headers } } }) }]
    },
    {
      id: 'zed', label: 'Zed', group: 'Editors',
      steps: 'Run “zed: open settings file” and add this to your settings.',
      fields: [{ label: 'settings.json', multiline: true, value: json({ context_servers: { portfolio: { url, headers } } }) }]
    },
    {
      id: 'other', label: 'Another assistant', group: 'Other',
      steps: 'The server speaks MCP over Streamable HTTP. Send the token as “Authorization: Bearer …”, or use the URL with the token if the assistant takes only a URL. Many assistants read the JSON format below.',
      fields: [
        { label: 'Server URL', value: url },
        { label: 'Access token', value: token },
        { label: 'URL with token', value: urlWithToken },
        { label: 'JSON config', multiline: true, value: json({ mcpServers: { portfolio: { type: 'http', url, headers } } }) }
      ]
    }
  ];
}
