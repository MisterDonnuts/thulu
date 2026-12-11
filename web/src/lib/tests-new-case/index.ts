import type { Mounted, TestsCtx } from "../tests/context";
import { mountLive } from "./live";
import { mountPrescreen } from "./prescreen";

export function mountNewCase(host: HTMLElement, ctx: TestsCtx): Mounted {
  host.classList.add("tnc");
  const inner = ctx.route.recordingId
    ? mountLive(host, ctx, ctx.route.recordingId)
    : mountPrescreen(host, ctx);
  return {
    ...inner,
    destroy() {
      inner.destroy();
      host.classList.remove("tnc");
    },
  };
}
