// This machine's display, listed only with SCREEN_ENABLED on. It only looks (docs/screen.md).
import { ANN, S_BOOL, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const screen: ToolFamily = {
  id: 'screen',
  gateway: 'bridge',
  about: 'This machine\'s screen, via the Totem bridge',
  gatewayInstructions: 'screen__screenshot (when present) captures the screen of the machine Totem runs on as a PNG; it only looks.',
  tools: [
    {
      name: 'totem_screen_get_status',
      title: 'Screen status',
      description:
        'Can Totem see this machine\'s screen: whether the owner\'s Screen view can connect (Screen Sharing on) and '
        + 'whether screenshots work (Screen Recording granted), each with the exact fix when not. Call this if '
        + 'totem_screen_screenshot fails.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({
        enabled: S_BOOL,
        state: { ...S_STR, description: 'ready, partial, unavailable or off.' },
        platform: S_STR,
        node: { ...S_STR, description: 'The node binary that needs Screen Recording.' },
        viewer: { ...S_OBJ, description: 'Whether the Screen view can connect: state (ready, no-vnc) and detail with the fix.' },
        screenshots: { ...S_OBJ, description: 'Whether screenshots work: state (ready, no-access, unsupported, error) and detail with the fix.' },
        detail: S_STR,
      }, { required: ['fetchedAt', 'state'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_screen_screenshot',
      title: 'Screenshot the screen',
      description:
        'Take a screenshot of this machine\'s display, the same desktop the owner sees in Totem\'s Screen view. '
        + 'Returns imagePath, a PNG on this machine: open it with your image tool to look, and put '
        + '![what it shows](imagePath) in a chat reply to show the owner. Scaled so the longest side is at most '
        + 'maxSize pixels (default 1600).',
      inputSchema: {
        type: 'object',
        properties: {
          display: { type: 'integer', minimum: 1, description: 'Which display, 1 for the main one (default). Only matters with more than one screen.' },
          maxSize: { type: 'integer', minimum: 400, maximum: 6000, description: 'Longest side in pixels. Default 1600; raise it to read small text.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        imagePath: { ...S_STR, description: 'The PNG on this machine. Open it to look; embed it to show the owner.' },
        width: S_NUM, height: S_NUM,
        display: { ...S_NUM, description: 'Which display was captured.' },
        takenAt: S_STR,
      }, { required: ['fetchedAt', 'imagePath'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, live: true },
    },
  ],
}
