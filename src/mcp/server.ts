import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NotFoundError, type KnowledgeService } from "../service.js";
import type { Principal } from "../types.js";

export const MCP_SERVER_NAME = "guarded-knowledge-assistant";
export const MCP_SERVER_VERSION = "1.1.0";

const asText = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

/** The same result for a restricted and a missing section, byte for byte. */
const notFound = () => ({ isError: true, content: [{ type: "text" as const, text: "Not found" }] });

/**
 * Builds an MCP server for one caller. The caller is fixed by the key that opened the connection,
 * so no tool has a team, role or credential parameter.
 */
export function createMcpServer(service: KnowledgeService, principal: Principal): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });

  server.registerTool(
    "search_knowledge",
    {
      description:
        "Search the Orbit Labs documents you may read. Returns up to 5 sections with doc_id, section_id, text and a relevance score.",
      inputSchema: { query: z.string().min(1).max(500).describe("Words describing what you want to find") },
    },
    async ({ query }) => asText({ results: service.search(principal, query) }),
  );

  server.registerTool(
    "get_document_section",
    {
      description: "Read one section in full. Use the doc_id and section_id values returned by search_knowledge or list_sources.",
      inputSchema: { doc_id: z.string().min(1).max(100), section_id: z.string().min(1).max(200) },
    },
    async ({ doc_id, section_id }) => {
      try {
        return asText(service.getSection(principal, doc_id, section_id));
      } catch (error) {
        if (error instanceof NotFoundError) return notFound();
        throw error;
      }
    },
  );

  server.registerTool(
    "list_sources",
    {
      description: "List the documents you may read, with each document's sections. No document text is returned.",
      inputSchema: {},
    },
    async () => asText({ sources: service.listSources(principal) }),
  );

  return server;
}
