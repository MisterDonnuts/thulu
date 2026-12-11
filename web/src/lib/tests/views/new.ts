import { mountNewCase } from "../../tests-new-case";
import type { ViewDef } from "../context";

export const view: ViewDef = {
  id: "new",
  wide: true,
  mount(host, ctx) {
    return mountNewCase(host, ctx);
  },
};
