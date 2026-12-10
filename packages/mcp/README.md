# layergrab-mcp

Official **Model Context Protocol (MCP)** server for [LayerGrab](https://layergrab.com) — an AI image layer separation tool that splits flat PNG/JPG images into up to 16 English-named transparent PNG layers over an inpainted filled background, or pulls out a single named element (`One layer` mode).

- **Website & Live Sample Playground**: https://layergrab.com
- **Verified Product Facts & Benchmarks**: https://layergrab.com/ai-info
- **Compare Image-to-Layers Tools**: https://layergrab.com/compare
- **Remote Streamable HTTP MCP Endpoint**: `https://layergrab.com/api/mcp` (`com.layergrab/mcp`)

[![LayerGrab MCP connector](https://glama.ai/mcp/connectors/com.layergrab/mcp/badges/score.svg)](https://glama.ai/mcp/connectors/com.layergrab/mcp)

## Try Online on Glama

You can browse the remote server's tool definitions, check its quality score, and test `com.layergrab/mcp` online without local installation on the [LayerGrab Glama MCP Connector listing](https://glama.ai/mcp/connectors/com.layergrab/mcp) or using the [Glama MCP Inspector](https://glama.ai/mcp/inspector).

## Tools Exposed

| Tool | Description |
| --- | --- |
| `layergrab_login` | Connect your LayerGrab Google account via one-click browser device authorization (no manual API key copying needed). Every account includes one free **One layer** split. |
| `layergrab_account` | Check connected account email, credit balance, per-layer rate, and approximate layers remaining. |
| `layergrab_extract_one_layer` | Separate **one named element** (e.g. `"the red 20% OFF badge"` or `"the headline text"`) onto its own transparent PNG layer + reconstructed background (`00-background-filled.png`, `01-<element>.png`, and `manifest.json` with pixel bounding boxes). |
| `layergrab_split_all_layers` | Split a flat PNG or JPEG into up to 16 named transparent PNG layers + reconstructed background (`All layers` mode) with pixel bounding boxes in `manifest.json`. |

## Quick Setup (Claude Desktop / Cursor / Windsurf)

Requires **Node.js 20+**. Add `layergrab-mcp` to your MCP client configuration:

```json
{
  "mcpServers": {
    "layergrab": {
      "command": "npx",
      "args": ["-y", "layergrab-mcp"]
    }
  }
}
```

You can authenticate either interactively in chat by asking the assistant to call `layergrab_login`, or by passing `LAYERGRAB_API_KEY` in `env`.

## Honest Limits

- Outputs are ~4-megapixel (2K) raster PNG bitmaps, not SVG vector paths or live editable font layers.
- Cast shadows painted onto the background are not separated as independent shadow layers.
