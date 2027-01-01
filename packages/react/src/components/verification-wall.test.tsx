// @vitest-environment happy-dom

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AuthboundProvider } from "../context/authbound-context";
import {
  VerificationWall,
  type VerificationWallProps,
} from "./verification-wall";

afterEach(cleanup);

it.each<[string, VerificationWallProps, string, string]>([
  ["the documented names", { description: "A", buttonText: "B" }, "A", "B"],
  [
    "the names of the Vue wall",
    { subtitle: "A", startButtonText: "B" },
    "A",
    "B",
  ],
  [
    "both, where the documented names win",
    { description: "A", subtitle: "x", buttonText: "B", startButtonText: "x" },
    "A",
    "B",
  ],
  ["neither", {}, "Scan the QR code", "Start Verification"],
])("takes its texts under %s", (_case, props, description, button) => {
  const { container } = render(
    <AuthboundProvider
      gatewayUrl="https://api.authbound.test"
      publishableKey="pk_test_1234567890"
    >
      <VerificationWall {...props} />
    </AuthboundProvider>
  );

  expect(container.querySelector("h1 + p")?.textContent).toContain(description);
  expect(container.querySelector("button")?.textContent).toContain(button);
});
