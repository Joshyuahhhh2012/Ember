import { spawn } from "node:child_process";

const port = Number(process.env.PORT || 4173);
const url = `http://127.0.0.1:${port}/`;

async function findExistingEmber() {
  let response;
  try {
    response = await fetch(url);
  } catch (reason) {
    if (reason instanceof TypeError && reason.cause?.code === "ECONNREFUSED") return false;
    throw reason;
  }

  if (!response.ok) return false;
  const html = await response.text();
  return html.includes("<title>Ember — Browser</title>");
}

if (await findExistingEmber()) {
  console.log(`Ember is already running at ${url} — reusing the existing port.`);
} else {
  const server = spawn(process.execPath, ["--watch", "server.js"], {
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV || "development" },
    stdio: "inherit",
  });

  server.on("error", (error) => {
    console.error("Could not start Ember dev server:", error);
    process.exitCode = 1;
  });

  server.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
