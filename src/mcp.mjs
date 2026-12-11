import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { createService, dispatch } from './service.mjs';

const uri = 'ui://open-token/dashboard.html';
const service = createService();
const server = new McpServer({ name: 'open-token', version: '0.7.0' });

registerAppResource(server, 'OpenToken dashboard', uri, {}, async () => ({
  contents: [{
    uri, mimeType: RESOURCE_MIME_TYPE, text: await readFile(join(__dirname, 'dashboard.html'), 'utf8'),
    _meta: {
      ui: { prefersBorder: false },
      'openai/ui': { preferredDisplayMode: 'fullscreen', availableDisplayModes: ['inline', 'fullscreen'] },
    },
  }],
}));

registerAppTool(server, 'opentoken_open', {
  title: 'OpenToken', description: 'Open the dashboard for AI usage, task reviews, and GitHub activity.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  _meta: { ui: { resourceUri: uri }, 'openai/ui': { entrypoints: [{ type: 'global' }] } },
}, async () => ({ content: [{ type: 'text', text: 'OpenToken dashboard opened.' }] }));

const definition = {
  snapshot: { days: z.number().optional(), repo: z.string().optional(), project: z.string().optional(), engineer: z.string().optional(), reuse: z.boolean().optional(), preview: z.boolean().optional(), source: z.string().optional(), refresh: z.boolean().optional() },
  review: { id: z.string(), category: z.string(), title: z.string().optional(), prId: z.string().optional() },
  configure: { github: z.enum(['connect', 'disconnect']).optional(), localEngineer: z.string().optional(), timezone: z.string().optional() },
};
for (const [action, inputSchema] of Object.entries(definition)) {
  registerAppTool(server, `opentoken_${action}`, {
    title: `OpenToken ${action}`, inputSchema,
    annotations: { readOnlyHint: action === 'snapshot', destructiveHint: false, openWorldHint: action !== 'review' },
    _meta: { ui: { resourceUri: uri, visibility: ['app'] } },
  }, async (args) => {
    try { return { content: [], structuredContent: await dispatch(service, action, args) }; }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
  });
}

server.connect(new StdioServerTransport()).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
