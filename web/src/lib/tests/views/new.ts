// Nuevo caso: the shell finds this view by glob and mounts it on #new and #new:<recording>.

import { mountNewCase } from "../../tests-new-case";
import type { ViewDef } from "../context";

export const view: ViewDef = {
  id: "new",
  wide: true,
  mount(host, ctx) {
    return mountNewCase(host, ctx);
  },
};
