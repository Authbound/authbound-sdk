// Writes the files of a guide exactly as its code blocks show them. Only the values in .env differ.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const guide = readFileSync(process.argv[2], "utf8");
const values = {
  AUTHBOUND_SECRET_KEY: `sk_test_${"s".repeat(32)}`, AUTHBOUND_SESSION_SECRET: "fake-session-secret-for-this-proof-0123456789",
  AUTHBOUND_PUBLISHABLE_KEY: `pk_test_${"p".repeat(32)}`, VITE_AUTHBOUND_PK: `pk_test_${"p".repeat(32)}`,
  AUTHBOUND_API_URL: "http://localhost:4610", VITE_AUTHBOUND_API_URL: "http://localhost:4610",
};
for (const [, indent, , file, code] of guide.matchAll(/^( *)```(\w+) ([\w./]+)\n([\s\S]*?)^\1```/gm)) {
  let text = code.split("\n").map((line) => line.slice(indent.length)).join("\n");
  if (file === ".env") text = text.replace(/^(\w+)=.*$/gm, (line, name) => (name in values ? `${name}=${values[name]}` : line));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  console.log("wrote", file);
}
