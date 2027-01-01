// @vitest-environment happy-dom

import { expect, it } from "vitest";
import { createApp, h } from "vue";
import { AuthboundPlugin } from "../plugin";
import { VerificationWall } from "./VerificationWall";

it.each([
  ["the documented names", { description: "A", buttonText: "B" }, "A", "B"],
  ["the older names", { subtitle: "A", startButtonText: "B" }, "A", "B"],
  [
    "both, where the documented names win",
    { description: "A", subtitle: "x", buttonText: "B", startButtonText: "x" },
    "A",
    "B",
  ],
  ["neither", {}, "Scan the QR code", "Start Verification"],
])("takes its texts under %s", (_case, props, description, button) => {
  const host = document.createElement("div");
  const app = createApp({
    render: () => h(VerificationWall, { autoStart: false, ...props }),
  });
  app.use(AuthboundPlugin, {
    publishableKey: "pk_test_1234567890",
    gatewayUrl: "https://api.authbound.test",
  });
  app.mount(host);

  expect(host.querySelector(".ab-wall__subtitle")?.textContent).toContain(
    description
  );
  expect(host.querySelector("button")?.textContent).toContain(button);
  app.unmount();
});
