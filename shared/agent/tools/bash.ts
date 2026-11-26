import { sandboxCommand } from "../../../sandbox/sandbox";
import { defineTool, Type } from "../core/tool";

export const bashTool = defineTool({
  name: "bash",
  description: "Run a shell command in the sandboxed cwd.",
  parameters: Type.Object({
    command: Type.String({ description: "Command to run." }),
  }),
  execute: async (params, ctx) => {
    return sandboxCommand(ctx.cwd, params.command);
  },
});
