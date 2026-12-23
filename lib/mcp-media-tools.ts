import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { MediaService } from "./media-apis/core";
import { vidiqCallTool, vidiqListTools } from "./vidiq";
import { mediaApiRequest, mediaApiStatus, pixabaySearch, saveMediaFromUrl, type MediaRequest, type PixabaySearch } from "./media-apis/server";

/**
 * The AI and stock media APIs in the API Vault, on the admin MCP only
 * (Shoaib, 2026-12-17: full access). Each paid service is one passthrough to
 * its whole API, like the Google ones. GET runs at once; anything else can cost
 * money or change something, so it needs confirm=true. Generated files are
 * kept in our storage and come back as permanent links.
 */

const MAX_TEXT = 60_000;

const fail = (error: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true });

function ok(data: unknown, head: string[] = []) {
  const json = typeof data === "string" ? data : JSON.stringify(data, null, 1);
  const text = json.length > MAX_TEXT ? `${json.slice(0, MAX_TEXT)}\n… (cut at ${MAX_TEXT} characters)` : json;
  return { content: [{ type: "text" as const, text: [...head, text].join("\n") }] };
}

const GUIDE: Record<MediaService, { title: string; text: string }> = {
  openai: {
    title: "OpenAI — Any Endpoint (images, speech, text)",
    text: `OpenAI's API (base https://api.openai.com/v1/). Pictures: gpt-image-2.6-flare for drafts, gpt-image-2.6-sunburst for final work, never gpt-image-2 (it shuts down 2027-02-10).
  - New picture: POST images/generations { "model": "gpt-image-2.6-flare", "prompt": "…", "size": "1024x1024" | "1536x1024" | "1024x1536", "quality": "low" | "medium" | "high", "output_format": "png" | "jpeg" | "webp" }. Start with quality low: higher ones cost more and can pass the 90-second limit.
  - Change a picture: POST images/edits with form { "model": "…", "prompt": "…" } and files [{ "field": "image", "url": "https://…" }].
  - Models: GET models.`,
  },
  gemini: {
    title: "Gemini — Any Endpoint (images, video, text)",
    text: `Google's Gemini API (base https://generativelanguage.googleapis.com/). Pictures and video need billing on the Google project.
  - Picture: POST v1beta/interactions { "model": "gemini-nano-banana-3", "input": [{ "type": "text", "text": "…" }], "response_format": { "type": "image", "aspect_ratio": "1:1", "image_size": "1K" } }. About $0.03 at 1K, $0.05 at 2K, $0.11 at 4K.
  - Video, 3 to 15 seconds with sound: POST v1beta/interactions { "model": "gemini-omni-1.2-flash", "input": "…", "response_format": { "type": "video", "aspect_ratio": "9:16", "resolution": "720p", "duration": "5s" } }. About $0.07 a second at 720p, $0.10 at 1080p. Keep it short: it has to finish within 90 seconds.
  - With a picture as input, add { "type": "image", "mime_type": "image/jpeg", "data": { "$file_base64": "https://…" } } to input.
  - Models: GET v1beta/models with query { "pageSize": 1000 }.`,
  },
  byteplus: {
    title: "BytePlus ModelArk — Any Endpoint (Seedance video, Seedream images)",
    text: `BytePlus ModelArk's API (base https://ark.ap-southeast.bytepluses.com/api/v3/). A model may first need switching on under Model activation in the ModelArk console.
  - Video, step 1: POST contents/generations/tasks { "model": "dreamina-seedance-2-5-260628", "content": [{ "type": "text", "text": "…" }], "ratio": "9:16", "duration": 5 }. It returns a task id. Faster model: dreamina-seedance-2-5-flash-261115.
  - Video, step 2: GET contents/generations/tasks/{id} about every 20 seconds until status is "succeeded". Then keep content.video_url with media_save_url at once, because that link expires.
  - Never send step 1 again while a task is running: each one is charged.
  - Models: GET models.`,
  },
  elevenlabs: {
    title: "ElevenLabs — Any Endpoint (voiceover, transcription)",
    text: `ElevenLabs' API (base https://api.elevenlabs.io/). Costs credits, about one per character. Free-plan audio may not be allowed in client work, so check the plan first.
  - Voiceover: POST v1/text-to-speech/{voice_id} { "text": "…", "model_id": "eleven_v3" } (or eleven_v4) with query { "output_format": "mp3_44100_128" }. Both speak Urdu.
  - Voices: GET v2/voices with query { "page_size": 5 } and next_page_token for more (a longer list gets cut). Credits left: GET v1/user/subscription. Models: GET v1/models.
  - Transcribe: POST v1/speech-to-text with form { "model_id": "…" } and files [{ "field": "file", "url": "https://…" }].`,
  },
};

const values = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

export function registerMediaTools(server: McpServer): void {
  for (const service of Object.keys(GUIDE) as MediaService[]) {
    server.registerTool(
      `${service}_request`,
      {
        title: GUIDE[service].title,
        description: `Full access to ${GUIDE[service].text}

PAID: before a call that generates something, tell the user what it should cost, in USD and PKR, and afterwards what it did cost.

Args:
  - path (string): the path after the base, without a "?" part.
  - method ("GET" default | "POST" | "PUT" | "PATCH" | "DELETE").
  - query (object, optional): the "?" part.
  - body (object, optional): JSON, exactly as the API expects. { "$file_base64": "https://…" } or { "$file_data_uri": "https://…" } in place of a value puts that file there.
  - form + files (optional): a multipart upload instead of body; files are public https links, up to 25 MB each.
  - confirm (boolean): must be true for anything but GET; without it you get a preview and nothing is sent.

Returns the API's answer. Pictures, sound and video in it are saved and replaced by permanent links. If a call times out, check usage before sending it again: it may have been charged.`,
        inputSchema: {
          path: z.string().min(1).max(300),
          method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
          query: values.optional(),
          body: z.record(z.string(), z.any()).optional(),
          form: values.optional(),
          files: z.array(z.object({ field: z.string().min(1).max(60), url: z.string().url(), filename: z.string().max(150).optional() })).max(10).optional(),
          confirm: z.boolean().optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      async ({ confirm, method = "GET", ...rest }: Omit<MediaRequest, "service" | "method"> & { method?: MediaRequest["method"]; confirm?: boolean }) => {
        try {
          if (method !== "GET" && !confirm) {
            return ok({ service, method, ...rest }, ["PREVIEW ONLY: nothing was sent and nothing was charged. Tell the user the expected cost, then run it again with confirm=true.", ""]);
          }
          const { answer, links, cost } = await mediaApiRequest({ service, method, ...rest });
          return ok(answer, [...(cost ? [`Cost: ${cost}`] : []), ...links.map((l) => `Saved: ${l}`), ""]);
        } catch (error) {
          return fail(error);
        }
      }
    );
  }

  server.registerTool(
    "pixabay_search",
    {
      title: "Pixabay — Search Stock Pictures Or Videos",
      description: `Free stock pictures and videos. Show the user the page links to choose from. Don't use Pixabay's own picture links on a site or post: keep the chosen file with media_save_url and use that link.

Args:
  - type ("image" | "video").
  - q (string): what to look for, in English, up to 100 characters.
  - per_page (3-50, default 12), page, order ("popular" | "latest"), category (e.g. "business", "travel", "food", "buildings"), min_width, min_height.
  - orientation ("horizontal" | "vertical") and image_type ("photo" | "illustration" | "vector"): pictures only.`,
      inputSchema: {
        type: z.enum(["image", "video"]),
        q: z.string().trim().min(1).max(100),
        page: z.number().int().min(1).max(50).optional(),
        per_page: z.number().int().min(3).max(50).optional(),
        order: z.enum(["popular", "latest"]).optional(),
        category: z.string().regex(/^[a-z]{3,20}$/).optional(),
        orientation: z.enum(["all", "horizontal", "vertical"]).optional(),
        image_type: z.enum(["all", "photo", "illustration", "vector"]).optional(),
        min_width: z.number().int().min(0).max(10000).optional(),
        min_height: z.number().int().min(0).max(10000).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args: PixabaySearch) => {
      try {
        return ok(await pixabaySearch(args));
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "vidiq_list_tools",
    {
      title: "vidIQ — List Its YouTube Research Tools",
      description: `Lists the tools on vidIQ's own MCP server (keyword research, outliers, channel and video stats, transcripts, title and thumbnail ideas, trending videos…), with the arguments each one takes. Free. Call it before vidiq_call to get the exact tool name and arguments.

Args:
  - search (string, optional): only tools whose name or description contains this text.
  - full (boolean, optional): include each tool's argument schema (default true when search is given, else false to keep the list short).`,
      inputSchema: { search: z.string().trim().max(60).optional(), full: z.boolean().optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ search, full }: { search?: string; full?: boolean }) => {
      try {
        const needle = search?.toLowerCase();
        const tools = (await vidiqListTools()).filter((t) => !needle || `${t.name} ${t.description ?? ""}`.toLowerCase().includes(needle));
        const withSchema = full ?? Boolean(needle);
        return ok(tools.map((t) => (withSchema ? t : { name: t.name, description: t.description })), [`${tools.length} vidIQ tools`, ""]);
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "vidiq_call",
    {
      title: "vidIQ — Run One Of Its Tools",
      description: `Runs one tool on vidIQ's MCP server with the key in the API Vault. The key is read-only: research and analytics work, but publishing, comment replies and changing YouTube videos don't.

PAID IN vidIQ CREDITS (from the plan's monthly allowance): most research tools about 5 credits a call, Shorts/Reels analysis 10, long video watch 25, thumbnail generation 22, scripts 1 a minute, clips 9 a source minute. Balance and history checks are free. Say the expected credits before a costly call.

Args:
  - tool (string): the exact name from vidiq_list_tools.
  - arguments (object): the tool's arguments, as its schema asks.`,
      inputSchema: { tool: z.string().trim().min(1).max(100), arguments: z.record(z.string(), z.any()).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ tool, arguments: args }: { tool: string; arguments?: Record<string, unknown> }) => {
      try {
        const res = await vidiqCallTool(tool, args ?? {});
        return res.isError ? { ...ok(res.content, ["vidIQ answered with an error:", ""]), isError: true } : ok(res.content);
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "media_save_url",
    {
      title: "Keep A Picture, Sound Or Video From A Link",
      description:
        "Copies a picture, sound or video (public https link, up to 120 MB) into our own storage and returns a permanent link. Use it for links that expire, such as a finished BytePlus video, and for a chosen Pixabay file. Free.",
      inputSchema: { url: z.string().url(), name: z.string().max(80).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ url, name }: { url: string; name?: string }) => {
      try {
        return ok(await saveMediaFromUrl(url, name));
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "media_apis_status",
    {
      title: "AI And Media APIs — Are The Keys Working?",
      description:
        "Checks the OpenAI, Gemini, BytePlus, ElevenLabs and Pixabay keys in the API Vault with one free call each, and shows the ElevenLabs credits left. A working key doesn't prove there is balance or billing for paid calls.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        return ok(await mediaApiStatus());
      } catch (error) {
        return fail(error);
      }
    }
  );
}
